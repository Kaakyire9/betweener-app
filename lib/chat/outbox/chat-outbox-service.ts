import type { ChatPendingOutboxRow, ChatThreadRow } from '@/lib/chat/local/chat-db';
import { ChatRepository } from '@/lib/chat/local/chat-db';
import {
  buildDeterministicChatAttachmentPath,
  buildDeterministicChatPreviewPath,
  cancelChatAttachmentBatch,
  cancelChatAttachmentItem,
  ChatAttachmentFunctionError,
  createLegacyChatAttachmentId,
  finalizeChatAttachment,
  finalizeChatAttachmentBatch,
  getChatAttachmentPublicationOutcome,
  preflightChatImageAttachmentBatch,
} from '@/lib/chat/attachment-lifecycle';
import {
  normalizeAttachmentDurationMs,
  normalizeChatPreviewDimensions,
  resolveAuthoritativeAttachmentByteSize,
} from '@/lib/chat/attachments/chat-attachment-metadata';
import {
  createChatAttachmentPreview,
  removeChatAttachmentPreview,
} from '@/lib/chat/attachments/chat-attachment-preview';
import { observeChatAttachmentLifecycle } from '@/lib/chat/attachments/chat-attachment-observability';
import {
  CHAT_MEDIA_OUTCOME_REJECTED,
  CHAT_MEDIA_OUTCOME_UNRESOLVED,
  CHAT_MEDIA_POLICY_REJECTED,
  isChatMediaModerationRejection,
  isChatMediaProviderUnavailable,
  isTerminalChatAttachmentError,
} from '@/lib/chat/attachments/chat-attachment-error';
import { publishChatMediaRejectionNotice } from '@/lib/chat/moderation/chat-media-rejection-notice';
import { CHAT_MESSAGING_BLOCKED, getChatGuardFailurePresentation } from '@/lib/chat/moderation/chat-guard-error-presentation';
import { createChatClientMessageId } from '@/lib/chat/messages/chat-message-identity';
import type { ChatOutboxPageCursor } from '@/lib/chat/local/chat-outbox-query';
import { createChatOutboxFlushGate } from '@/lib/chat/outbox/chat-outbox-flush-gate';
import { CHAT_GUARDED_RECONCILE_ONLY } from '@/lib/chat/outbox/chat-guarded-status';
import {
  CHAT_MAINTENANCE_HELD,
  CHAT_MAINTENANCE_RETRY_MS,
  hasStagingChatMaintenance,
  isChatMaintenanceError,
  isChatMaintenanceResponse,
  isStagingChatWriteHeld,
  skipStagingTextMaintenancePreflight,
} from '@/lib/chat/chat-maintenance';
import { CANONICAL_RECEIPT_SELECT, isCanonicalReceiptColumnsUnavailable } from '@/lib/chat/canonical-receipts';
import {
  REMOTE_MESSAGE_SELECT,
  albumFilesToLocalMediaItems,
  toLocalMessageRow,
  type ChatOutboxPayload,
  type FlushResult,
  type MediaOutboxFile,
  type MediaOutboxPayload,
  type RemoteMessageRow,
  type TextOutboxPayload,
  type ViewOnceOutboxPayload,
  type VoiceOutboxPayload,
} from '@/lib/chat/outbox/chat-outbox-model';
import { ChatUploadTransport } from '@/lib/chat/transfer/chat-upload-transport';
import { persistOfflineAttachmentCopy } from '@/lib/offline/attachment-file-store';
import { removeStagedOfflineChatUpload } from '@/lib/offline/chat-store';
import { beginChatOutboxDispatch, type ChatOutboxDispatch } from '@/lib/chat/outbox/chat-outbox-dispatch';
import { captureException, captureMessage } from '@/lib/telemetry/sentry';
import {
  ChatAlbumWorkError,
  clampChatAlbumUploadProgress,
  mapChatAlbumItemsBounded,
  normalizeDurableChatAlbumItems,
  prepareChatAlbumItemsForAttempt,
  removeChatAlbumItemFromComposition,
  resolveChatAlbumItemMediaType,
  resolveChatAlbumUploadBucket,
  unwrapSingleChatAlbumWorkError,
  updateChatAlbumItemTransfer,
} from '@/lib/chat/album/chat-media-album';
import * as FileSystem from 'expo-file-system/legacy';
import { fetch as fetchNetInfo } from '@react-native-community/netinfo';
import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js';
import { AppState } from 'react-native';
import { parseChatProviderMediaReference } from '@/lib/chat/expressions/chat-gif-provider';


const CHAT_MEDIA_BUCKET = 'chat-media' as const;
const CHAT_ATTACHMENT_STAGING_BUCKET = 'chat-attachment-staging-v1-2' as const;
const VOICE_MESSAGES_BUCKET = 'voice-messages' as const;
const uploadBucketForMedia = (mediaType: string | null | undefined) =>
  mediaType === 'image' ? CHAT_ATTACHMENT_STAGING_BUCKET : CHAT_MEDIA_BUCKET;
const DOCUMENT_TEXT_PREFIX = '\u{1F4CE}';
const RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 120_000, 300_000, 900_000, 1_800_000, 3_600_000];
const DURABLE_OUTBOX_MAX_ATTEMPTS = 48;
const MEDIA_OUTBOX_MAX_AUTOMATIC_ATTEMPTS = 6;
const OUTBOX_DEFAULT_PAGE_SIZE = 25;
const OUTBOX_MAX_PAGES_PER_PASS = 4;
const ALBUM_PROGRESS_PERSIST_INTERVAL_MS = 750;
const GUARDED_OUTCOME_UNCERTAIN = 'CHAT_GUARDED_OUTCOME_UNCERTAIN';
const GUARDED_RECONCILE_ONLY = CHAT_GUARDED_RECONCILE_ONLY;
const GUARDED_REJECTION_CODES = new Set([
  'MESSAGING_TEMPORARILY_RESTRICTED',
  'MESSAGE_CONTENT_NOT_ALLOWED',
  'MESSAGE_REPHRASE_REQUIRED',
]);
type GuardedTextPayload = TextOutboxPayload & {
  guardedDeliveryState?: 'never_claimed' | 'uncertain' | 'rejected';
};
const activeAlbumItemCancellations = new Set<string>();
const unsettledMediaRejections = new Map<string, {
  canPublishNotice: () => boolean;
  recoveredReason?: 'image_content_not_allowed';
}>();
const mediaRejectionOperationKey = (item: ChatPendingOutboxRow, payload: MediaOutboxPayload | ViewOnceOutboxPayload) =>
  JSON.stringify([
    item.owner_user_id, item.thread_id, item.local_message_id, item.id,
    payload.receiverId, payload.clientMessageId, payload.kind, payload.attachmentId,
    payload.kind === 'chat_media_send' ? getAlbumCompositionRevision(payload) : null,
    payload.kind === 'chat_media_send' ? payload.albumItems?.map(({ attachmentId }) => attachmentId) : null,
  ]);

const albumItemCancellationKey = (
  ownerUserId: string,
  localMessageId: string,
  attachmentId: string,
) => `${ownerUserId}:${localMessageId}:${attachmentId}`;

const getAlbumCompositionRevision = (payload: MediaOutboxPayload) =>
  Math.max(0, Math.trunc(Number(payload.compositionRevision) || 0));

const assertAlbumCompositionCurrent = async (
  ownerUserId: string,
  localMessageId: string,
  expectedRevision: number,
) => {
  const current = await ChatRepository.getOutboxItem(ownerUserId, localMessageId);
  if (!current || current.status === 'cancelled') throw new Error('chat_upload_cancelled');
  const payload = parseOutboxPayload(current);
  if (payload?.kind !== 'chat_media_send' || getAlbumCompositionRevision(payload) !== expectedRevision) {
    throw new Error('chat_album_composition_changed');
  }
};
const scheduledOwnerFlushes = new Map<string, {
  timer: ReturnType<typeof setTimeout>;
  dueAt: number;
  isCurrent: () => boolean;
}>();
const outboxFlushGate = createChatOutboxFlushGate<FlushResult>();
const guardedStatusChecks = new Map<string, { localMessageId: string; promise: Promise<GuardedStatusResult> }>();
type GuardedStatusResult = 'confirmed' | 'unresolved' | 'unavailable';

const nowIso = () => new Date().toISOString();

const createLocalTextMetadataJson = (args: {
  id: string;
  text: string;
  senderId: string;
  createdAt: string;
  replyToMessageId?: string | null;
}) =>
  JSON.stringify({
    id: args.id,
    clientMessageId: args.id,
    text: args.text,
    senderId: args.senderId,
    timestamp: args.createdAt,
    type: 'text',
    reactions: [],
    status: 'queued',
    replyToId: args.replyToMessageId ?? null,
  });

const createQueuedTextOutboxRow = (args: {
  ownerUserId: string;
  threadId: string;
  localMessageId: string;
  text: string;
  replyToMessageId?: string | null;
  metadataJson: string;
}): ChatPendingOutboxRow => {
  const createdAt = nowIso();
  return {
    id: args.localMessageId,
    local_message_id: args.localMessageId,
    thread_id: args.threadId,
    owner_user_id: args.ownerUserId,
    payload_json: JSON.stringify({
      kind: 'chat_text_send',
      senderId: args.ownerUserId,
      receiverId: args.threadId,
      text: args.text,
      messageType: 'text',
      clientMessageId: args.localMessageId,
      replyToMessageId: args.replyToMessageId ?? null,
      metadataJson: args.metadataJson,
    }),
    attempt_count: 0,
    max_attempts: DURABLE_OUTBOX_MAX_ATTEMPTS,
    next_retry_at: null,
    status: 'queued',
    error_code: null,
    error_message: null,
    created_at: createdAt,
    updated_at: createdAt,
  };
};

const ensureThreadShell = async (args: {
  ownerUserId: string;
  threadId: string;
  peerProfileId?: string | null;
  peerName?: string | null;
  peerAvatarUrl?: string | null;
}) => {
  const existing = await ChatRepository.getThreadById(args.ownerUserId, args.threadId);
  const now = nowIso();
  const thread: ChatThreadRow = {
    id: args.threadId,
    owner_user_id: args.ownerUserId,
    peer_user_id: existing?.peer_user_id ?? args.threadId,
    peer_profile_id: existing?.peer_profile_id ?? args.peerProfileId ?? null,
    peer_name: existing?.peer_name ?? args.peerName ?? null,
    peer_avatar_url: existing?.peer_avatar_url ?? args.peerAvatarUrl ?? null,
    peer_verified: existing?.peer_verified ?? 0,
    peer_presence_status: existing?.peer_presence_status ?? null,
    peer_last_active: existing?.peer_last_active ?? null,
    title: existing?.title ?? null,
    thread_type: existing?.thread_type ?? 'direct',
    last_message_id: existing?.last_message_id ?? null,
    last_message_preview: existing?.last_message_preview ?? null,
    last_message_sender_id: existing?.last_message_sender_id ?? null,
    last_message_status: existing?.last_message_status ?? null,
    last_message_media_kind: existing?.last_message_media_kind ?? null,
    last_message_edited_at: existing?.last_message_edited_at ?? null,
    last_message_reaction_emoji: existing?.last_message_reaction_emoji ?? null,
    last_message_reaction_user_id: existing?.last_message_reaction_user_id ?? null,
    last_message_reaction_created_at: existing?.last_message_reaction_created_at ?? null,
    last_message_reaction_target_type: existing?.last_message_reaction_target_type ?? null,
    last_activity_kind: existing?.last_activity_kind ?? null,
    last_activity_message_id: existing?.last_activity_message_id ?? null,
    last_activity_preview: existing?.last_activity_preview ?? null,
    last_activity_at: existing?.last_activity_at ?? null,
    last_message_at: existing?.last_message_at ?? null,
    unread_count: existing?.unread_count ?? 0,
    is_muted: existing?.is_muted ?? 0,
    is_pinned: existing?.is_pinned ?? 0,
    is_archived: existing?.is_archived ?? 0,
    local_status: existing?.local_status ?? 'active',
    remote_updated_at: existing?.remote_updated_at ?? null,
    local_updated_at: now,
    created_at: existing?.created_at ?? now,
  };

  await ChatRepository.upsertThreads(args.ownerUserId, [thread]);
};

const parseTextPayload = (item: ChatPendingOutboxRow): GuardedTextPayload | null => {
  try {
    const parsed = JSON.parse(item.payload_json) as GuardedTextPayload;
    if (!parsed || parsed.kind !== 'chat_text_send') return null;
    if (!parsed.senderId || !parsed.receiverId || typeof parsed.text !== 'string') return null;
    if (
      parsed.messageType === 'provider_expression'
      && !parseChatProviderMediaReference(parsed.providerMedia)
    ) return null;
    return parsed;
  } catch {
    return null;
  }
};

const parseOutboxPayload = (item: ChatPendingOutboxRow): ChatOutboxPayload | null => {
  try {
    const parsed = JSON.parse(item.payload_json) as ChatOutboxPayload;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
};

const getModerationRejectionError = (error: unknown): unknown | null => {
  const candidate = error as { code?: unknown; message?: unknown; failures?: { error?: unknown }[] };
  if (
    isChatMediaModerationRejection(candidate?.code) ||
    isChatMediaModerationRejection(candidate?.message)
  ) {
    return error;
  }
  for (const failure of candidate?.failures ?? []) {
    const nested = getModerationRejectionError(failure?.error);
    if (nested) return nested;
  }
  return null;
};

const discardModerationRejectedOutboxItem = async (
  dispatch: ChatOutboxDispatch,
  item: ChatPendingOutboxRow,
  payload: MediaOutboxPayload | ViewOnceOutboxPayload,
  options?: { emitNotice?: boolean; recoveredReason?: 'image_content_not_allowed'; compareSnapshot?: boolean },
) => {
  dispatch.assertActive();
  const operationKey = mediaRejectionOperationKey(item, payload);
  const previousRejection = unsettledMediaRejections.get(operationKey);
  const recoveredReason = previousRejection?.recoveredReason ?? options?.recoveredReason;
  const canPublishNotice = previousRejection?.canPublishNotice ??
    (options?.emitNotice === false || recoveredReason ? () => false : dispatch.isCurrent);
  unsettledMediaRejections.set(operationKey, { canPublishNotice, recoveredReason });

  // The authoritative rejection is final even if SQLite cannot retire the
  // pending projection yet. Recover settlement without submitting media again.
  let discarded: boolean;
  try {
    discarded = await ChatRepository.discardRejectedOutboxMessage(
      item.owner_user_id,
      item.thread_id,
      item.local_message_id,
      dispatch.assertActive,
      recoveredReason ? { reason: recoveredReason, expectedItem: options?.compareSnapshot ? item : undefined } : undefined,
    );
  } catch (error) {
    if (!dispatch.isCurrent()) return 'changed';
    captureException(error, { where: 'ChatOutboxService.discardModerationRejectedOutboxItem' });
    const persisted = await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'failed', {
      code: recoveredReason ? CHAT_MEDIA_OUTCOME_REJECTED : CHAT_MEDIA_POLICY_REJECTED,
      message: recoveredReason,
    }, options?.compareSnapshot ? { expectedItem: item } : undefined, dispatch.assertActive).catch((storageError) => {
      if (dispatch.isCurrent()) {
        captureException(storageError, { where: 'ChatOutboxService.persistMediaRejection' });
      }
      return false;
    });
    return persisted ? 'settled' : 'deferred';
  }
  unsettledMediaRejections.delete(operationKey);
  if (!discarded || !dispatch.isCurrent()) return 'changed';

  const clientMessageId = payload.clientMessageId ?? item.local_message_id;
  const viewOnce = payload.kind === 'chat_view_once_send';
  const files: MediaOutboxFile[] = payload.kind === 'chat_media_send'
    ? payload.albumItems?.length
      ? payload.albumItems
      : payload.localUri && payload.fileName && payload.contentType && payload.attachmentId
        ? [{
            localUri: payload.localUri,
            fileName: payload.fileName,
            contentType: payload.contentType,
            attachmentId: payload.attachmentId,
            byteSize: payload.byteSize,
            mediaType: payload.mediaType === 'video' ? 'video' : 'image',
            previewLocalUri: payload.previewLocalUri,
            previewByteSize: payload.previewByteSize,
          }]
        : []
    : payload.localUri && payload.fileName && payload.contentType && payload.attachmentId
      ? [{
          localUri: payload.localUri,
          fileName: payload.fileName,
          contentType: payload.contentType,
          attachmentId: payload.attachmentId,
          byteSize: payload.byteSize,
          mediaType: payload.attachmentType === 'video' ? 'video' : 'image',
        }]
      : [];

  if (canPublishNotice()) {
    publishChatMediaRejectionNotice({
      ownerUserId: item.owner_user_id,
      threadId: item.thread_id,
      localMessageId: item.local_message_id,
      attachmentType: 'image',
      reasonCategory: CHAT_MEDIA_POLICY_REJECTED,
      viewOnce,
    });
  }

  await Promise.all(files.flatMap((file) => [
    removeStagedOfflineChatUpload(file.localUri),
    removeChatAttachmentPreview(file.previewLocalUri),
  ]));

  if (!dispatch.isCurrent() || !payload.receiverId || !payload.senderId || files.length === 0) return 'settled';
  const remoteAttachments = files.map((file) => {
    const mediaType = file.mediaType ?? (file.contentType.startsWith('video/') ? 'video' : 'image');
    const bucketId = viewOnce
      ? CHAT_MEDIA_BUCKET
      : payload.kind === 'chat_media_send' && payload.albumItems?.length
        ? resolveChatAlbumUploadBucket(file)
        : uploadBucketForMedia(mediaType);
    return {
      attachmentId: file.attachmentId,
      bucketId,
      storagePath: buildDeterministicChatAttachmentPath({
        senderId: payload.senderId!,
        receiverId: payload.receiverId!,
        clientMessageId,
        attachmentId: file.attachmentId,
        fileName: file.fileName,
        mimeType: file.contentType,
      }),
      previewStoragePath: !viewOnce && (mediaType === 'image' || mediaType === 'video')
        ? buildDeterministicChatPreviewPath({
            senderId: payload.senderId!,
            receiverId: payload.receiverId!,
            clientMessageId,
            attachmentId: file.attachmentId,
          })
        : null,
    };
  });

  // The server owns quarantine/evidence retention. This only asks the
  // attachment lifecycle to remove sender staging objects.
  void cancelChatAttachmentBatch({
    receiverId: payload.receiverId,
    clientMessageId,
    attachments: remoteAttachments,
  }, dispatch.client).catch((cleanupError) => {
    observeChatAttachmentLifecycle('cleanup_failed', {
      clientMessageId,
      attachmentCount: files.length,
      mediaType: viewOnce ? 'view_once_image' : 'image',
    }, cleanupError);
  });
  return 'settled';
};

const assertOutboxNotCancelled = async (ownerUserId: string, localMessageId: string) => {
  const current = await ChatRepository.getOutboxItem(ownerUserId, localMessageId);
  if (current?.status === 'cancelled') {
    throw new Error('chat_upload_cancelled');
  }
};

const uploadQueuedPrivateChatMedia = async (
  dispatch: ChatOutboxDispatch,
  payload: MediaOutboxPayload | ViewOnceOutboxPayload,
  file: Pick<MediaOutboxFile, 'localUri' | 'fileName' | 'contentType' | 'attachmentId' | 'byteSize' | 'mediaType'>,
  onProgress?: (fraction: number) => void,
) => {
  if (!payload.senderId || !payload.receiverId || !file.localUri || !file.fileName || !file.contentType) {
    throw new Error('invalid_media_payload');
  }
  const accessToken = dispatch.accessToken();
  if (!accessToken) throw new Error('unauthenticated_storage');

  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || '';
  const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';
  if (!supabaseUrl || !supabaseAnonKey) throw new Error('missing_supabase_upload_config');

  const clientMessageId = payload.clientMessageId?.trim();
  if (!clientMessageId) throw new Error('missing_client_message_id');
  const attachmentId = file.attachmentId?.trim() || await createLegacyChatAttachmentId(
    `${payload.senderId}:${payload.receiverId}:${clientMessageId}:${
      payload.kind === 'chat_view_once_send' ? payload.attachmentType : payload.mediaType || 'media'
    }`,
  );
  const filePath = buildDeterministicChatAttachmentPath({
    senderId: payload.senderId,
    receiverId: payload.receiverId,
    clientMessageId,
    attachmentId,
    fileName: file.fileName,
    mimeType: file.contentType,
  });
  await ChatUploadTransport.upload({
    bucket: payload.kind === 'chat_media_send'
      ? payload.albumItems?.length
        ? resolveChatAlbumUploadBucket(file)
        : uploadBucketForMedia(payload.mediaType)
      : CHAT_MEDIA_BUCKET,
    objectPath: filePath,
    localUri: file.localUri,
    fileName: file.fileName,
    contentType: file.contentType,
    byteSize: file.byteSize,
    accessToken,
    getAccessToken: dispatch.accessToken,
    anonKey: supabaseAnonKey,
    supabaseUrl,
    ownerUserId: payload.senderId,
    onProgress: onProgress ? ({ fraction }) => onProgress(fraction) : undefined,
  });
  return filePath;
};

const sendViewOnceOutboxItem = async (
  dispatch: ChatOutboxDispatch,
  item: ChatPendingOutboxRow,
  payload: ViewOnceOutboxPayload,
) => {
  if (
    !payload.senderId || !payload.receiverId || !payload.localUri ||
    !payload.fileName || !payload.contentType || !payload.attachmentId ||
    !payload.attachmentType || !payload.encryptedKeySender ||
    !payload.encryptedKeyReceiver || !payload.encryptedKeyNonce ||
    !payload.encryptedMediaNonce || !payload.senderPublicKey
    || payload.viewOncePolicyVersion !== 'secure-view-once-v1'
    || payload.viewOnceSenderPolicyAttested !== true
  ) {
    await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'failed', {
      code: 'invalid_payload',
      message: 'Invalid encrypted media outbox payload',
    }, undefined, dispatch.assertActive);
    return { sent: false, threadId: item.thread_id };
  }

  const clientMessageId = payload.clientMessageId ?? item.local_message_id;
  if (!await ChatRepository.markOutboxItemAttempting(item, dispatch.assertActive)) {
    return { sent: false, threadId: item.thread_id };
  }
  const canonicalBeforeUpload = await fetchExistingClientMessage(
    dispatch, payload.senderId, payload.receiverId,
    clientMessageId,
  ).catch(() => null);
  if (canonicalBeforeUpload) {
    if (!await settleOutboxItem(dispatch, item, canonicalBeforeUpload, payload)) {
      return { sent: false, threadId: item.thread_id, deferStorageRetry: true };
    }
    await removeStagedOfflineChatUpload(payload.localUri);
    return { sent: true, threadId: item.thread_id };
  }

  let remoteRow: RemoteMessageRow | null = null;
  try {
    const sourceInfo = await FileSystem.getInfoAsync(payload.localUri);
    if (!sourceInfo.exists) throw new Error('chat_upload_source_unavailable');
    observeChatAttachmentLifecycle('upload_started', {
      clientMessageId,
      attachmentId: payload.attachmentId,
      attachmentCount: 1,
      mediaType: `view_once_${payload.attachmentType}`,
      attemptCount: item.attempt_count + 1,
    });
    const encryptedPath = await uploadQueuedPrivateChatMedia(dispatch, payload, {
      localUri: payload.localUri,
      fileName: payload.fileName,
      contentType: payload.contentType,
      attachmentId: payload.attachmentId,
      byteSize: payload.byteSize,
    });
    await assertOutboxNotCancelled(item.owner_user_id, item.local_message_id);
    observeChatAttachmentLifecycle('upload_completed', {
      clientMessageId,
      attachmentId: payload.attachmentId,
      attachmentCount: 1,
      mediaType: `view_once_${payload.attachmentType}`,
    });
    observeChatAttachmentLifecycle('finalize_started', {
      clientMessageId,
      attachmentId: payload.attachmentId,
      attachmentCount: 1,
      mediaType: `view_once_${payload.attachmentType}`,
    });
    if (!await writeMediaPublicationPhase(dispatch, item, payload, true)) {
      return mediaRecoveryFlushResult('unavailable', item.thread_id);
    }
    remoteRow = await finalizeChatAttachment({
      receiverId: payload.receiverId,
      clientMessageId,
      attachmentId: payload.attachmentId,
      attachmentType: payload.attachmentType,
      bucketId: CHAT_MEDIA_BUCKET,
      storagePath: encryptedPath,
      originalName: payload.fileName.replace(/\.enc$/i, ''),
      mimeType: payload.contentType,
      byteSize: payload.byteSize ?? null,
      replyToMessageId: payload.replyToMessageId ?? null,
      isViewOnce: true,
      encryptedKeySender: payload.encryptedKeySender,
      encryptedKeyReceiver: payload.encryptedKeyReceiver,
      encryptedKeyNonce: payload.encryptedKeyNonce,
      encryptedMediaNonce: payload.encryptedMediaNonce,
      encryptedMediaAlg: 'nacl-secretbox',
      senderPublicKey: payload.senderPublicKey,
      viewOncePolicyVersion: payload.viewOncePolicyVersion,
      viewOnceSenderPolicyAttested: payload.viewOnceSenderPolicyAttested,
      attachmentIndex: 0,
      expectedCount: 1,
    }, dispatch.client) as RemoteMessageRow;
    observeChatAttachmentLifecycle('ready', {
      clientMessageId,
      attachmentId: payload.attachmentId,
      attachmentCount: 1,
      mediaType: `view_once_${payload.attachmentType}`,
    });
  } catch (error) {
    dispatch.assertActive();
    if (isChatMaintenanceError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (errorMessage.includes('chat_upload_cancelled') || errorMessage.includes('attachment_batch_cancelled')) {
      const cancellationCode = errorMessage.includes('attachment_batch_cancelled')
        ? 'attachment_batch_cancelled'
        : 'chat_upload_cancelled';
      if (!await settleCancelledAttachmentAttempt(dispatch, item, cancellationCode)) {
        return { sent: false, threadId: item.thread_id, deferStorageRetry: true };
      }
      await removeStagedOfflineChatUpload(payload.localUri);
      observeChatAttachmentLifecycle('cancelled', {
        clientMessageId,
        attachmentId: payload.attachmentId,
        attachmentCount: 1,
        mediaType: `view_once_${payload.attachmentType}`,
      });
      return { sent: false, threadId: item.thread_id };
    }
    if (errorMessage.includes('chat_upload_source_unavailable')) {
      await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'failed', {
        code: 'attachment_source_missing',
        message: 'The encrypted staged file is no longer available. Choose the media again.',
      }, undefined, dispatch.assertActive);
      return { sent: false, threadId: item.thread_id };
    }
    observeChatAttachmentLifecycle('failed', {
      clientMessageId,
      attachmentId: payload.attachmentId,
      attachmentCount: 1,
      mediaType: `view_once_${payload.attachmentType}`,
      attemptCount: item.attempt_count + 1,
    }, error);
    if (getModerationRejectionError(error)) {
      const settled = await discardModerationRejectedOutboxItem(dispatch, item, payload);
      return mediaRecoveryFlushResult(settled === 'deferred' ? 'storage_unavailable' : 'rejected', item.thread_id);
    }
    const recovery = await recoverAmbiguousMediaRequest(dispatch, item, payload, error);
    if (recovery) return recovery;
    const existing = await fetchExistingClientMessage(dispatch, payload.senderId, payload.receiverId, clientMessageId).catch(() => null);
    if (!existing) {
      await scheduleOutboxRetry(dispatch, item, error, 'send_failed', 'Unable to send encrypted media');
      return { sent: false, threadId: item.thread_id };
    }
    remoteRow = existing;
  }

  if (!await settleOutboxItem(dispatch, item, remoteRow, payload)) {
    return { sent: false, threadId: item.thread_id, deferStorageRetry: true };
  }
  await removeStagedOfflineChatUpload(payload.localUri);
  return { sent: true, threadId: item.thread_id };
};

const uploadQueuedPrivateChatPreview = async (
  dispatch: ChatOutboxDispatch,
  payload: MediaOutboxPayload,
  file: MediaOutboxFile,
) => {
  if (!payload.senderId || !payload.receiverId || !payload.clientMessageId || !file.previewLocalUri) {
    return null;
  }
  const accessToken = dispatch.accessToken();
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || '';
  const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';
  if (!accessToken || !supabaseUrl || !anonKey) throw new Error('unauthenticated_storage');
  const path = buildDeterministicChatPreviewPath({
    senderId: payload.senderId,
    receiverId: payload.receiverId,
    clientMessageId: payload.clientMessageId,
    attachmentId: file.attachmentId,
  });
  await ChatUploadTransport.upload({
    bucket: uploadBucketForMedia(file.contentType.startsWith('image/') ? 'image' : 'video'),
    objectPath: path,
    localUri: file.previewLocalUri,
    fileName: `${file.attachmentId}-preview.jpg`,
    contentType: 'image/jpeg',
    byteSize: file.previewByteSize,
    accessToken,
    getAccessToken: dispatch.accessToken,
    anonKey,
    supabaseUrl,
  });
  return path;
};

const uploadQueuedVoice = async (dispatch: ChatOutboxDispatch, payload: VoiceOutboxPayload) => {
  if (!payload.senderId || !payload.receiverId || !payload.localUri || !payload.fileName || !payload.contentType) {
    throw new Error('invalid_voice_payload');
  }
  const clientMessageId = payload.clientMessageId?.trim();
  if (!clientMessageId) throw new Error('missing_client_message_id');
  const attachmentId = payload.attachmentId?.trim() || await createLegacyChatAttachmentId(
    `${payload.senderId}:${payload.receiverId}:${clientMessageId}:audio`,
  );
  payload.attachmentId = attachmentId;
  const filePath = buildDeterministicChatAttachmentPath({
    senderId: payload.senderId,
    receiverId: payload.receiverId,
    clientMessageId,
    attachmentId,
    fileName: payload.fileName,
    mimeType: payload.contentType,
  });
  const accessToken = dispatch.accessToken();
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || '';
  const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';
  if (!accessToken || !supabaseUrl || !supabaseAnonKey) throw new Error('unauthenticated_storage');
  await ChatUploadTransport.upload({
    bucket: VOICE_MESSAGES_BUCKET,
    objectPath: filePath,
    localUri: payload.localUri,
    fileName: payload.fileName,
    contentType: payload.contentType,
    accessToken,
    getAccessToken: dispatch.accessToken,
    anonKey: supabaseAnonKey,
    supabaseUrl,
  });
  return filePath;
};


const fetchExistingClientMessage = async (
  dispatch: ChatOutboxDispatch,
  senderId: string,
  receiverId: string,
  clientMessageId: string,
) => {
  const fetchMessage = (columns: string) => dispatch.client
    .from('messages')
    .select(columns)
    .eq('sender_id', senderId)
    .eq('receiver_id', receiverId)
    .eq('client_message_id', clientMessageId)
    .maybeSingle()
    .overrideTypes<RemoteMessageRow, { merge: false }>();

  dispatch.assertActive();
  let { data, error } = await fetchMessage(`${REMOTE_MESSAGE_SELECT},${CANONICAL_RECEIPT_SELECT}`);
  dispatch.assertActive();
  if (isCanonicalReceiptColumnsUnavailable(error)) {
    ({ data, error } = await fetchMessage(REMOTE_MESSAGE_SELECT));
  }
  dispatch.assertActive();
  if (error) throw error;
  return data;
};

const settleOutboxItem = async (
  dispatch: ChatOutboxDispatch,
  item: ChatPendingOutboxRow,
  row: RemoteMessageRow,
  payload: ChatOutboxPayload,
  compareSnapshot = false,
) => {
  dispatch.assertActive();
  if (
    !row.id || row.sender_id !== dispatch.ownerUserId ||
    row.receiver_id !== payload.receiverId ||
    row.client_message_id !== (payload.clientMessageId ?? item.local_message_id)
  ) {
    throw new Error('chat_outbox_canonical_identity_mismatch');
  }
  const settled = await ChatRepository.settleOutboxMessage(
    item.owner_user_id,
    item.thread_id,
    item.local_message_id,
    toLocalMessageRow(item.owner_user_id, item.thread_id, row, payload),
    dispatch.assertActive,
    compareSnapshot ? item : undefined,
  );
  dispatch.assertActive();
  return settled;
};

type RecoverableMediaPayload = MediaOutboxPayload | ViewOnceOutboxPayload;
type MediaRecoveryResult =
  | 'accepted'
  | 'rejected'
  | 'ready_to_finalize'
  | 'unresolved'
  | 'storage_unavailable'
  | 'unavailable';

const needsMediaPublicationOutcome = (item: ChatPendingOutboxRow, payload: RecoverableMediaPayload) => {
  if (payload.publicationOutcomeRequired === true || item.error_code === CHAT_MEDIA_OUTCOME_UNRESOLVED) return true;
  if (item.status !== 'sending' || payload.publicationOutcomeRequired === false) return false;
  // Old photo rows durably finish transfer before moderation starts. Old view-once
  // rows have no equivalent phase marker, so their interrupted send is uncertain.
  if (payload.kind === 'chat_view_once_send') return true;
  return payload.albumItems?.length
    ? payload.albumItems.every((file) => file.uploadCompleted === true || file.transferState === 'uploaded')
    : payload.uploadCompleted === true;
};

const writeMediaPublicationPhase = async (
  dispatch: ChatOutboxDispatch,
  item: ChatPendingOutboxRow,
  payload: RecoverableMediaPayload,
  required: boolean,
) => {
  const saved = await ChatRepository.setOutboxPublicationOutcomeRequired(
    item, required, payload.kind === 'chat_view_once_send' ? 0 : getAlbumCompositionRevision(payload),
    dispatch.assertActive,
  );
  dispatch.assertActive();
  if (saved) payload.publicationOutcomeRequired = required;
  return saved;
};

const canRepeatMediaRequest = (error: unknown) => error instanceof ChatAttachmentFunctionError && (
  error.status === 401 && error.code === 'unauthorized' ||
  error.retryable === true && (
    error.status === 429 && ['image_moderation_rate_limited', 'caption_moderation_rate_limited'].includes(error.code) ||
    error.status === 503 && [
      'image_moderation_unavailable', 'encrypted_image_moderation_unavailable', 'caption_moderation_unavailable',
    ].includes(error.code)
  )
);

const settleCancelledAttachmentAttempt = async (
  dispatch: ChatOutboxDispatch,
  item: ChatPendingOutboxRow,
  code: 'attachment_batch_cancelled' | 'chat_upload_cancelled',
) => {
  const current = await ChatRepository.getOutboxItem(item.owner_user_id, item.local_message_id);
  dispatch.assertActive();
  if (!current || current.owner_user_id !== item.owner_user_id || current.thread_id !== item.thread_id ||
    current.id !== item.id || current.local_message_id !== item.local_message_id || current.recovery_quarantined) {
    return false;
  }
  if (current.status === 'cancelled') return true;
  if (current.status !== 'sending') return false;
  return ChatRepository.markOutboxItemStatus(
    item.owner_user_id,
    item.local_message_id,
    'cancelled',
    { code, message: 'This attachment send was cancelled before publication.' },
    { expectedItem: current },
    dispatch.assertActive,
  );
};

const isDefiniteMediaRefusal = (error: unknown) => error instanceof ChatAttachmentFunctionError &&
  error.retryable === false && error.status !== null && error.status >= 400 && error.status < 500;

const mediaOutcomeLookupAttachments = async (payload: RecoverableMediaPayload, clientMessageId: string) => {
  if (payload.kind === 'chat_media_send' && payload.albumItems?.length) {
    return payload.albumItems.map((file) => {
      const attachmentType = resolveChatAlbumItemMediaType(file);
      return {
        attachmentId: file.attachmentId,
        attachmentType,
        bucketId: resolveChatAlbumUploadBucket(file),
        storagePath: buildDeterministicChatAttachmentPath({
          senderId: payload.senderId!, receiverId: payload.receiverId!, clientMessageId,
          attachmentId: file.attachmentId, fileName: file.fileName, mimeType: file.contentType,
        }),
        mimeType: file.contentType,
        previewStoragePath: attachmentType === 'image'
          ? buildDeterministicChatPreviewPath({
              senderId: payload.senderId!, receiverId: payload.receiverId!, clientMessageId,
              attachmentId: file.attachmentId,
            })
          : null,
      };
    });
  }
  const attachmentType = payload.kind === 'chat_view_once_send' ? payload.attachmentType : payload.mediaType;
  if (!attachmentType || !payload.contentType) return [];
  const attachmentId = payload.attachmentId || await createLegacyChatAttachmentId(
    `${payload.senderId}:${payload.receiverId}:${clientMessageId}:${attachmentType}`,
  );
  if (payload.kind === 'chat_view_once_send') {
    return [{ attachmentId, attachmentType, mimeType: payload.contentType }];
  }
  const fileName = payload.fileName || 'attachment';
  return [{
    attachmentId,
    attachmentType,
    bucketId: uploadBucketForMedia(attachmentType),
    storagePath: buildDeterministicChatAttachmentPath({
      senderId: payload.senderId!, receiverId: payload.receiverId!, clientMessageId,
      attachmentId, fileName, mimeType: payload.contentType,
    }),
    mimeType: payload.contentType,
    previewStoragePath: attachmentType === 'image'
      ? buildDeterministicChatPreviewPath({
          senderId: payload.senderId!, receiverId: payload.receiverId!, clientMessageId, attachmentId,
        })
      : null,
  }];
};

const recoverMediaPublicationOutcome = async (
  dispatch: ChatOutboxDispatch,
  item: ChatPendingOutboxRow,
  payload: RecoverableMediaPayload,
  trigger: 'automatic' | 'manual' = 'automatic',
): Promise<MediaRecoveryResult> => {
  const owner = dispatch.ownerUserId;
  if (!dispatch.isCurrent() || item.recovery_quarantined || item.owner_user_id !== owner || payload.senderId !== owner ||
    !payload.receiverId || payload.receiverId !== item.thread_id) return 'unavailable';
  const clientMessageId = payload.clientMessageId ?? item.local_message_id;
  const viewOnce = payload.kind === 'chat_view_once_send';
  const canonicalType = viewOnce ? payload.attachmentType : payload.albumItems?.length
    ? resolveChatAlbumItemMediaType(payload.albumItems[0]) : payload.mediaType;
  const lookupCanonical = () => fetchExistingClientMessage(dispatch, owner, item.thread_id, clientMessageId).catch(() => null);
  const matchesCanonical = (row: RemoteMessageRow | null): row is RemoteMessageRow => Boolean(row &&
    row.sender_id === owner && row.receiver_id === item.thread_id && row.client_message_id === clientMessageId &&
    row.message_type === canonicalType && Boolean(row.is_view_once) === viewOnce);
  let canonical = await lookupCanonical();
  if (!dispatch.isCurrent()) return 'unavailable';
  try {
    if (!matchesCanonical(canonical)) {
      const attachments = await mediaOutcomeLookupAttachments(payload, clientMessageId);
      dispatch.assertActive();
      const result = attachments.length ? await getChatAttachmentPublicationOutcome({
        receiverId: item.thread_id, clientMessageId, isViewOnce: viewOnce, attachments,
      }, dispatch.client).catch(() => ({ outcome: 'UNKNOWN' as const })) : { outcome: 'UNKNOWN' as const };
      if (!dispatch.isCurrent()) return 'unavailable';
      if (result.outcome === 'TERMINALLY_REJECTED') {
        const settled = await discardModerationRejectedOutboxItem(dispatch, item, payload, {
          recoveredReason: result.reason, compareSnapshot: true,
        });
        captureMessage('chat_media_outcome_recovery', { trigger, outcome: 'rejected' });
        return settled === 'settled' ? 'rejected' : settled === 'deferred' ? 'storage_unavailable' : 'unavailable';
      }
      if (result.outcome === 'READY_TO_FINALIZE') {
        const resumed = await ChatRepository.resumeOutboxAfterApprovedPreflight(
          item,
          payload.kind === 'chat_view_once_send' ? 0 : getAlbumCompositionRevision(payload),
          dispatch.assertActive,
        );
        captureMessage('chat_media_outcome_recovery', {
          trigger,
          outcome: resumed ? 'ready_to_finalize' : 'local_resume_rejected',
        });
        return resumed ? 'ready_to_finalize' : 'unavailable';
      }
      canonical = result.outcome === 'ACCEPTED' ? await lookupCanonical() : null;
      if (result.outcome === 'ACCEPTED' && canonical?.id !== result.messageId) canonical = null;
      if (!dispatch.isCurrent()) return 'unavailable';
    }
    if (matchesCanonical(canonical)) {
      if (!await settleOutboxItem(dispatch, item, canonical, payload, true)) return 'unavailable';
      const files = payload.kind === 'chat_media_send' ? payload.albumItems : null;
      await Promise.all((files?.length ? files : [payload]).flatMap((file) => [
        removeStagedOfflineChatUpload(file.localUri),
        removeChatAttachmentPreview('previewLocalUri' in file ? file.previewLocalUri : null),
      ]));
      captureMessage('chat_media_outcome_recovery', { trigger, outcome: 'accepted' });
      return 'accepted';
    }
    const lookupCount = Math.max(0, Math.trunc(payload.publicationOutcomeLookupCount ?? 0)) + 1;
    const parked = await ChatRepository.parkUnresolvedMediaOutcome(
      item,
      new Date(Date.now() + getRetryDelayMs(lookupCount)).toISOString(),
      dispatch.assertActive,
    );
    captureMessage('chat_media_outcome_recovery', {
      trigger,
      outcome: parked ? 'unresolved_deferred' : 'local_defer_rejected',
      lookupAttempt: lookupCount,
    });
    return parked ? 'unresolved' : 'unavailable';
  } catch (error) {
    if (!dispatch.isCurrent()) return 'unavailable';
    captureException(error, { where: 'ChatOutboxService.recoverMediaPublicationOutcome' });
    return 'storage_unavailable';
  }
};

const recoverClaimedMediaPublication = async (
  dispatch: ChatOutboxDispatch,
  item: ChatPendingOutboxRow,
  payload: RecoverableMediaPayload,
): Promise<MediaRecoveryResult> => {
  const current = await ChatRepository.getOutboxItem(item.owner_user_id, item.local_message_id).catch(() => null);
  if (!dispatch.isCurrent()) return 'unavailable';
  if (!current) return 'storage_unavailable';
  const currentPayload = parseOutboxPayload(current);
  if ((currentPayload?.kind !== 'chat_media_send' && currentPayload?.kind !== 'chat_view_once_send') ||
    current.id !== item.id || current.thread_id !== item.thread_id || current.status !== 'sending' ||
    current.attempt_count !== item.attempt_count + 1 || currentPayload?.kind !== payload.kind ||
    payload.kind === 'chat_media_send' && currentPayload?.kind === 'chat_media_send' &&
      getAlbumCompositionRevision(payload) !== getAlbumCompositionRevision(currentPayload)) return 'unavailable';
  return recoverMediaPublicationOutcome(dispatch, current, currentPayload);
};

const mediaRecoveryFlushResult = (result: MediaRecoveryResult, threadId: string) => ({
  sent: result === 'accepted', threadId, deferStorageRetry: result === 'storage_unavailable',
});

const recoverAmbiguousMediaRequest = async (
  dispatch: ChatOutboxDispatch,
  item: ChatPendingOutboxRow,
  payload: RecoverableMediaPayload,
  error: unknown,
) => {
  if (!payload.publicationOutcomeRequired || isDefiniteMediaRefusal(error)) return null;
  if (canRepeatMediaRequest(error)) {
    try {
      if (await writeMediaPublicationPhase(dispatch, item, payload, false)) return null;
      return mediaRecoveryFlushResult('unavailable', item.thread_id);
    } catch (storageError) {
      if (dispatch.isCurrent()) captureException(storageError, { where: 'ChatOutboxService.mediaRetryPhase' });
      return mediaRecoveryFlushResult('storage_unavailable', item.thread_id);
    }
  }
  const result = await recoverClaimedMediaPublication(dispatch, item, payload);
  return mediaRecoveryFlushResult(result, item.thread_id);
};

const getErrorInfo = (error: unknown, fallbackCode: string, fallbackMessage: string) => ({
  code: (error as { code?: string })?.code ?? fallbackCode,
  message: (error as { message?: string })?.message ?? fallbackMessage,
});

const GUARDED_SEND_FAILURE_MESSAGE = 'Unable to send queued message';
const MAX_GUARD_ERROR_BODY_LENGTH = 1024;

const isMessagingBlockedGuardResponse = async (response: Response) => {
  try {
    if (
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
      Number(response.headers.get('content-length')) > MAX_GUARD_ERROR_BODY_LENGTH
    ) return false;

    const body = await response.text();
    if (body.length > MAX_GUARD_ERROR_BODY_LENGTH) return false;
    const payload: unknown = JSON.parse(body);
    return Boolean(payload && typeof payload === 'object' &&
      Object.keys(payload).length === 1 && 'code' in payload && payload.code === CHAT_MESSAGING_BLOCKED);
  } catch {
    return false;
  }
};

// Only use the business decision from the authenticated, session-bound
// private-message-guard-send response. Relay errors bypass this contract.
const classifyGuardedSendError = async (error: unknown) => {
  if (error instanceof FunctionsHttpError) {
    const response: Response = error.context;
    if (hasStagingChatMaintenance() && await isChatMaintenanceResponse(response)) {
      throw Object.assign(new Error(CHAT_MAINTENANCE_HELD), {
        code: CHAT_MAINTENANCE_HELD, status: 503, retryable: true,
      });
    }
    if (response.status === 403 && await isMessagingBlockedGuardResponse(response)) {
      const { outboxMessage } = getChatGuardFailurePresentation({ code: CHAT_MESSAGING_BLOCKED });
      return { terminal: true, code: CHAT_MESSAGING_BLOCKED, message: outboxMessage };
    }
    if (response.status === 401) {
      // The bound client's fetch transport already triggers shared auth refresh on 401.
      return { terminal: false, code: 'chat_auth_refresh_required', message: 'Waiting for sign-in to recover' };
    }
    if (response.status === 429) {
      return { terminal: false, code: 'chat_guard_rate_limited', message: GUARDED_SEND_FAILURE_MESSAGE };
    }
    if (response.status === 408 || response.status >= 500) {
      return { terminal: false, code: 'chat_guard_unavailable', message: GUARDED_SEND_FAILURE_MESSAGE };
    }
  } else if (error instanceof FunctionsFetchError || error instanceof FunctionsRelayError) {
    return { terminal: false, code: 'chat_guard_unavailable', message: GUARDED_SEND_FAILURE_MESSAGE };
  }
  return { terminal: false, code: 'send_failed', message: GUARDED_SEND_FAILURE_MESSAGE };
};

const getRetryDelayMs = (attemptCount: number) => {
  const index = Math.max(0, Math.min(attemptCount - 1, RETRY_DELAYS_MS.length - 1));
  return RETRY_DELAYS_MS[index];
};

const isOutboxNetworkAvailable = async () => {
  // Unknown reachability still permits an attempt, but a known offline state
  // leaves durable work for the connectivity or app-resume signal.
  const state = await fetchNetInfo().catch(() => null);
  return state?.isConnected !== false && state?.isInternetReachable !== false;
};

const scheduleOwnerOutboxFlush = (dispatch: ChatOutboxDispatch, delayMs: number) => {
  if (!dispatch.isCurrent()) return;
  const { ownerUserId } = dispatch;
  const dueAt = Date.now() + Math.max(250, delayMs);
  const existing = scheduledOwnerFlushes.get(ownerUserId);
  if (existing?.isCurrent() && existing.dueAt <= dueAt) return;
  if (existing) clearTimeout(existing.timer);

  const timer = setTimeout(() => {
    scheduledOwnerFlushes.delete(ownerUserId);
    // Foreground coordinators flush the durable queue again on resume. Avoid
    // starting a request that iOS is about to suspend immediately.
    if (AppState.currentState !== 'active' || !dispatch.isCurrent()) return;
    void ChatOutboxService.flushPending(ownerUserId).catch((error) => {
      captureException(error, { where: 'ChatOutboxService.scheduledFlush' });
    });
  }, Math.max(250, dueAt - Date.now()));
  scheduledOwnerFlushes.set(ownerUserId, { timer, dueAt, isCurrent: dispatch.isCurrent });
};

const deferMaintenanceOutboxAttempt = async (dispatch: ChatOutboxDispatch, item: ChatPendingOutboxRow) => {
  const claimed = await ChatRepository.getOutboxItem(item.owner_user_id, item.local_message_id);
  dispatch.assertActive();
  if (!claimed || claimed.id !== item.id || claimed.status !== 'sending' || claimed.recovery_quarantined ||
    claimed.attempt_count !== item.attempt_count + 1) return;

  const guarded = parseOutboxPayload(claimed)?.kind === 'chat_text_send';
  // A late hold can hide a successful response. Keep the guarded claim counted.
  await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'queued', {
    code: CHAT_MAINTENANCE_HELD,
    message: 'Chat is temporarily paused. This message is still queued.',
  }, {
    expectedItem: claimed,
    nextRetryAt: new Date(Date.now() + CHAT_MAINTENANCE_RETRY_MS).toISOString(),
    ...(guarded ? { guardedDeliveryState: 'uncertain' } as const : { returnClaimedAttempt: true }),
  }, dispatch.assertActive);
};

const deferGuardedOutcome = (
  dispatch: ChatOutboxDispatch,
  item: ChatPendingOutboxRow,
  options?: { reconcileOnly?: boolean; failure?: { code: string; message: string } },
) => ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'queued', {
  code: options?.reconcileOnly || item.error_code === GUARDED_RECONCILE_ONLY
    ? GUARDED_RECONCILE_ONLY
    : options?.failure?.code ?? GUARDED_OUTCOME_UNCERTAIN,
  message: options?.failure?.message ?? 'Waiting for the server to confirm this message.',
}, {
  expectedItem: item,
  ...(parseTextPayload(item)?.guardedDeliveryState === 'rejected' ? {} : { guardedDeliveryState: 'uncertain' }),
  nextRetryAt: new Date(Date.now() + getRetryDelayMs(item.attempt_count)).toISOString(),
}, dispatch.assertActive);

const scheduleOutboxRetry = async (
  dispatch: ChatOutboxDispatch,
  item: ChatPendingOutboxRow,
  error: unknown,
  fallbackCode: string,
  fallbackMessage: string,
  options?: { maxAutomaticAttempts?: number },
) => {
  dispatch.assertActive();
  const payload = parseOutboxPayload(item);
  const rawErrorInfo = getErrorInfo(error, fallbackCode, fallbackMessage);
  const errorInfo = payload?.kind === 'chat_media_send' &&
    String(rawErrorInfo.message ?? '').toLowerCase().includes('row-level security')
    ? { ...rawErrorInfo, code: 'attachment_upload_not_authorized' }
    : rawErrorInfo;
  const attemptCount = item.attempt_count + 1;

  const errorCode = String(errorInfo.code || '').toLowerCase();
  const errorMessage = String(errorInfo.message || '').toLowerCase();
  const isPermanentFailure =
    isDefiniteMediaRefusal(error) ||
    isTerminalChatAttachmentError(errorCode) ||
    isTerminalChatAttachmentError(errorMessage) ||
    errorCode === '42501' ||
    errorCode === '23514' ||
    errorCode === 'invalid_payload' ||
    errorCode.includes('attachment_size_invalid') ||
    errorCode.includes('attachment_content_mismatch') ||
    errorCode.includes('image_content_not_allowed') ||
    errorCode.includes('image_review_required') ||
    errorCode.includes('attachment_metadata_invalid') ||
    errorCode.includes('unsupported_attachment') ||
    errorMessage.includes('attachment_size_invalid') ||
    errorMessage.includes('attachment_content_mismatch') ||
    errorMessage.includes('image_content_not_allowed') ||
    errorMessage.includes('image_review_required') ||
    errorMessage.includes('violates check constraint') ||
    errorMessage.includes('row-level security') ||
    errorMessage.includes('messaging unavailable') ||
    errorMessage.includes('not allowed');

  const maxAutomaticAttempts = Math.min(
    item.max_attempts,
    options?.maxAutomaticAttempts ?? item.max_attempts,
  );
  if (isPermanentFailure || attemptCount >= maxAutomaticAttempts) {
    await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'failed', errorInfo, undefined, dispatch.assertActive);
    if (
      payload?.kind === 'chat_media_send' ||
      payload?.kind === 'chat_voice_send' ||
      payload?.kind === 'chat_view_once_send'
    ) {
      observeChatAttachmentLifecycle('failed', {
        clientMessageId: payload.clientMessageId ?? item.local_message_id,
        attachmentId: payload.attachmentId,
        attachmentCount: payload.kind === 'chat_media_send' ? payload.albumItems?.length ?? 1 : 1,
        mediaType: payload.kind === 'chat_media_send'
          ? payload.mediaType
          : payload.kind === 'chat_view_once_send'
          ? `view_once_${payload.attachmentType}`
          : 'audio',
        attemptCount,
      }, error);
    }
    if (__DEV__) {
      console.log('[chat][outbox] permanently-failed', {
        kind: parseOutboxPayload(item)?.kind ?? 'unknown',
        attemptCount,
        code: errorInfo.code,
        message: errorInfo.message,
      });
    }
    return;
  }

  const retryDelayMs = getRetryDelayMs(attemptCount);
  if (
    (payload?.kind === 'chat_media_send' || payload?.kind === 'chat_view_once_send') &&
    (isChatMediaProviderUnavailable(errorInfo.code) || isChatMediaProviderUnavailable(errorInfo.message))
  ) {
    captureMessage('chat_media_provider_retry_shown', {
      surface: 'chat',
      attachment_type: payload.kind === 'chat_view_once_send' ? payload.attachmentType : payload.mediaType,
      reason_code_category: 'PROVIDER_UNAVAILABLE',
      view_once: payload.kind === 'chat_view_once_send',
    });
  }
  await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'queued', errorInfo, {
    nextRetryAt: new Date(Date.now() + retryDelayMs).toISOString(),
  }, dispatch.assertActive);
  if (
    payload?.kind === 'chat_media_send' ||
    payload?.kind === 'chat_voice_send' ||
    payload?.kind === 'chat_view_once_send'
  ) {
    observeChatAttachmentLifecycle('retry_scheduled', {
      clientMessageId: payload.clientMessageId ?? item.local_message_id,
      attachmentId: payload.attachmentId,
      attachmentCount: payload.kind === 'chat_media_send' ? payload.albumItems?.length ?? 1 : 1,
      mediaType: payload.kind === 'chat_media_send'
        ? payload.mediaType
        : payload.kind === 'chat_view_once_send'
        ? `view_once_${payload.attachmentType}`
        : 'audio',
      attemptCount,
    });
  }
  if (__DEV__) {
    console.log('[chat][outbox] retry-scheduled', {
      kind: parseOutboxPayload(item)?.kind ?? 'unknown',
      attemptCount,
      retryDelayMs,
      code: errorInfo.code,
      message: errorInfo.message,
    });
  }
};

const sendTextOutboxItem = async (dispatch: ChatOutboxDispatch, item: ChatPendingOutboxRow) => {
  const pending = { sent: false, threadId: item.thread_id };
  const payload = parseTextPayload(item);
  if (!payload) {
    await deferGuardedOutcome(dispatch, item, { reconcileOnly: true });
    return pending;
  }

  const clientMessageId = payload.clientMessageId ?? item.local_message_id;
  const firstClaim = payload.guardedDeliveryState === 'never_claimed' && item.status === 'queued' &&
    item.attempt_count === 0 && item.error_code === null;
  const priorOutcomeRejected = payload.guardedDeliveryState === 'rejected';
  const lookup = () => fetchExistingClientMessage(dispatch, payload.senderId, payload.receiverId, clientMessageId);
  if (!firstClaim) {
    try {
      const canonical = await lookup();
      if (canonical) {
        const sent = await settleOutboxItem(dispatch, item, canonical, payload);
        return { ...pending, sent };
      }
    } catch {
      dispatch.assertActive();
      await deferGuardedOutcome(dispatch, item);
      return pending;
    }
  }
  if (item.attempt_count >= item.max_attempts || item.error_code === GUARDED_RECONCILE_ONLY) {
    await deferGuardedOutcome(dispatch, item, { reconcileOnly: true });
    return pending;
  }
  if (item.status === 'sending') {
    // An interrupted claim gets a reconciliation pass before it can be queued again.
    await deferGuardedOutcome(dispatch, item);
    return pending;
  }
  if (!await ChatRepository.markOutboxItemAttempting(item, dispatch.assertActive)) return pending;

  const claimed = await ChatRepository.getOutboxItem(item.owner_user_id, item.local_message_id);
  dispatch.assertActive();
  if (!claimed || claimed.id !== item.id || claimed.thread_id !== item.thread_id ||
    claimed.owner_user_id !== item.owner_user_id || claimed.local_message_id !== item.local_message_id ||
    claimed.status !== 'sending' || claimed.recovery_quarantined ||
    claimed.attempt_count !== item.attempt_count + 1 ||
    parseTextPayload(claimed)?.guardedDeliveryState !== 'uncertain') return pending;

  // A new rejection is conclusive only if there was no earlier unresolved request.
  const recordRejection = (failure: { code: string; message: string }) => firstClaim || priorOutcomeRejected
    ? ChatRepository.markOutboxItemStatus(
        item.owner_user_id, item.local_message_id, 'failed', failure,
        { expectedItem: claimed, guardedDeliveryState: 'rejected' }, dispatch.assertActive,
      )
    : deferGuardedOutcome(dispatch, claimed, { reconcileOnly: true });

  try {
    const { data: guardData, error } = await dispatch.client.functions.invoke('private-message-guard-send', {
      body: {
        receiverId: payload.receiverId,
        clientMessageId,
        text: payload.text,
        messageType: payload.messageType ?? 'text',
        replyToMessageId: payload.replyToMessageId ?? null,
        storagePath: payload.storagePath ?? null,
        providerMedia: payload.messageType === 'provider_expression'
          ? parseChatProviderMediaReference(payload.providerMedia)
          : null,
      },
    });
    dispatch.assertActive();
    if (error) {
      const failure = await classifyGuardedSendError(error);
      dispatch.assertActive();
      if (failure.terminal) await recordRejection(failure);
      else await deferGuardedOutcome(dispatch, claimed, { failure });
      return pending;
    }

    const result = (guardData ?? {}) as {
      ok?: boolean;
      code?: string;
      message?: RemoteMessageRow | null;
      restricted_until?: string | null;
    };
    if (result.ok === false) {
      if (result.code === 'MESSAGE_REVIEW_REQUIRED') {
        await deferGuardedOutcome(dispatch, claimed, { reconcileOnly: true });
      } else if (result.code && GUARDED_REJECTION_CODES.has(result.code)) {
        const failure = getChatGuardFailurePresentation({
          action: 'send', code: result.code, restrictedUntil: result.restricted_until,
        });
        await recordRejection({ code: result.code, message: failure.outboxMessage });
      } else {
        await deferGuardedOutcome(dispatch, claimed, {
          failure: { code: 'send_failed', message: GUARDED_SEND_FAILURE_MESSAGE },
        });
      }
      return pending;
    }

    const remoteRow = result.message ?? await lookup();
    if (remoteRow) {
      const sent = await settleOutboxItem(dispatch, item, remoteRow, payload);
      return { ...pending, sent };
    }
    await deferGuardedOutcome(dispatch, claimed);
  } catch (error) {
    if (isChatMaintenanceError(error)) throw error;
    dispatch.assertActive();
    await deferGuardedOutcome(dispatch, claimed);
  }
  return pending;
};

const sendMediaOutboxItem = async (dispatch: ChatOutboxDispatch, item: ChatPendingOutboxRow, payload: MediaOutboxPayload) => {
  if (!payload.senderId || !payload.receiverId || !payload.localUri || !payload.fileName || !payload.contentType || !payload.mediaType) {
    await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'failed', {
      code: 'invalid_payload',
      message: 'Invalid chat media outbox payload',
    }, undefined, dispatch.assertActive);
    return { sent: false, threadId: item.thread_id };
  }

  const clientMessageId = payload.clientMessageId ?? item.local_message_id;
  const attemptStartedAt = Date.now();
  const queuedAtMs = Date.parse(item.created_at);
  let uploadedOriginalBytes = 0;
  let uploadedPreviewBytes = 0;
  if (!await ChatRepository.markOutboxItemAttempting(item, dispatch.assertActive)) {
    return { sent: false, threadId: item.thread_id };
  }
  const normalizedAlbumItems = payload.albumItems && payload.albumItems.length > 0
    ? normalizeDurableChatAlbumItems(payload.albumItems)
    : null;
  const compositionRevision = getAlbumCompositionRevision(payload);
  const isSelectiveAlbumRetry = Boolean(payload.retryAttachmentIds?.length);
  let workingAlbumItems: MediaOutboxFile[] | null = normalizedAlbumItems
    ? prepareChatAlbumItemsForAttempt(normalizedAlbumItems, payload.retryAttachmentIds)
    : null;
  const files: MediaOutboxFile[] = workingAlbumItems ?? [{
    localUri: payload.localUri,
    fileName: payload.fileName,
    contentType: payload.contentType,
    attachmentId: payload.attachmentId || await createLegacyChatAttachmentId(
      `${payload.senderId}:${payload.receiverId}:${clientMessageId}:${payload.mediaType}`,
    ),
    byteSize: payload.byteSize,
    width: payload.width,
    height: payload.height,
    durationMs: payload.durationMs,
    previewLocalUri: payload.previewLocalUri,
    previewContentType: payload.previewContentType,
    previewByteSize: payload.previewByteSize,
    previewWidth: payload.previewWidth,
    previewHeight: payload.previewHeight,
    uploadCompleted: payload.uploadCompleted,
    transferState: payload.uploadCompleted ? 'uploaded' : 'queued',
    index: 0,
    mediaType: payload.mediaType === 'video' ? 'video' : 'image',
  }];
  let progressPersistTimer: ReturnType<typeof setTimeout> | null = null;
  let progressPersistChain: Promise<unknown> = Promise.resolve();
  let lastProgressPersistedAt = 0;
  const persistAlbumTransferSnapshot = (force = false) => {
    if (!workingAlbumItems || !dispatch.isCurrent()) return progressPersistChain;
    const persist = () => {
      if (!workingAlbumItems || !dispatch.isCurrent()) return;
      lastProgressPersistedAt = Date.now();
      payload.albumItems = workingAlbumItems.map((file) => ({ ...file }));
      const payloadJson = JSON.stringify(payload);
      const mediaItemsJson = albumFilesToLocalMediaItems(workingAlbumItems);
      progressPersistChain = progressPersistChain
        .catch(() => undefined)
        .then(() => ChatRepository.updateAlbumTransferSnapshot(
          item.owner_user_id,
          item.thread_id,
          item.local_message_id,
          payloadJson,
          mediaItemsJson,
          compositionRevision,
          dispatch.assertActive,
        ))
        .catch((error) => {
          if (dispatch.isCurrent()) throw error;
        });
    };
    if (force) {
      if (progressPersistTimer) clearTimeout(progressPersistTimer);
      progressPersistTimer = null;
      persist();
      return progressPersistChain;
    }
    const remaining = ALBUM_PROGRESS_PERSIST_INTERVAL_MS - (Date.now() - lastProgressPersistedAt);
    if (remaining <= 0) {
      persist();
    } else if (!progressPersistTimer) {
      progressPersistTimer = setTimeout(() => {
        progressPersistTimer = null;
        persist();
      }, remaining);
    }
    return progressPersistChain;
  };
  const updateAlbumItemTransfer = (
    attachmentId: string,
    patch: Partial<MediaOutboxFile>,
    force = false,
  ) => {
    if (!workingAlbumItems) return;
    workingAlbumItems = updateChatAlbumItemTransfer(workingAlbumItems, attachmentId, patch);
    void persistAlbumTransferSnapshot(force);
  };
  if (workingAlbumItems) {
    payload.albumItems = workingAlbumItems;
    const snapshotUpdated = await ChatRepository.updateAlbumTransferSnapshot(
      item.owner_user_id,
      item.thread_id,
      item.local_message_id,
      JSON.stringify(payload),
      albumFilesToLocalMediaItems(workingAlbumItems),
      compositionRevision,
      dispatch.assertActive,
    );
    if (!snapshotUpdated) return { sent: false, threadId: item.thread_id };
  }
  const canonicalBeforeUpload = await fetchExistingClientMessage(
    dispatch, payload.senderId, payload.receiverId,
    clientMessageId,
  ).catch(() => null);
  if (canonicalBeforeUpload) {
    if (!await settleOutboxItem(dispatch, item, canonicalBeforeUpload, payload)) {
      return { sent: false, threadId: item.thread_id, deferStorageRetry: true };
    }
    await Promise.all(files.flatMap((file) => [
      removeStagedOfflineChatUpload(file.localUri),
      removeChatAttachmentPreview(file.previewLocalUri),
    ]));
    return { sent: true, threadId: item.thread_id };
  }
  let remoteRow: RemoteMessageRow | null = null;
  try {
    const finalizedAttachments = await mapChatAlbumItemsBounded(files, async (file, index) => {
      const itemMediaType = workingAlbumItems
        ? resolveChatAlbumItemMediaType(file)
        : file.mediaType ?? (file.contentType.startsWith('video/') ? 'video' : payload.mediaType);
      const isVisualMedia = itemMediaType === 'image' || itemMediaType === 'video';
      const cancellationKey = albumItemCancellationKey(
        item.owner_user_id,
        item.local_message_id,
        file.attachmentId,
      );
      const previewDimensions = normalizeChatPreviewDimensions({
        width: file.previewWidth,
        height: file.previewHeight,
      });
      if (files.length > 1 && itemMediaType !== 'image' && itemMediaType !== 'video') {
        throw new Error('chat_album_media_type_invalid');
      }
      if (
        payload.retryAttachmentIds?.length &&
        file.transferState !== 'uploaded' &&
        !payload.retryAttachmentIds.includes(file.attachmentId)
      ) {
        throw new Error(file.lastError || 'chat_album_item_retry_deferred');
      }
      if (activeAlbumItemCancellations.has(cancellationKey) || file.transferState === 'cancelling') {
        throw new Error('chat_album_item_cancelled');
      }
      if (
        (file.transferState === 'uploaded' || file.uploadCompleted === true) &&
        payload.senderId && payload.receiverId
      ) {
        return {
          receiverId: payload.receiverId,
          clientMessageId,
          attachmentId: file.attachmentId,
          attachmentType: itemMediaType,
          bucketId: uploadBucketForMedia(itemMediaType),
          storagePath: buildDeterministicChatAttachmentPath({
            senderId: payload.senderId,
            receiverId: payload.receiverId,
            clientMessageId,
            attachmentId: file.attachmentId,
            fileName: file.fileName,
            mimeType: file.contentType,
          }),
          originalName: file.fileName,
          mimeType: file.contentType,
          byteSize: file.byteSize ?? null,
          width: file.width ?? null,
          height: file.height ?? null,
          durationMs: normalizeAttachmentDurationMs(file.durationMs),
          caption: '',
          replyToMessageId: payload.replyToMessageId ?? null,
          attachmentIndex: index,
          expectedCount: files.length,
          previewStoragePath: isVisualMedia
            ? buildDeterministicChatPreviewPath({
                senderId: payload.senderId,
                receiverId: payload.receiverId,
                clientMessageId,
                attachmentId: file.attachmentId,
              })
            : null,
          previewMimeType: isVisualMedia ? 'image/jpeg' : null,
          previewByteSize: isVisualMedia ? file.previewByteSize ?? null : null,
          previewWidth: isVisualMedia ? previewDimensions.width : null,
          previewHeight: isVisualMedia ? previewDimensions.height : null,
        };
      }
      const sourceInfo = await FileSystem.getInfoAsync(file.localUri);
      if (!sourceInfo.exists) {
        throw new Error('chat_upload_source_unavailable');
      }
      observeChatAttachmentLifecycle('upload_started', {
        clientMessageId,
        attachmentId: file.attachmentId,
        attachmentIndex: index,
        attachmentCount: files.length,
        mediaType: itemMediaType,
        attemptCount: item.attempt_count + 1,
      });
      if (__DEV__) {
        console.log('[chat][outbox] media-upload-started', {
          clientMessageId,
          attachmentId: file.attachmentId,
          mediaType: itemMediaType,
          attachmentIndex: index,
          attachmentCount: files.length,
          attemptCount: item.attempt_count + 1,
        });
      }
      const originalUploadStartedAt = Date.now();
      const storagePath = await uploadQueuedPrivateChatMedia(dispatch, payload, file, (fraction) => {
        updateAlbumItemTransfer(file.attachmentId, {
          transferState: 'uploading',
          uploadProgress: clampChatAlbumUploadProgress(fraction),
        });
      });
      await assertOutboxNotCancelled(item.owner_user_id, item.local_message_id);
      await assertAlbumCompositionCurrent(
        item.owner_user_id,
        item.local_message_id,
        compositionRevision,
      );
      if (activeAlbumItemCancellations.has(cancellationKey)) {
        throw new Error('chat_album_item_cancelled');
      }
      observeChatAttachmentLifecycle('upload_completed', {
        clientMessageId,
        attachmentId: file.attachmentId,
        attachmentIndex: index,
        attachmentCount: files.length,
        mediaType: itemMediaType,
      });
      if (__DEV__) console.log('[chat][outbox] media-upload-completed', {
        clientMessageId,
        attachmentId: file.attachmentId,
        mediaType: itemMediaType,
        attachmentIndex: index,
        attachmentCount: files.length,
        durationMs: Date.now() - originalUploadStartedAt,
        byteSize: file.byteSize ?? null,
      });
      let preview = file.previewLocalUri
        ? {
            localUri: file.previewLocalUri,
            mimeType: 'image/jpeg' as const,
            byteSize: file.previewByteSize ?? null,
            width: file.previewWidth ?? null,
            height: file.previewHeight ?? null,
          }
        : null;
      if ((itemMediaType === 'image' || itemMediaType === 'video') && !preview) {
        preview = await createChatAttachmentPreview({
          ownerUserId: item.owner_user_id,
          attachmentId: file.attachmentId,
          kind: itemMediaType,
          localUri: file.localUri,
          width: file.width,
          height: file.height,
        });
        if (preview) {
          file.previewLocalUri = preview.localUri;
          file.previewContentType = preview.mimeType;
          file.previewByteSize = preview.byteSize;
          file.previewWidth = preview.width;
          file.previewHeight = preview.height;
        }
      }
      const previewUploadStartedAt = Date.now();
      const previewStoragePath = preview
        ? await uploadQueuedPrivateChatPreview(dispatch, payload, file)
        : null;
      await assertOutboxNotCancelled(item.owner_user_id, item.local_message_id);
      await assertAlbumCompositionCurrent(
        item.owner_user_id,
        item.local_message_id,
        compositionRevision,
      );
      if (activeAlbumItemCancellations.has(cancellationKey)) {
        throw new Error('chat_album_item_cancelled');
      }
      if (previewStoragePath) {
        observeChatAttachmentLifecycle('preview_completed', {
          clientMessageId,
          attachmentId: file.attachmentId,
          attachmentIndex: index,
          attachmentCount: files.length,
          mediaType: itemMediaType,
        });
      }
      const fileInfo = await FileSystem.getInfoAsync(file.localUri);
      const byteSize = resolveAuthoritativeAttachmentByteSize({
        localFileInfo: fileInfo,
        declaredByteSize: file.byteSize,
      });
      uploadedOriginalBytes += byteSize ?? 0;
      uploadedPreviewBytes += preview?.byteSize ?? 0;
      const finalizedPreviewDimensions = preview
        ? normalizeChatPreviewDimensions({ width: preview.width, height: preview.height })
        : null;
      const finalizedAttachment: Parameters<typeof finalizeChatAttachmentBatch>[0]['attachments'][number] = {
        receiverId: payload.receiverId,
        clientMessageId,
        attachmentId: file.attachmentId,
        attachmentType: itemMediaType,
        bucketId: uploadBucketForMedia(itemMediaType),
        storagePath,
        originalName: payload.documentName || file.fileName,
        mimeType: file.contentType,
        byteSize,
        width: file.width,
        height: file.height,
        durationMs: normalizeAttachmentDurationMs(file.durationMs),
        caption: itemMediaType === 'document'
          ? `${DOCUMENT_TEXT_PREFIX} ${[
              payload.documentName || file.fileName,
              payload.documentSizeLabel,
              payload.documentTypeLabel,
            ].filter(Boolean).join(' | ')}`
          : '',
        replyToMessageId: payload.replyToMessageId ?? null,
        attachmentIndex: index,
        expectedCount: files.length,
        previewStoragePath,
        previewMimeType: preview?.mimeType ?? null,
        previewByteSize: preview?.byteSize ?? null,
        previewWidth: finalizedPreviewDimensions?.width ?? null,
        previewHeight: finalizedPreviewDimensions?.height ?? null,
      };
      if (itemMediaType === 'document') {
        await persistOfflineAttachmentCopy({
          ownerUserId: item.owner_user_id,
          assertActive: dispatch.assertActive,
          sourceKey: `document:${storagePath}`,
          localUri: file.localUri,
          category: 'document',
          fileName: payload.documentName || file.fileName,
        }).catch(() => null);
      }
      if (__DEV__) {
        console.log('[chat][outbox] media-prepared', {
          clientMessageId,
          attachmentId: file.attachmentId,
          mediaType: itemMediaType,
          attachmentIndex: index,
          attachmentCount: files.length,
          byteSize,
          previewByteSize: preview?.byteSize ?? null,
          previewUploadDurationMs: preview
            ? Date.now() - previewUploadStartedAt
            : 0,
        });
      }
      updateAlbumItemTransfer(file.attachmentId, {
        transferState: 'uploaded',
        uploadProgress: 1,
        lastError: null,
        previewLocalUri: file.previewLocalUri ?? null,
        previewContentType: file.previewContentType ?? null,
        previewByteSize: file.previewByteSize ?? null,
        previewWidth: file.previewWidth ?? null,
        previewHeight: file.previewHeight ?? null,
        uploadCompleted: true,
      });
      if (!workingAlbumItems) {
        file.transferState = 'uploaded';
        file.uploadProgress = 1;
        file.uploadCompleted = true;
        payload.uploadCompleted = true;
        payload.previewLocalUri = file.previewLocalUri ?? null;
        payload.previewContentType = file.previewContentType ?? null;
        payload.previewByteSize = file.previewByteSize ?? null;
        payload.previewWidth = file.previewWidth ?? null;
        payload.previewHeight = file.previewHeight ?? null;
        const persisted = await ChatRepository.updateOutboxPayload(
          item.owner_user_id,
          item.local_message_id,
          JSON.stringify(payload),
          dispatch.assertActive,
        );
        if (!persisted) throw new Error('chat_upload_cancelled');
      }
      return finalizedAttachment;
    });
    if (workingAlbumItems) {
      payload.retryAttachmentIds = undefined;
      workingAlbumItems = workingAlbumItems.map((file) => ({
        ...file,
        transferState: 'uploaded',
        uploadProgress: 1,
        lastError: null,
        uploadCompleted: true,
      }));
      await persistAlbumTransferSnapshot(true);
    }
    const moderationPreflightStartedAt = Date.now();
    const imageModerationAttachments = finalizedAttachments
      .filter((attachment) => attachment.attachmentType === 'image')
      .map((attachment) => {
      if (!attachment.previewStoragePath || attachment.previewMimeType !== 'image/jpeg') {
        throw new ChatAttachmentFunctionError({
          code: 'attachment_preview_required',
          attachmentId: attachment.attachmentId,
          attachmentIndex: attachment.attachmentIndex,
          stage: 'preview_validation',
          retryable: false,
        });
      }
      return {
        receiverId: payload.receiverId!,
        clientMessageId,
        attachmentId: attachment.attachmentId,
        bucketId: attachment.bucketId === CHAT_ATTACHMENT_STAGING_BUCKET
          ? CHAT_ATTACHMENT_STAGING_BUCKET
          : CHAT_MEDIA_BUCKET,
        storagePath: attachment.storagePath,
        mimeType: attachment.mimeType,
        previewStoragePath: attachment.previewStoragePath,
        previewMimeType: 'image/jpeg' as const,
      };
    });
    if (!await writeMediaPublicationPhase(dispatch, item, payload, true)) {
      return mediaRecoveryFlushResult('unavailable', item.thread_id);
    }
    await preflightChatImageAttachmentBatch({
      receiverId: payload.receiverId!,
      clientMessageId,
      attachments: imageModerationAttachments,
    }, dispatch.client);
    if (__DEV__) console.log('[chat][outbox] media-moderation-preflight-completed', {
      clientMessageId,
      attachmentCount: files.length,
      durationMs: Date.now() - moderationPreflightStartedAt,
    });
    observeChatAttachmentLifecycle('finalize_started', {
      clientMessageId,
      attachmentCount: files.length,
      mediaType: files.length > 1 ? 'album' : payload.mediaType,
    });
    await assertOutboxNotCancelled(item.owner_user_id, item.local_message_id);
    if (workingAlbumItems) {
      await assertAlbumCompositionCurrent(
        item.owner_user_id,
        item.local_message_id,
        compositionRevision,
      );
    }
    const serverFinalizationStartedAt = Date.now();
    remoteRow = await finalizeChatAttachmentBatch({
      receiverId: payload.receiverId,
      clientMessageId,
      attachmentType: files.length > 1 ? finalizedAttachments[0].attachmentType : payload.mediaType,
      mediaGroupId: payload.mediaGroupId ?? (files.length > 1 ? clientMessageId.replace(/^temp-(?:image|video|album)-/, '') : null),
      ...(payload.mediaKind ? { mediaKind: payload.mediaKind } : {}),
      caption: payload.mediaType === 'document'
        ? `${DOCUMENT_TEXT_PREFIX} ${[
            payload.documentName || payload.fileName,
            payload.documentSizeLabel,
            payload.documentTypeLabel,
          ].filter(Boolean).join(' | ')}`
        : payload.albumCaption ?? '',
      replyToMessageId: payload.replyToMessageId ?? null,
      attachments: finalizedAttachments,
    }, dispatch.client) as RemoteMessageRow;
    if (__DEV__) console.log('[chat][outbox] media-send-ready', {
      attachmentCount: files.length,
      mediaType: files.length > 1 ? 'album' : payload.mediaType,
      originalBytes: uploadedOriginalBytes,
      previewBytes: uploadedPreviewBytes,
      serverFinalizationDurationMs: Date.now() - serverFinalizationStartedAt,
      attemptDurationMs: Date.now() - attemptStartedAt,
      queueAgeMs: Number.isFinite(queuedAtMs) ? Date.now() - queuedAtMs : null,
    });
    observeChatAttachmentLifecycle('ready', {
      clientMessageId,
      attachmentCount: files.length,
      mediaType: payload.mediaType,
    });
  } catch (error) {
    if (progressPersistTimer) clearTimeout(progressPersistTimer);
    progressPersistTimer = null;
    dispatch.assertActive();
    if (isChatMaintenanceError(error)) throw error;
    if (error instanceof ChatAlbumWorkError && error.failures.length > 0 &&
      error.failures.every((failure) => isChatMaintenanceError(failure.error))) {
      throw error.failures[0].error;
    }
    // A transport timeout does not prove that finalisation failed. Reconcile
    // the stable client identity before showing failure or scheduling retries.
    const canonicalAfterFailure = await fetchExistingClientMessage(
      dispatch, payload.senderId, payload.receiverId,
      clientMessageId,
    ).catch(() => null);
    if (canonicalAfterFailure) {
      if (!await settleOutboxItem(dispatch, item, canonicalAfterFailure, payload)) {
        return { sent: false, threadId: item.thread_id, deferStorageRetry: true };
      }
      await Promise.all(files.flatMap((file) => [
        removeStagedOfflineChatUpload(file.localUri),
        removeChatAttachmentPreview(file.previewLocalUri),
      ]));
      if (__DEV__) console.log('[chat][outbox] media-send-reconciled', {
        clientMessageId,
        attachmentCount: files.length,
        reason: error instanceof Error ? error.message : String(error),
      });
      return { sent: true, threadId: item.thread_id };
    }
    if (
      error instanceof ChatAttachmentFunctionError &&
      ['MESSAGING_TEMPORARILY_RESTRICTED', 'MEDIA_TEMPORARILY_RESTRICTED']
        .includes(error.code.trim().toUpperCase())
    ) {
      const failure = getChatGuardFailurePresentation({
        action: 'send',
        code: error.code,
        restrictedUntil: error.restrictedUntil,
      });
      await ChatRepository.markOutboxItemStatus(
        item.owner_user_id,
        item.local_message_id,
        'failed',
        { code: error.code.trim().toUpperCase(), message: failure.outboxMessage },
        undefined,
        dispatch.assertActive,
      );
      observeChatAttachmentLifecycle('failed', {
        clientMessageId,
        attachmentCount: files.length,
        mediaType: files.length > 1 ? 'album' : payload.mediaType,
        moderationStage: 'publication_admission',
        attemptCount: item.attempt_count + 1,
      }, error);
      return { sent: false, threadId: item.thread_id };
    }
    if (getModerationRejectionError(error)) {
      const settled = await discardModerationRejectedOutboxItem(dispatch, item, payload);
      return mediaRecoveryFlushResult(settled === 'deferred' ? 'storage_unavailable' : 'rejected', item.thread_id);
    }
    const recovery = await recoverAmbiguousMediaRequest(dispatch, item, payload, error);
    if (recovery) return recovery;
    const serverItemFailure = error instanceof ChatAttachmentFunctionError && error.attachmentId
      ? error
      : null;
    if (workingAlbumItems && files.length > 1 && serverItemFailure) {
      const targetExists = workingAlbumItems.some(
        (file) => file.attachmentId === serverItemFailure.attachmentId,
      );
      if (targetExists) {
        const presentationCode = serverItemFailure.code || 'attachment_not_allowed';
        const terminal = serverItemFailure.retryable === false ||
          isTerminalChatAttachmentError(presentationCode);
        workingAlbumItems = workingAlbumItems.map((file) =>
          file.attachmentId === serverItemFailure.attachmentId
            ? {
                ...file,
                transferState: terminal ? 'terminal_failed' : 'retryable_failed',
                uploadProgress: 1,
                lastError: presentationCode,
                uploadCompleted: true,
              }
            : {
                ...file,
                transferState: 'uploaded',
                uploadProgress: 1,
                lastError: null,
                uploadCompleted: true,
              });
        payload.albumItems = workingAlbumItems;
        payload.retryAttachmentIds = undefined;
        await persistAlbumTransferSnapshot(true).catch(() => false);
        await ChatRepository.markOutboxItemStatus(
          item.owner_user_id,
          item.local_message_id,
          'failed',
          {
            code: terminal ? 'album_items_incomplete' : presentationCode,
            message: terminal
              ? 'One album item was not approved. Remove or replace it to continue.'
              : 'One album item could not be checked. Retry that item to continue.',
          },
          undefined, dispatch.assertActive,
        );
        observeChatAttachmentLifecycle('failed', {
          clientMessageId,
          attachmentId: serverItemFailure.attachmentId,
          attachmentIndex: serverItemFailure.attachmentIndex,
          attachmentCount: files.length,
          mediaType: payload.mediaType,
          moderationStage: serverItemFailure.stage,
          attemptCount: item.attempt_count + 1,
        }, error);
        return { sent: false, threadId: item.thread_id };
      }
    }
    const itemFailures = error instanceof ChatAlbumWorkError ? error.failures : [];
    const effectiveError = unwrapSingleChatAlbumWorkError(error);
    const terminalItemFailure = itemFailures.find((failure) => {
      const info = getErrorInfo(failure.error, 'send_failed', 'Unable to send queued media');
      return isTerminalChatAttachmentError(info.code) || isTerminalChatAttachmentError(info.message);
    });
    if (workingAlbumItems && error instanceof ChatAlbumWorkError) {
      const failedByIndex = new Map(error.failures.map((failure) => [
        failure.index,
        failure.error instanceof Error ? failure.error.message : String(failure.error),
      ]));
      payload.retryAttachmentIds = undefined;
      workingAlbumItems = workingAlbumItems.map((file, index) => {
        const failureEntry = error.failures.find((entry) => entry.index === index);
        const failure = failedByIndex.get(index);
        if (!failure) {
          return {
            ...file,
            transferState: 'uploaded',
            uploadProgress: 1,
            lastError: null,
            uploadCompleted: true,
          };
        }
        if (failure.includes('chat_album_item_retry_deferred')) return file;
        if (
          failure.includes('chat_album_item_cancelled') ||
          activeAlbumItemCancellations.has(albumItemCancellationKey(
            item.owner_user_id,
            item.local_message_id,
            file.attachmentId,
          ))
        ) {
          return { ...file, transferState: 'cancelling', lastError: null };
        }
        const failureInfo = getErrorInfo(
          failureEntry?.error,
          'send_failed',
          failure,
        );
        const uploadCompleted = file.uploadCompleted === true ||
          failureEntry?.error instanceof ChatAttachmentFunctionError;
        return {
          ...file,
          transferState:
            isTerminalChatAttachmentError(failureInfo.code) ||
            isTerminalChatAttachmentError(failureInfo.message)
              ? 'terminal_failed'
              : 'retryable_failed',
          uploadProgress: uploadCompleted ? 1 : null,
          lastError: failure,
          uploadCompleted,
        };
      });
      await persistAlbumTransferSnapshot(true).catch(() => false);
    }
    observeChatAttachmentLifecycle('failed', {
      clientMessageId,
      attachmentCount: files.length,
      mediaType: payload.mediaType,
      attemptCount: item.attempt_count + 1,
    }, effectiveError);
    const errorMessage = effectiveError instanceof Error ? effectiveError.message : String(effectiveError);
    const hasActiveItemCancellation = files.some((file) =>
      activeAlbumItemCancellations.has(albumItemCancellationKey(
        item.owner_user_id,
        item.local_message_id,
        file.attachmentId,
      )),
    );
    if (hasActiveItemCancellation) {
      return { sent: false, threadId: item.thread_id };
    }
    const currentOutbox = await ChatRepository.getOutboxItem(
      item.owner_user_id,
      item.local_message_id,
    ).catch(() => null);
    if (currentOutbox?.status === 'cancelled') {
      observeChatAttachmentLifecycle('cancelled', {
        clientMessageId,
        attachmentCount: files.length,
        mediaType: payload.mediaType,
      });
      return { sent: false, threadId: item.thread_id };
    }
    const currentPayload = currentOutbox ? parseOutboxPayload(currentOutbox) : null;
    if (
      workingAlbumItems && currentPayload?.kind === 'chat_media_send' &&
      getAlbumCompositionRevision(currentPayload) !== compositionRevision
    ) {
      return { sent: false, threadId: item.thread_id };
    }
    if (errorMessage.includes('chat_album_composition_changed') || errorMessage.includes('chat_album_item_cancelled')) {
      return { sent: false, threadId: item.thread_id };
    }
    if (errorMessage.includes('chat_upload_cancelled') || errorMessage.includes('attachment_batch_cancelled')) {
      const cancellationCode = errorMessage.includes('attachment_batch_cancelled')
        ? 'attachment_batch_cancelled'
        : 'chat_upload_cancelled';
      if (!await settleCancelledAttachmentAttempt(dispatch, item, cancellationCode)) {
        return { sent: false, threadId: item.thread_id, deferStorageRetry: true };
      }
      observeChatAttachmentLifecycle('cancelled', {
        clientMessageId,
        attachmentCount: files.length,
        mediaType: payload.mediaType,
      });
      await Promise.all(files.flatMap((file) => [
        removeStagedOfflineChatUpload(file.localUri),
        removeChatAttachmentPreview(file.previewLocalUri),
      ]));
      return { sent: false, threadId: item.thread_id };
    }
    if (errorMessage.includes('chat_upload_source_unavailable')) {
      await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'failed', {
        code: 'attachment_source_missing',
        message: 'The original file is no longer available. Choose it again to resend.',
      }, undefined, dispatch.assertActive);
      const remoteAttachments = files.map((file) => ({
        attachmentId: file.attachmentId,
        bucketId: workingAlbumItems
          ? resolveChatAlbumUploadBucket(file)
          : uploadBucketForMedia(file.mediaType ?? payload.mediaType),
        storagePath: buildDeterministicChatAttachmentPath({
          senderId: payload.senderId!,
          receiverId: payload.receiverId!,
          clientMessageId,
          attachmentId: file.attachmentId,
          fileName: file.fileName,
          mimeType: file.contentType,
        }),
        previewStoragePath:
          payload.mediaType === 'image' || payload.mediaType === 'video'
            ? buildDeterministicChatPreviewPath({
                senderId: payload.senderId!,
                receiverId: payload.receiverId!,
                clientMessageId,
                attachmentId: file.attachmentId,
              })
            : null,
      }));
      await cancelChatAttachmentBatch({
        receiverId: payload.receiverId!,
        clientMessageId,
        attachments: remoteAttachments,
      }, dispatch.client).catch(() => undefined);
      await Promise.all(files.map((file) => removeChatAttachmentPreview(file.previewLocalUri)));
      return { sent: false, threadId: item.thread_id };
    }
    if (workingAlbumItems && terminalItemFailure) {
      const terminalInfo = getErrorInfo(
        terminalItemFailure.error,
        'attachment_not_allowed',
        'One or more attachments could not be sent.',
      );
      await ChatRepository.markOutboxItemStatus(
        item.owner_user_id,
        item.local_message_id,
        'failed',
        terminalInfo,
        undefined, dispatch.assertActive,
      );
      return { sent: false, threadId: item.thread_id };
    }
    if (files.length > 1 && isSelectiveAlbumRetry) {
      await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'failed', {
        code: 'album_items_incomplete',
        message: 'Some album items still need attention.',
      }, undefined, dispatch.assertActive);
      return { sent: false, threadId: item.thread_id };
    }
    if (files.length > 1) {
      // A partially uploaded album is not delivered. Retrying is safe because
      // every object path and attachment index is deterministic/idempotent.
      await scheduleOutboxRetry(
        dispatch, item,
        effectiveError,
        'album_send_incomplete',
        'Unable to finish the photo album',
        { maxAutomaticAttempts: MEDIA_OUTBOX_MAX_AUTOMATIC_ATTEMPTS },
      );
      return { sent: false, threadId: item.thread_id };
    }
    const existing = await fetchExistingClientMessage(dispatch, payload.senderId, payload.receiverId, clientMessageId).catch(() => null);
    if (!existing) {
      await scheduleOutboxRetry(
        dispatch, item,
        effectiveError,
        'send_failed',
        'Unable to finalize queued media',
        { maxAutomaticAttempts: MEDIA_OUTBOX_MAX_AUTOMATIC_ATTEMPTS },
      );
      return { sent: false, threadId: item.thread_id };
    }
    remoteRow = existing;
  }

  if (!await settleOutboxItem(dispatch, item, remoteRow, payload)) {
    return { sent: false, threadId: item.thread_id, deferStorageRetry: true };
  }
  await Promise.all(files.flatMap((file) => [
    removeStagedOfflineChatUpload(file.localUri),
    removeChatAttachmentPreview(file.previewLocalUri),
  ]));
  return { sent: true, threadId: item.thread_id };
};

const sendVoiceOutboxItem = async (dispatch: ChatOutboxDispatch, item: ChatPendingOutboxRow, payload: VoiceOutboxPayload) => {
  if (!payload.senderId || !payload.receiverId || !payload.localUri || !payload.fileName || !payload.contentType) {
    await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'failed', {
      code: 'invalid_payload',
      message: 'Invalid chat voice outbox payload',
    }, undefined, dispatch.assertActive);
    return { sent: false, threadId: item.thread_id };
  }

  const clientMessageId = payload.clientMessageId ?? item.local_message_id;
  if (!await ChatRepository.markOutboxItemAttempting(item, dispatch.assertActive)) {
    return { sent: false, threadId: item.thread_id };
  }
  const canonicalBeforeUpload = await fetchExistingClientMessage(
    dispatch, payload.senderId, payload.receiverId,
    clientMessageId,
  ).catch(() => null);
  if (canonicalBeforeUpload) {
    if (!await settleOutboxItem(dispatch, item, canonicalBeforeUpload, payload)) {
      return { sent: false, threadId: item.thread_id, deferStorageRetry: true };
    }
    await removeStagedOfflineChatUpload(payload.localUri);
    return { sent: true, threadId: item.thread_id };
  }
  let remoteRow: RemoteMessageRow | null = null;
  try {
    const sourceInfo = await FileSystem.getInfoAsync(payload.localUri);
    if (!sourceInfo.exists) throw new Error('chat_upload_source_unavailable');
    observeChatAttachmentLifecycle('upload_started', {
      clientMessageId,
      attachmentId: payload.attachmentId,
      attachmentCount: 1,
      mediaType: 'audio',
      attemptCount: item.attempt_count + 1,
    });
    const audioPath = await uploadQueuedVoice(dispatch, payload);
    observeChatAttachmentLifecycle('upload_completed', {
      clientMessageId,
      attachmentId: payload.attachmentId,
      attachmentCount: 1,
      mediaType: 'audio',
    });
    await assertOutboxNotCancelled(item.owner_user_id, item.local_message_id);
    const byteSize = 'size' in sourceInfo && typeof sourceInfo.size === 'number' ? sourceInfo.size : null;
    observeChatAttachmentLifecycle('finalize_started', {
      clientMessageId,
      attachmentId: payload.attachmentId,
      attachmentCount: 1,
      mediaType: 'audio',
    });
    remoteRow = await finalizeChatAttachmentBatch({
      receiverId: payload.receiverId,
      clientMessageId,
      attachmentType: 'audio',
      attachments: [{
        receiverId: payload.receiverId,
        clientMessageId,
        attachmentId: payload.attachmentId!,
        attachmentType: 'audio',
        bucketId: VOICE_MESSAGES_BUCKET,
        storagePath: audioPath,
        originalName: payload.fileName,
        mimeType: payload.contentType,
        byteSize,
        durationMs: Math.max(0, Math.round((payload.durationSeconds ?? 0) * 1000)),
        waveform: payload.waveform ?? [],
        attachmentIndex: 0,
        expectedCount: 1,
      }],
      replyToMessageId: payload.replyToMessageId ?? null,
    }, dispatch.client) as RemoteMessageRow;
    dispatch.assertActive();
    observeChatAttachmentLifecycle('ready', {
      clientMessageId,
      attachmentId: payload.attachmentId,
      attachmentCount: 1,
      mediaType: 'audio',
    });
    await persistOfflineAttachmentCopy({
      ownerUserId: item.owner_user_id,
      assertActive: dispatch.assertActive,
      sourceKey: `voice:${audioPath}`,
      localUri: payload.localUri,
      category: 'audio',
      fileName: payload.fileName,
    }).catch(() => null);
  } catch (error) {
    dispatch.assertActive();
    if (isChatMaintenanceError(error)) throw error;
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (errorMessage.includes('chat_upload_cancelled') || errorMessage.includes('attachment_batch_cancelled')) {
      const cancellationCode = errorMessage.includes('attachment_batch_cancelled')
        ? 'attachment_batch_cancelled'
        : 'chat_upload_cancelled';
      if (!await settleCancelledAttachmentAttempt(dispatch, item, cancellationCode)) {
        return { sent: false, threadId: item.thread_id, deferStorageRetry: true };
      }
      observeChatAttachmentLifecycle('cancelled', {
        clientMessageId,
        attachmentId: payload.attachmentId,
        attachmentCount: 1,
        mediaType: 'audio',
      });
      await removeStagedOfflineChatUpload(payload.localUri);
      return { sent: false, threadId: item.thread_id };
    }
    if (errorMessage.includes('chat_upload_source_unavailable')) {
      await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'failed', {
        code: 'attachment_source_missing',
        message: 'The original recording is no longer available. Record it again to resend.',
      }, undefined, dispatch.assertActive);
      return { sent: false, threadId: item.thread_id };
    }
    observeChatAttachmentLifecycle('failed', {
      clientMessageId,
      attachmentId: payload.attachmentId,
      attachmentCount: 1,
      mediaType: 'audio',
      attemptCount: item.attempt_count + 1,
    }, error);
    const existing = await fetchExistingClientMessage(dispatch, payload.senderId, payload.receiverId, clientMessageId).catch(() => null);
    if (!existing) {
      await scheduleOutboxRetry(dispatch, item, error, 'send_failed', 'Unable to finalize queued voice message');
      return { sent: false, threadId: item.thread_id };
    }
    remoteRow = existing;
  }
  if (!await settleOutboxItem(dispatch, item, remoteRow, payload)) {
    return { sent: false, threadId: item.thread_id, deferStorageRetry: true };
  }
  await removeStagedOfflineChatUpload(payload.localUri);
  return { sent: true, threadId: item.thread_id };
};

const sendOutboxItem = async (dispatch: ChatOutboxDispatch, item: ChatPendingOutboxRow) => {
  dispatch.assertActive();
  if (item.recovery_quarantined) return { sent: false, threadId: item.thread_id };
  const payload = parseOutboxPayload(item);
  if (item.owner_user_id !== dispatch.ownerUserId) throw new Error('chat_outbox_owner_mismatch');
  if (payload?.senderId !== item.owner_user_id) {
    await ChatRepository.markOutboxItemStatus(item.owner_user_id, item.local_message_id, 'failed', {
      code: 'invalid_payload',
      message: 'The owner of this queued message could not be verified.',
    }, undefined, dispatch.assertActive);
    return { sent: false, threadId: item.thread_id };
  }
  if (
    (payload.kind === 'chat_media_send' || payload.kind === 'chat_view_once_send') &&
    unsettledMediaRejections.has(mediaRejectionOperationKey(item, payload))
  ) {
    const settled = await discardModerationRejectedOutboxItem(dispatch, item, payload, { compareSnapshot: true });
    return mediaRecoveryFlushResult(settled === 'deferred' ? 'storage_unavailable' : 'rejected', item.thread_id);
  }
  if ((payload.kind === 'chat_media_send' || payload.kind === 'chat_view_once_send') && needsMediaPublicationOutcome(item, payload)) {
    const outcome = await recoverMediaPublicationOutcome(dispatch, item, payload);
    if (outcome !== 'ready_to_finalize') return mediaRecoveryFlushResult(outcome, item.thread_id);

    // The exact server-side outcome proves the existing upload passed its
    // preflight. Continue the same durable operation in this serialized pass
    // instead of depending on a short foreground timer that iOS may suspend.
    const resumed = await ChatRepository.getOutboxItem(item.owner_user_id, item.local_message_id);
    dispatch.assertActive();
    const resumedPayload = resumed ? parseOutboxPayload(resumed) : null;
    if (!resumed || resumed.id !== item.id || resumed.thread_id !== item.thread_id ||
      resumed.owner_user_id !== item.owner_user_id || resumed.status !== 'queued' ||
      (resumedPayload?.kind !== 'chat_media_send' && resumedPayload?.kind !== 'chat_view_once_send') ||
      resumedPayload.publicationOutcomeRequired === true) {
      return mediaRecoveryFlushResult('storage_unavailable', item.thread_id);
    }
    if (resumedPayload.kind === 'chat_media_send') {
      return sendMediaOutboxItem(dispatch, resumed, resumedPayload);
    }
    if (resumedPayload.kind === 'chat_view_once_send') {
      return sendViewOnceOutboxItem(dispatch, resumed, resumedPayload);
    }
    return mediaRecoveryFlushResult('unavailable', item.thread_id);
  }
  if (payload?.kind === 'chat_media_send') return sendMediaOutboxItem(dispatch, item, payload);
  if (payload?.kind === 'chat_voice_send') return sendVoiceOutboxItem(dispatch, item, payload);
  if (payload?.kind === 'chat_view_once_send') return sendViewOnceOutboxItem(dispatch, item, payload);
  return sendTextOutboxItem(dispatch, item);
};

const purgeLegacyModerationRejectedItems = async (dispatch: ChatOutboxDispatch, ownerUserId: string) => {
  const failedItems = await ChatRepository.getFailedOutboxItems(ownerUserId);
  for (const item of failedItems) {
    dispatch.assertActive();
    if (
      !isChatMediaModerationRejection(item.error_code) &&
      !isChatMediaModerationRejection(item.error_message)
    ) continue;
    const payload = parseOutboxPayload(item);
    if (payload?.kind !== 'chat_media_send' && payload?.kind !== 'chat_view_once_send') continue;
    if (item.owner_user_id !== ownerUserId || payload.senderId !== ownerUserId) continue;
    await discardModerationRejectedOutboxItem(dispatch, item, payload, {
      emitNotice: false,
      ...(item.error_code === CHAT_MEDIA_OUTCOME_REJECTED && item.error_message === 'image_content_not_allowed'
        ? { recoveredReason: item.error_message, compareSnapshot: true }
        : {}),
    });
  }
};

const beginChatSendDispatch = (ownerUserId: string) => {
  const dispatch = beginChatOutboxDispatch(ownerUserId);
  return dispatch?.recovered ? null : dispatch;
};

export const ChatOutboxService = {
  checkGuardedTextOutcome(ownerUserId: string, localMessageId: string): Promise<GuardedStatusResult> {
    const running = guardedStatusChecks.get(ownerUserId);
    if (running) return running.localMessageId === localMessageId ? running.promise : Promise.resolve('unavailable');
    if (outboxFlushGate.hasActiveTask(ownerUserId)) return Promise.resolve('unavailable');
    const promise = (async (): Promise<GuardedStatusResult> => {
      try {
        const dispatch = beginChatSendDispatch(ownerUserId);
        if (!dispatch || !await isOutboxNetworkAvailable() || !dispatch.isCurrent()) return 'unavailable';
        const item = await ChatRepository.getOutboxItem(ownerUserId, localMessageId);
        dispatch.assertActive();
        if (!item || item.recovery_quarantined || item.status !== 'queued' ||
          item.error_code !== GUARDED_RECONCILE_ONLY) return 'unavailable';
        const payload = parseTextPayload(item);
        if (!payload || payload.senderId !== ownerUserId || payload.receiverId !== item.thread_id ||
          (payload.clientMessageId ?? item.local_message_id) !== item.local_message_id ||
          payload.guardedDeliveryState !== 'uncertain') return 'unavailable';
        const row = await fetchExistingClientMessage(dispatch, payload.senderId, payload.receiverId, item.local_message_id);
        if (!row) return 'unresolved';
        const settled = await settleOutboxItem(dispatch, item, row, payload, true);
        if (!settled) return 'unresolved';
        scheduleOwnerOutboxFlush(dispatch, 250);
        return 'confirmed';
      } catch {
        return 'unavailable';
      }
    })();
    guardedStatusChecks.set(ownerUserId, { localMessageId, promise });
    void promise.finally(() => {
      if (guardedStatusChecks.get(ownerUserId)?.promise === promise) guardedStatusChecks.delete(ownerUserId);
    });
    return promise;
  },

  async checkMediaPublicationOutcome(ownerUserId: string, localMessageId: string): Promise<MediaRecoveryResult> {
    const dispatch = beginChatSendDispatch(ownerUserId);
    if (!dispatch || !await isOutboxNetworkAvailable() || !dispatch.isCurrent()) return 'unavailable';
    let item: ChatPendingOutboxRow | null;
    try {
      item = await ChatRepository.getOutboxItem(ownerUserId, localMessageId);
    } catch (error) {
      if (!dispatch.isCurrent()) return 'unavailable';
      captureException(error, { where: 'ChatOutboxService.checkMediaPublicationOutcome' });
      return 'storage_unavailable';
    }
    if (!item || item.recovery_quarantined || !dispatch.isCurrent() || item.status !== 'failed' ||
      item.error_code !== CHAT_MEDIA_OUTCOME_UNRESOLVED) return 'unavailable';
    const payload = parseOutboxPayload(item);
    if (payload?.kind !== 'chat_media_send' && payload?.kind !== 'chat_view_once_send') return 'unavailable';
    const outcome = await recoverMediaPublicationOutcome(dispatch, item, payload, 'manual');
    if ((outcome === 'accepted' || outcome === 'rejected' || outcome === 'ready_to_finalize') && dispatch.isCurrent()) {
      scheduleOwnerOutboxFlush(dispatch, 250);
    }
    return outcome;
  },

  async updateAlbumCaption(ownerUserId: string, localMessageId: string, caption: string) {
    const item = await ChatRepository.getOutboxItem(ownerUserId, localMessageId);
    const payload = item ? parseOutboxPayload(item) : null;
    if (
      !item || item.recovery_quarantined || item.status === 'sent' || item.status === 'cancelled' ||
      payload?.kind !== 'chat_media_send' || (!payload.albumItems?.length && !payload.mediaGroupId)
    ) return false;

    const normalizedCaption = caption.trim();
    if (normalizedCaption.length > 2000) return false;
    payload.albumCaption = normalizedCaption || null;
    payload.retryAttachmentIds = undefined;
    const updated = await ChatRepository.updateQueuedAlbumCaption(
      ownerUserId,
      item.thread_id,
      localMessageId,
      JSON.stringify(payload),
      payload.albumCaption,
    );
    if (!updated) return false;
    const requeued = await ChatRepository.requeueOutboxItem(
      ownerUserId,
      localMessageId,
      DURABLE_OUTBOX_MAX_ATTEMPTS,
    );
    if (requeued) void ChatOutboxService.flushPending(ownerUserId);
    return requeued;
  },

  async retryAlbumItem(ownerUserId: string, localMessageId: string, attachmentId: string) {
    const item = await ChatRepository.getOutboxItem(ownerUserId, localMessageId);
    const payload = item ? parseOutboxPayload(item) : null;
    if (!item || item.recovery_quarantined || payload?.kind !== 'chat_media_send') return false;
    const files = payload.albumItems;
    const target = files?.find((file) => file.attachmentId === attachmentId);
    if (!files?.length || !target) return false;
    if (target.transferState !== 'retryable_failed' && target.transferState !== 'terminal_failed') {
      return false;
    }
    payload.retryAttachmentIds = [attachmentId];
    payload.albumItems = files.map((file) => file.attachmentId === attachmentId
      ? { ...file, transferState: 'queued', uploadProgress: 0, lastError: null }
      : file);
    const snapshotUpdated = await ChatRepository.updateAlbumTransferSnapshot(
      ownerUserId,
      item.thread_id,
      localMessageId,
      JSON.stringify(payload),
      albumFilesToLocalMediaItems(payload.albumItems),
      getAlbumCompositionRevision(payload),
    );
    if (!snapshotUpdated) return false;
    const requeued = await ChatRepository.requeueOutboxItem(ownerUserId, localMessageId, DURABLE_OUTBOX_MAX_ATTEMPTS);
    if (requeued) void ChatOutboxService.flushPending(ownerUserId);
    return requeued;
  },

  async removeAlbumItem(
    ownerUserId: string,
    localMessageId: string,
    attachmentId: string,
    options?: { flush?: boolean },
  ) {
    const dispatch = beginChatSendDispatch(ownerUserId);
    if (!dispatch) return { changed: false, remainingCount: 0 };
    const item = await ChatRepository.getOutboxItem(ownerUserId, localMessageId);
    const payload = item ? parseOutboxPayload(item) : null;
    if (
      !item || item.recovery_quarantined || item.status === 'sent' || item.status === 'cancelled' ||
      payload?.kind !== 'chat_media_send' || payload.senderId !== ownerUserId ||
      isChatMediaModerationRejection(item.error_code) || item.error_code === CHAT_MEDIA_OUTCOME_UNRESOLVED ||
      unsettledMediaRejections.has(mediaRejectionOperationKey(item, payload)) ||
      !payload.receiverId || !payload.albumItems?.length
    ) {
      return { changed: false, remainingCount: 0 };
    }
    const removed = payload.albumItems.find((file) => file.attachmentId === attachmentId);
    if (!removed) return { changed: false, remainingCount: payload.albumItems.length };
    let normalized: (MediaOutboxFile & { index: number })[];
    try {
      normalized = removeChatAlbumItemFromComposition(payload.albumItems, attachmentId);
    } catch {
      return { changed: false, remainingCount: payload.albumItems.length };
    }
    const first = normalized[0];
    const currentRevision = getAlbumCompositionRevision(payload);
    const nextPayload: MediaOutboxPayload = {
      ...payload,
      compositionRevision: currentRevision + 1,
      retryAttachmentIds: payload.retryAttachmentIds?.filter((id) => id !== attachmentId),
      localUri: first.localUri,
      fileName: first.fileName,
      contentType: first.contentType,
      mediaType: first.mediaType ?? (first.contentType.startsWith('video/') ? 'video' : 'image'),
      attachmentId: first.attachmentId,
      albumItems: normalized.length > 1 ? normalized : undefined,
    };
    const mediaItems = normalized.map((file, index) => ({
      attachmentId: file.attachmentId,
      index,
      type: file.mediaType ?? (file.contentType.startsWith('video/') ? 'video' : 'image'),
      storagePath: '',
      mimeType: file.contentType,
      width: file.width ?? null,
      height: file.height ?? null,
      byteSize: file.byteSize ?? null,
      localUri: file.localUri,
      localPreviewUri: file.previewLocalUri ?? null,
      transferState: file.transferState ?? 'queued',
      uploadProgress: file.transferState === 'uploaded' ? 1 : file.uploadProgress ?? 0,
      transferError: file.lastError ?? null,
    }));
    const storagePath = buildDeterministicChatAttachmentPath({
      senderId: ownerUserId,
      receiverId: payload.receiverId,
      clientMessageId: payload.clientMessageId ?? localMessageId,
      attachmentId: removed.attachmentId,
      fileName: removed.fileName,
      mimeType: removed.contentType,
    });
    const previewStoragePath = buildDeterministicChatPreviewPath({
      senderId: ownerUserId,
      receiverId: payload.receiverId,
      clientMessageId: payload.clientMessageId ?? localMessageId,
      attachmentId: removed.attachmentId,
    });
    const uploadBucket = resolveChatAlbumUploadBucket(removed);
    const cancellationKey = albumItemCancellationKey(ownerUserId, localMessageId, attachmentId);
    activeAlbumItemCancellations.add(cancellationKey);
    try {
      await cancelChatAttachmentItem({
        receiverId: payload.receiverId,
        clientMessageId: payload.clientMessageId ?? localMessageId,
        attachment: {
          attachmentId: removed.attachmentId,
          bucketId: uploadBucket,
          storagePath,
          previewStoragePath,
        },
      }, dispatch.client);
      await Promise.all([
        ChatUploadTransport.cancel({
          bucket: uploadBucket,
          objectPath: storagePath,
          byteSize: removed.byteSize ?? 0,
          contentType: removed.contentType,
        }).catch(() => false),
        ChatUploadTransport.cancel({
          bucket: uploadBucket,
          objectPath: previewStoragePath,
          byteSize: removed.previewByteSize ?? 0,
          contentType: 'image/jpeg',
        }).catch(() => false),
      ]);
    } catch (error) {
      observeChatAttachmentLifecycle('cleanup_failed', {
        clientMessageId: payload.clientMessageId ?? localMessageId,
        attachmentId: removed.attachmentId,
        mediaType: removed.mediaType ?? payload.mediaType,
      }, error);
      activeAlbumItemCancellations.delete(cancellationKey);
      return { changed: false, remainingCount: payload.albumItems.length };
    }
    const changed = await ChatRepository.updateQueuedAlbumComposition(
      ownerUserId,
      item.thread_id,
      localMessageId,
      JSON.stringify(nextPayload),
      JSON.stringify(mediaItems),
      normalized.length,
      currentRevision,
      dispatch.assertActive,
    );
    if (!changed) {
      activeAlbumItemCancellations.delete(cancellationKey);
      return { changed: false, remainingCount: payload.albumItems.length };
    }

    await Promise.all([
      removeStagedOfflineChatUpload(removed.localUri),
      removeChatAttachmentPreview(removed.previewLocalUri),
    ]);
    if (options?.flush !== false) {
      void ChatOutboxService.flushPending(ownerUserId).finally(() => {
        activeAlbumItemCancellations.delete(cancellationKey);
      });
    } else {
      activeAlbumItemCancellations.delete(cancellationKey);
    }
    return { changed: true, remainingCount: normalized.length };
  },

  async sendRemainingAlbumItems(ownerUserId: string, localMessageId: string) {
    const item = await ChatRepository.getOutboxItem(ownerUserId, localMessageId);
    const payload = item ? parseOutboxPayload(item) : null;
    if (!item || item.recovery_quarantined || payload?.kind !== 'chat_media_send' || !payload.albumItems?.length) return false;
    const failedIds = payload.albumItems
      .filter((file) => file.transferState === 'retryable_failed' || file.transferState === 'terminal_failed')
      .map((file) => file.attachmentId);
    for (const attachmentId of failedIds) {
      const result = await ChatOutboxService.removeAlbumItem(
        ownerUserId,
        localMessageId,
        attachmentId,
        { flush: false },
      );
      if (!result.changed) return false;
    }
    const requeued = await ChatRepository.requeueOutboxItem(ownerUserId, localMessageId, DURABLE_OUTBOX_MAX_ATTEMPTS);
    if (requeued) void ChatOutboxService.flushPending(ownerUserId);
    return requeued;
  },

  async cancelMessage(ownerUserId: string, localMessageId: string, options?: { discardFailedLocally?: boolean }) {
    const dispatch = beginChatSendDispatch(ownerUserId);
    const item = await ChatRepository.getOutboxItem(ownerUserId, localMessageId);
    if (!item || item.owner_user_id !== ownerUserId || item.local_message_id !== localMessageId ||
      item.recovery_quarantined || item.status === 'sent') return false;
    const payload = parseOutboxPayload(item);
    if (payload?.senderId !== ownerUserId) return false;
    if (payload.kind === 'chat_text_send') {
      if (!dispatch) return false;
      return ChatRepository.cancelGuardedOutboxItem(item, options?.discardFailedLocally === true, dispatch.assertActive);
    }
    if (!dispatch || item.status === 'cancelled') return false;
    const terminalFailureCanDismissLocally = item.status === 'failed' && (
      isTerminalChatAttachmentError(item.error_code) ||
      isTerminalChatAttachmentError(item.error_message) ||
      String(item.error_message ?? '').toLowerCase().includes('row-level security') ||
      String(item.error_message ?? '').toLowerCase().includes('not allowed')
    );

    if (payload?.kind === 'chat_media_send' && payload.receiverId) {
      const clientMessageId = payload.clientMessageId ?? localMessageId;
      const files = payload.albumItems?.length
        ? payload.albumItems
        : payload.attachmentId && payload.fileName && payload.contentType && payload.localUri
          ? [{
              attachmentId: payload.attachmentId,
              fileName: payload.fileName,
              contentType: payload.contentType,
              localUri: payload.localUri,
              byteSize: payload.byteSize,
              previewLocalUri: null,
            }]
          : [];
      const isAlbum = Boolean(payload.albumItems?.length);
      const remoteAttachments = files.map((file) => {
        const mediaType = isAlbum
          ? resolveChatAlbumItemMediaType(file)
          : file.mediaType ?? payload.mediaType;
        return {
          attachmentId: file.attachmentId,
          bucketId: isAlbum
            ? resolveChatAlbumUploadBucket(file)
            : uploadBucketForMedia(mediaType),
          storagePath: buildDeterministicChatAttachmentPath({
            senderId: ownerUserId,
            receiverId: payload.receiverId!,
            clientMessageId,
            attachmentId: file.attachmentId,
            fileName: file.fileName,
            mimeType: file.contentType,
          }),
          previewStoragePath:
            mediaType === 'image' || mediaType === 'video'
              ? buildDeterministicChatPreviewPath({
                  senderId: ownerUserId,
                  receiverId: payload.receiverId!,
                  clientMessageId,
                  attachmentId: file.attachmentId,
                })
              : null,
        };
      });
      const cancelRemoteBatch = () => cancelChatAttachmentBatch({
        receiverId: payload.receiverId!,
        clientMessageId,
        attachments: remoteAttachments,
      }, dispatch.client);
      const observeCleanupFailure = (error: unknown) => {
        observeChatAttachmentLifecycle('cleanup_failed', {
          clientMessageId,
          attachmentCount: remoteAttachments.length,
          mediaType: payload.mediaType,
        }, error);
        captureException(error, { tags: { area: 'chat_attachment_cancel_cleanup' } });
      };
      if (terminalFailureCanDismissLocally) {
        // A terminal rejection can never become a canonical chat message. Make
        // dismissal immediate and leave remote remnants to best-effort cleanup
        // plus the server retention worker.
        await ChatRepository.markOutboxItemStatus(ownerUserId, localMessageId, 'cancelled', undefined, undefined, dispatch.assertActive);
        void cancelRemoteBatch().catch(observeCleanupFailure);
      } else {
        try {
          await cancelRemoteBatch();
        } catch (error) {
          observeCleanupFailure(error);
          return false;
        }
        await ChatRepository.markOutboxItemStatus(ownerUserId, localMessageId, 'cancelled', undefined, undefined, dispatch.assertActive);
      }
      await Promise.all(files.flatMap((file, index) => {
        const attachment = remoteAttachments[index];
        return [
          ChatUploadTransport.cancel({
            bucket: attachment.bucketId,
            objectPath: attachment.storagePath,
            byteSize: file.byteSize ?? 0,
            contentType: file.contentType,
          }).catch(() => false),
          ...(attachment.previewStoragePath ? [ChatUploadTransport.cancel({
            bucket: attachment.bucketId,
            objectPath: attachment.previewStoragePath,
            byteSize: file.previewByteSize ?? 0,
            contentType: 'image/jpeg',
          }).catch(() => false)] : []),
        ];
      }));
      await Promise.all(files.flatMap((file) => [
        removeStagedOfflineChatUpload(file.localUri),
        removeChatAttachmentPreview(file.previewLocalUri),
      ]));
      observeChatAttachmentLifecycle('cancelled', {
        clientMessageId,
        attachmentCount: files.length,
        mediaType: payload.mediaType,
      });
    } else if (
      payload?.kind === 'chat_view_once_send' &&
      payload.receiverId &&
      payload.localUri &&
      payload.fileName &&
      payload.contentType &&
      payload.attachmentId
    ) {
      const clientMessageId = payload.clientMessageId ?? localMessageId;
      const storagePath = buildDeterministicChatAttachmentPath({
        senderId: ownerUserId,
        receiverId: payload.receiverId,
        clientMessageId,
        attachmentId: payload.attachmentId,
        fileName: payload.fileName,
        mimeType: payload.contentType,
      });
      const remoteAttachment = {
        attachmentId: payload.attachmentId,
        bucketId: CHAT_MEDIA_BUCKET,
        storagePath,
        previewStoragePath: null,
      };
      try {
        // The server cancellation tombstone is the authority that makes an
        // uncertain send terminal. Never unblock this conversation locally
        // until that fence has committed.
        await cancelChatAttachmentBatch({
          receiverId: payload.receiverId,
          clientMessageId,
          attachments: [remoteAttachment],
        }, dispatch.client);
      } catch (error) {
        observeChatAttachmentLifecycle('cleanup_failed', {
          clientMessageId,
          attachmentId: payload.attachmentId,
          attachmentCount: 1,
          mediaType: `view_once_${payload.attachmentType}`,
        }, error);
        return false;
      }
      const cancelled = await ChatRepository.markOutboxItemStatus(
        ownerUserId,
        localMessageId,
        'cancelled',
        undefined,
        undefined,
        dispatch.assertActive,
      );
      if (!cancelled) return false;
      await ChatUploadTransport.cancel({
        bucket: CHAT_MEDIA_BUCKET,
        objectPath: storagePath,
        byteSize: payload.byteSize ?? 0,
        contentType: payload.contentType,
      }).catch(() => false);
      await removeStagedOfflineChatUpload(payload.localUri);
      observeChatAttachmentLifecycle('cancelled', {
        clientMessageId,
        attachmentId: payload.attachmentId,
        attachmentCount: 1,
        mediaType: `view_once_${payload.attachmentType}`,
      });
    } else if (
      payload?.kind === 'chat_voice_send' &&
      payload.receiverId &&
      payload.localUri &&
      payload.fileName &&
      payload.contentType
    ) {
      await ChatRepository.markOutboxItemStatus(ownerUserId, localMessageId, 'cancelled', undefined, undefined, dispatch.assertActive);
      const clientMessageId = payload.clientMessageId ?? localMessageId;
      const attachmentId = payload.attachmentId?.trim() || await createLegacyChatAttachmentId(
        `${ownerUserId}:${payload.receiverId}:${clientMessageId}:audio`,
      );
      const storagePath = buildDeterministicChatAttachmentPath({
        senderId: ownerUserId,
        receiverId: payload.receiverId,
        clientMessageId,
        attachmentId,
        fileName: payload.fileName,
        mimeType: payload.contentType,
      });
      await ChatUploadTransport.cancel({
        bucket: VOICE_MESSAGES_BUCKET,
        objectPath: storagePath,
        byteSize: 0,
        contentType: payload.contentType,
      }).catch(() => false);
      await cancelChatAttachmentBatch({
        receiverId: payload.receiverId,
        clientMessageId,
        attachments: [{
          attachmentId,
          bucketId: VOICE_MESSAGES_BUCKET,
          storagePath,
          previewStoragePath: null,
        }],
      }, dispatch.client).catch((error) => {
        observeChatAttachmentLifecycle('cleanup_failed', {
          clientMessageId,
          attachmentId,
          attachmentCount: 1,
          mediaType: 'audio',
        }, error);
      });
      await removeStagedOfflineChatUpload(payload.localUri);
      observeChatAttachmentLifecycle('cancelled', {
        clientMessageId,
        attachmentId,
        attachmentCount: 1,
        mediaType: 'audio',
      });
    } else {
      await ChatRepository.markOutboxItemStatus(ownerUserId, localMessageId, 'cancelled', undefined, undefined, dispatch.assertActive);
    }
    return true;
  },

  async retryMessage(ownerUserId: string, localMessageId: string, options?: { flush?: boolean }) {
    const dispatch = beginChatSendDispatch(ownerUserId);
    const item = await ChatRepository.getOutboxItem(ownerUserId, localMessageId);
    const payload = item ? parseOutboxPayload(item) : null;
    if (!item || item.owner_user_id !== ownerUserId || item.local_message_id !== localMessageId ||
      item.recovery_quarantined || payload?.senderId !== ownerUserId) {
      return { requeued: false, result: null };
    }
    let requeued: boolean;
    if (payload.kind === 'chat_text_send') {
      if (!dispatch) return { requeued: false, result: null };
      requeued = await ChatRepository.requeueGuardedOutboxItem(item, dispatch.assertActive);
    } else {
      requeued = await ChatRepository.requeueOutboxItem(ownerUserId, localMessageId, DURABLE_OUTBOX_MAX_ATTEMPTS);
    }
    if (!requeued) return { requeued: false, result: null };
    if (options?.flush === false) return { requeued: true, result: null };
    const result = await ChatOutboxService.flushPending(ownerUserId);
    return { requeued: true, result };
  },

  async queueTextMessage(args: {
    ownerUserId: string;
    threadId: string;
    text: string;
    peerProfileId?: string | null;
    peerName?: string | null;
    peerAvatarUrl?: string | null;
    replyToMessageId?: string | null;
    flush?: boolean;
  }) {
    const trimmedText = args.text.trim();
    if (!trimmedText) {
      throw new Error('empty_quick_reply');
    }

    const createdAt = nowIso();
    const localMessageId = createChatClientMessageId('text');
    const metadataJson = createLocalTextMetadataJson({
      id: localMessageId,
      text: trimmedText,
      senderId: args.ownerUserId,
      createdAt,
      replyToMessageId: args.replyToMessageId ?? null,
    });

    await ensureThreadShell({
      ownerUserId: args.ownerUserId,
      threadId: args.threadId,
      peerProfileId: args.peerProfileId ?? null,
      peerName: args.peerName ?? null,
      peerAvatarUrl: args.peerAvatarUrl ?? null,
    });

    await ChatRepository.enqueueMessageWithOutbox(
      args.ownerUserId,
      args.threadId,
      {
        id: localMessageId,
        local_id: localMessageId,
        thread_id: args.threadId,
        owner_user_id: args.ownerUserId,
        sender_user_id: args.ownerUserId,
        receiver_user_id: args.threadId,
        body: trimmedText,
        message_type: 'text',
        status: 'pending',
        direction: 'outgoing',
        created_at: createdAt,
        server_created_at: null,
        edited_at: null,
        deleted_at: null,
        reply_to_message_id: args.replyToMessageId ?? null,
        is_view_once: 0,
        local_only: 1,
        error_code: null,
        metadata_json: metadataJson,
        remote_updated_at: null,
        local_updated_at: createdAt,
      },
      createQueuedTextOutboxRow({
        ownerUserId: args.ownerUserId,
        threadId: args.threadId,
        localMessageId,
        text: trimmedText,
        replyToMessageId: args.replyToMessageId ?? null,
        metadataJson,
      }),
    );

    if (args.flush !== false) {
      void ChatOutboxService.flushPending(args.ownerUserId).catch((error) => {
        captureException(error, { where: 'ChatOutboxService.queueTextMessage.flushPending' });
      });
    }

    return { localMessageId };
  },

  async flushPending(ownerUserId: string, options?: { limit?: number }): Promise<FlushResult> {
    const statusCheck = guardedStatusChecks.get(ownerUserId);
    if (statusCheck) await statusCheck.promise;
    return outboxFlushGate.run(ownerUserId, async () => {
      const empty = { attemptedCount: 0, sentCount: 0, failedCount: 0, touchedThreadIds: [] };
      const dispatch = beginChatSendDispatch(ownerUserId);
      if (!dispatch || !await isOutboxNetworkAvailable() || !dispatch.isCurrent()) return empty;
      const scheduled = scheduledOwnerFlushes.get(ownerUserId);
      if (scheduled) {
        clearTimeout(scheduled.timer);
        scheduledOwnerFlushes.delete(ownerUserId);
      }
      await purgeLegacyModerationRejectedItems(dispatch, ownerUserId).catch((error) => {
        if (dispatch.isCurrent()) {
          captureException(error, { where: 'ChatOutboxService.purgeLegacyModerationRejectedItems' });
        }
      });
      if (!dispatch.isCurrent()) return empty;
      const maxAttempts = OUTBOX_DEFAULT_PAGE_SIZE * OUTBOX_MAX_PAGES_PER_PASS;
      const attemptBudget = Math.max(1, Math.min(Math.trunc(options?.limit || maxAttempts), maxAttempts));
      const eligibleAt = nowIso();
      const touchedThreadIds = new Set<string>();
      let attemptedCount = 0;
      let sentCount = 0;
      let failedCount = 0;
      let deferStorageRetry = false;
      let deferGuardedRetry = false;
      let after: ChatOutboxPageCursor | undefined;
      let filledLastPage = false;
      let online = true;
      let maintenanceHeld = false;
      let confirmedMaintenanceHeld = false;
      const blockedThreads = new Set<string>();
      // Only the development-only text exception can produce a different
      // preflight result for another item. Otherwise the hold applies to the
      // whole staging service, so do not repeatedly probe it per message.
      const canVaryByItem = skipStagingTextMaintenancePreflight({ kind: 'chat_text_send' });
      let preflightChecks = 0;
      let stopPreflightPass = false;
      for (let page = 0; page < OUTBOX_MAX_PAGES_PER_PASS && attemptedCount < attemptBudget && online && !confirmedMaintenanceHeld && !stopPreflightPass; page++) {
        const pageSize = Math.min(OUTBOX_DEFAULT_PAGE_SIZE, attemptBudget - attemptedCount);
        const items = await ChatRepository.getPendingOutboxItems(ownerUserId, {
          limit: pageSize,
          recoverInterrupted: true,
          eligibleAt,
          after,
        });
        if (!dispatch.isCurrent()) return empty;
        filledLastPage = items.length === pageSize;
        if (!items.length) break;
        if (page === 0) captureMessage('chat_outbox_flush_started', { attemptedCount: items.length });
        for (const item of items) {
          if (!dispatch.isCurrent()) return empty;
          if (item.owner_user_id !== ownerUserId) continue;
          if (blockedThreads.has(item.thread_id)) continue;
          if (hasStagingChatMaintenance() && ++preflightChecks > OUTBOX_DEFAULT_PAGE_SIZE) {
            stopPreflightPass = true;
            break;
          }
          const itemHeld = hasStagingChatMaintenance() &&
            await isStagingChatWriteHeld(dispatch, {
              allowMissingForText: skipStagingTextMaintenancePreflight(parseOutboxPayload(item)),
            });
          if (!dispatch.isCurrent()) return empty;
          if (itemHeld) {
            maintenanceHeld = true;
            blockedThreads.add(item.thread_id);
            if (!canVaryByItem) {
              stopPreflightPass = true;
              break;
            }
            continue;
          }
          touchedThreadIds.add(item.thread_id);
          attemptedCount += 1;
          let sent = false;
          try {
            const result = await sendOutboxItem(dispatch, item);
            sent = result.sent;
            if ('deferStorageRetry' in result && result.deferStorageRetry) deferStorageRetry = true;
          } catch (error) {
            if (!dispatch.isCurrent()) return empty;
            if (isChatMaintenanceError(error)) {
              maintenanceHeld = true;
              confirmedMaintenanceHeld = true;
              await deferMaintenanceOutboxAttempt(dispatch, item).catch((storageError) => {
                if (dispatch.isCurrent()) captureException(storageError, { where: 'ChatOutboxService.deferMaintenance' });
              });
              break;
            }
            captureException(error, {
              where: 'ChatOutboxService.flushPending',
            });
            if (parseOutboxPayload(item)?.kind === 'chat_text_send') {
              // On local persistence failure, leave the durable claim intact for reconciliation.
              deferGuardedRetry = true;
            } else {
              await scheduleOutboxRetry(dispatch, item, error, 'flush_failed', 'Unable to flush chat outbox')
                .catch((retryError) => {
                  if (dispatch.isCurrent()) throw retryError;
                });
            }
          }
          if (!dispatch.isCurrent()) return empty;
          if (sent) {
            sentCount += 1;
          } else {
            failedCount += 1;
            // Do not let the next row in this snapshot overtake a pending,
            // in-flight or unresolved predecessor. Explicitly terminal rows
            // may be passed on this run.
            const current = await ChatRepository.getOutboxItem(ownerUserId, item.local_message_id);
            if (!dispatch.isCurrent()) return empty;
            if (!current || current.error_code === CHAT_MEDIA_OUTCOME_UNRESOLVED ||
              (current.status !== 'failed' && current.status !== 'cancelled' && current.status !== 'sent')) {
              blockedThreads.add(item.thread_id);
            }
            online = await isOutboxNetworkAvailable();
            if (!online) break;
          }
        }
        const last = items[items.length - 1];
        after = { sequence: last.enqueue_sequence! };
        if (!filledLastPage) break;
        if (online) online = await isOutboxNetworkAvailable();
      }

      if (!dispatch.isCurrent()) return empty;

      if (attemptedCount > 0) {
        captureMessage(failedCount > 0 ? 'chat_outbox_flush_failed' : 'chat_outbox_flush_succeeded', {
          attemptedCount,
          sentCount,
          failedCount,
          touchedThreadCount: touchedThreadIds.size,
        });
      }

      await ChatRepository.purgeTerminalOutboxItems(
        ownerUserId,
        new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString(),
      ).catch((error) => {
        captureException(error, { where: 'ChatOutboxService.purgeTerminalOutboxItems' });
      });

      if (!dispatch.isCurrent()) return empty;
      if (maintenanceHeld) {
        scheduleOwnerOutboxFlush(dispatch, sentCount > 0 && !confirmedMaintenanceHeld ? 250 : CHAT_MAINTENANCE_RETRY_MS);
      } else if (deferGuardedRetry) {
        scheduleOwnerOutboxFlush(dispatch, getRetryDelayMs(1));
      } else if (online && !deferStorageRetry) {
        // Rows can be added ahead of the temporary page cursor, or their
        // backoff can expire during this pass. Start the next pass from SQLite.
        const ready = await ChatRepository.getPendingOutboxItems(ownerUserId, { limit: 1 });
        // Fresh 'sending' rows can belong to a cancellation or composition
        // change that is still resolving. Recover interrupted rows beyond
        // the cap without immediately spinning on one just processed.
        const beyondLimit = !ready.length && filledLastPage && after
          ? await ChatRepository.getPendingOutboxItems(ownerUserId, { limit: 1, recoverInterrupted: true, after })
          : [];
        if (ready.length || beyondLimit.length) {
          scheduleOwnerOutboxFlush(dispatch, 250);
        } else {
          const nextRetryAt = await ChatRepository.getNextQueuedOutboxRetryAt(ownerUserId);
          if (nextRetryAt) scheduleOwnerOutboxFlush(dispatch, Date.parse(nextRetryAt) - Date.now() + 100);
        }
      }

      return dispatch.isCurrent() ? {
        attemptedCount,
        sentCount,
        failedCount,
        touchedThreadIds: Array.from(touchedThreadIds),
      } : empty;
    });
  },
};
