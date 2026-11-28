import { addEventListener, fetch as fetchNetInfo } from '@react-native-community/netinfo';
import { AppState, type AppStateStatus } from 'react-native';

import { ChatRepository, type ChatMessageRow, type ChatPendingOutboxRow } from '@/lib/chat/local/chat-db';
import { createChatClientMessageId } from '@/lib/chat/messages/chat-message-identity';
import { beginChatOutboxDispatch } from '@/lib/chat/outbox/chat-outbox-dispatch';
import {
  CHAT_MAINTENANCE_RETRY_MS,
  hasStagingChatMaintenance,
  isChatMaintenanceError,
  isStagingChatWriteHeld,
} from '@/lib/chat/chat-maintenance';
import { getChatGenerationAdmission } from '@/lib/chat/sync/chat-generation-admission';
import { createProfileBoostV2, type BoostAudienceMode, type BoostFocusMode, type BoostType } from '@/lib/boosts';
import {
  createCirclePulseComment,
  deleteCirclePulseComment,
  fetchCirclePulseCommentSnapshot,
  pinCirclePulseComment,
  reportCirclePulseComment,
  toggleCirclePulseCommentReaction,
  updateCirclePulseComment,
} from '@/lib/circles/pulse/circle-pulse-service';
import type { CirclePulseCommentReaction } from '@/lib/circles/pulse/circle-pulse-types';
import type { MomentMetadata } from '@/lib/moment-text-style';
import { ChatUploadTransport } from '@/lib/chat/transfer/chat-upload-transport';
import {
  createMomentFromMediaStrict,
  createTextMomentStrict,
  deleteMomentStrict,
} from '@/lib/moments';
import { isLikelyNetworkError } from '@/lib/network';
import { normalizeProfilePhotoUri } from '@/lib/profile/media';
import { replaceProfileInterestsAtomic } from '@/lib/profile/interests';
import {
  guardAndPublishProfileMediaV1_2,
  type LocalProfileMediaV1_2,
} from '@/lib/profile/profile-media-guard-v1-2';
import {
  readCirclePulseCommentsSnapshotState,
  removeCirclePulseCommentSnapshot,
  replaceCirclePulseCommentSnapshotId,
  upsertCirclePulseCommentSnapshot,
} from '@/lib/offline/circle-pulse-comments-store';
import {
  moveMomentCommentsSnapshot,
  moveMomentReactorsSnapshot,
  removeMomentCommentSnapshot,
  removeMomentFromFeedSnapshot,
  removeOwnMomentSnapshot,
  removeStagedOfflineMomentUpload,
  replaceMomentCommentSnapshotId,
  replaceMomentInFeedSnapshot,
  replaceOwnMomentSnapshot,
  upsertMomentCommentSnapshot,
} from '@/lib/offline/moments-store';
import {
  readOfflineData,
  writeOfflineEnvelopeStrict,
} from '@/lib/offline/core';
import { isMissingIdempotentRpc } from '@/lib/offline/idempotent-rpc';
import { selectNextReadyQueueItem } from '@/lib/offline/queue-scheduler';
import {
  isDatingNotEligibleError,
  isTerminalDatingEligibilityMutation,
} from '@/lib/offline/dating-eligibility-terminal';
import { supabase } from '@/lib/supabase';
import { captureException, captureMessage } from '@/lib/telemetry/sentry';
import { prepareProfileGuardInvocation } from '@/lib/profile-guard/write-payload';

const OFFLINE_MUTATION_QUEUE_KEY = 'offline:mutation-queue:v1';
const OFFLINE_MUTATION_FAILED_KEY = 'offline:mutation-failed:v1';
const OFFLINE_MUTATION_LEGACY_OWNER_KEY = 'offline:mutation-legacy-owner:v1';
const MAX_MUTATION_ATTEMPTS = 8;
const AUTO_DRAIN_INTERVAL_MS = 30_000;
const FAILED_MUTATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DOCUMENT_TEXT_PREFIX = '\u{1F4CE}';
const RETRY_DELAYS_MS = [
  5_000,
  15_000,
  45_000,
  2 * 60_000,
  5 * 60_000,
  15 * 60_000,
  30 * 60_000,
  60 * 60_000,
];

type SwipeSyncPayload = {
  userId: string;
  targetId: string;
  action: 'LIKE' | 'PASS' | 'SUPERLIKE';
  mirrorIntent: boolean;
  message?: string | null;
};

type ProfileImageReactionSyncPayload = {
  profileId: string;
  imageUrl: string;
  reactorUserId: string;
  emoji: string | null;
};

type ChatTextSendPayload = {
  senderId: string;
  receiverId: string;
  text: string;
  clientMessageId?: string | null;
  replyToMessageId?: string | null;
};

type ChatReactionSyncPayload = {
  messageId: string;
  userId: string;
  emoji: string | null;
};

type ChatMediaSendPayload = {
  senderId: string;
  receiverId: string;
  clientMessageId?: string | null;
  localUri: string;
  fileName: string;
  contentType: string;
  mediaType: 'image' | 'video' | 'document';
  replyToMessageId?: string | null;
  documentName?: string | null;
  documentSizeLabel?: string | null;
  documentTypeLabel?: string | null;
};

type ChatVoiceSendPayload = {
  senderId: string;
  receiverId: string;
  clientMessageId?: string | null;
  localUri: string;
  fileName: string;
  contentType: string;
  durationSeconds: number;
  waveform: number[];
  replyToMessageId?: string | null;
};

type IntentRequestCreatePayload = {
  recipientId: string;
  type: 'connect' | 'date_request' | 'like_with_note' | 'circle_intro';
  message?: string | null;
  suggestedTime?: string | null;
  suggestedPlace?: string | null;
  metadata?: Record<string, unknown> | null;
};

type IntentRequestDecisionPayload = {
  requestId: string;
  decision: 'accept' | 'pass';
  insertAcceptanceSystemMessages?: boolean;
};

type IntentRequestCancelPayload = {
  requestId: string;
};

type ProfileUpdatePayload = {
  userId: string;
  updates: Record<string, unknown>;
  updatedAt: string;
};

type ProfileInterestsUpdatePayload = {
  profileId: string;
  interests: string[];
  clientOperationId?: string | null;
};

type LocalProfileMediaUpload = LocalProfileMediaV1_2;

export type ProfileMediaSyncPayload = {
  userId: string;
  avatar?: LocalProfileMediaUpload | null;
  avatarUrl?: string | null;
  hero?: LocalProfileMediaUpload | null;
  heroImageUrl?: string | null;
  photos?: string[] | null;
  photoItems?: LocalProfileMediaUpload[];
  video?: (LocalProfileMediaUpload & { previousPath?: string | null }) | null;
  updatedAt: string;
  clientRequestId?: string;
};

type NotificationPrefsUpdatePayload = {
  userId: string;
  prefs: Record<string, boolean | string>;
  updatedAt: string;
};

type ProfileGiftSendPayload = {
  recipientProfileId: string;
  giftType: string;
  includeSandboxPreview?: boolean;
  clientNonce: string;
};

type ProfileGiftRevealPayload = {
  giftId: string;
};

type ProfileGiftArchivePayload = {
  giftId: string;
};

type ProfileBoostCreatePayload = {
  clientOperationId?: string | null;
  ownerProfileId: string;
  boostType: BoostType;
  audienceMode: BoostAudienceMode;
  focusMode: BoostFocusMode;
  metadata?: Record<string, unknown> | null;
};

export type MomentTextCreatePayload = {
  tempId: string;
  clientOperationId?: string | null;
  userId: string;
  textBody: string;
  caption?: string | null;
  visibility?: 'public' | 'matches' | 'vibe_check_approved' | 'private';
  metadata?: MomentMetadata | Record<string, unknown> | null;
  createdAt: string;
  expiresAt: string;
};

export type MomentMediaCreatePayload = {
  tempId: string;
  clientOperationId?: string | null;
  serverMomentId?: string | null;
  userId: string;
  type: 'photo' | 'video';
  localUri: string;
  fileName: string;
  contentType: string;
  caption?: string | null;
  visibility?: 'public' | 'matches' | 'vibe_check_approved' | 'private';
  metadata?: MomentMetadata | Record<string, unknown> | null;
  createdAt: string;
  expiresAt: string;
};

export type MomentDeletePayload = {
  userId: string;
  momentId: string;
  mediaPath?: string | null;
};

export type MomentReactionSyncPayload = {
  momentId: string;
  userId: string;
  emoji: string | null;
  previousEmoji?: string | null;
};

export type MomentCommentCreatePayload = {
  tempId: string;
  clientOperationId?: string | null;
  momentId: string;
  userId: string;
  body: string;
  parentCommentId?: string | null;
  createdAt: string;
};

export type MomentCommentUpdatePayload = {
  commentId: string;
  momentId: string;
  userId: string;
  body: string;
  updatedAt: string;
};

export type MomentCommentDeletePayload = {
  commentId: string;
  momentId: string;
  userId: string;
  deletedAt: string;
};

export type MomentCommentReactionSyncPayload = {
  commentId: string;
  momentId: string;
  userId: string;
  reaction: 'heart' | 'laugh' | 'love' | 'fire' | 'clap' | null;
  previousReaction?: 'heart' | 'laugh' | 'love' | 'fire' | 'clap' | null;
  syncedAt: string;
};

export type CirclePulseCommentCreatePayload = {
  tempId: string;
  clientOperationId?: string | null;
  itemId: string;
  actorProfileId: string;
  body: string;
  parentCommentId?: string | null;
  createdAt: string;
};

export type CirclePulseCommentUpdatePayload = {
  commentId: string;
  itemId: string;
  actorProfileId: string;
  body: string;
  updatedAt: string;
};

export type CirclePulseCommentDeletePayload = {
  commentId: string;
  itemId: string;
  actorProfileId: string;
  deletedAt: string;
};

export type CirclePulseCommentReactionSyncPayload = {
  commentId: string;
  itemId: string;
  actorProfileId: string;
  reaction: CirclePulseCommentReaction | null;
  syncedAt: string;
};

export type CirclePulseCommentPinSyncPayload = {
  commentId: string;
  itemId: string;
  actorProfileId: string;
  pinned: boolean;
  syncedAt: string;
};

export type CirclePulseCommentReportSyncPayload = {
  commentId: string;
  itemId: string;
  actorProfileId: string;
  syncedAt: string;
};

export type OfflineMutation = {
  /** Auth user that owns this durable operation. Optional only for v1 migration. */
  ownerUserId?: string | null;
} & (
  | {
      id: string;
      dedupeKey: string;
      kind: 'swipe_sync';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: SwipeSyncPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'profile_image_reaction_sync';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ProfileImageReactionSyncPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'chat_text_send';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ChatTextSendPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'chat_reaction_sync';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ChatReactionSyncPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'chat_media_send';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ChatMediaSendPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'chat_voice_send';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ChatVoiceSendPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'intent_request_create';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: IntentRequestCreatePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'intent_request_decision';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: IntentRequestDecisionPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'intent_request_cancel';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: IntentRequestCancelPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'profile_update';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ProfileUpdatePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'profile_interests_update';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ProfileInterestsUpdatePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'profile_media_sync';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ProfileMediaSyncPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'notification_prefs_update';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: NotificationPrefsUpdatePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'profile_gift_send';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ProfileGiftSendPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'profile_gift_reveal';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ProfileGiftRevealPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'profile_gift_archive';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ProfileGiftArchivePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'profile_boost_create';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: ProfileBoostCreatePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'moment_text_create';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: MomentTextCreatePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'moment_media_create';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: MomentMediaCreatePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'moment_delete';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: MomentDeletePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'moment_reaction_sync';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: MomentReactionSyncPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'moment_comment_create';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: MomentCommentCreatePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'moment_comment_update';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: MomentCommentUpdatePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'moment_comment_delete';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: MomentCommentDeletePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'moment_comment_reaction_sync';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: MomentCommentReactionSyncPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'circle_pulse_comment_create';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: CirclePulseCommentCreatePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'circle_pulse_comment_update';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: CirclePulseCommentUpdatePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'circle_pulse_comment_delete';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: CirclePulseCommentDeletePayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'circle_pulse_comment_reaction_sync';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: CirclePulseCommentReactionSyncPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'circle_pulse_comment_pin_sync';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: CirclePulseCommentPinSyncPayload;
    }
  | {
      id: string;
      dedupeKey: string;
      kind: 'circle_pulse_comment_report_sync';
      createdAt: number;
      attempts: number;
      lastAttemptAt?: number | null;
      nextAttemptAt?: number | null;
      lastError?: string | null;
      payload: CirclePulseCommentReportSyncPayload;
    }
);

export type FailedOfflineMutation = OfflineMutation & {
  failedAt: number;
  failureReason: string;
};

type QueueListener = (size: number) => void;
type QueueMutationEvent =
  | { type: 'completed'; mutation: OfflineMutation }
  | { type: 'failed'; mutation: FailedOfflineMutation }
  | { type: 'queued'; mutation: OfflineMutation };
type QueueMutationListener = (event: QueueMutationEvent) => void;

const listeners = new Set<QueueListener>();
const mutationListeners = new Set<QueueMutationListener>();
let drainInFlight: Promise<void> | null = null;
let queueStateTail: Promise<unknown> = Promise.resolve();

const withQueueStateLock = <T>(task: () => Promise<T>): Promise<T> => {
  const run = queueStateTail.then(task, task);
  queueStateTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
};

const emitQueueSize = (size: number) => {
  listeners.forEach((listener) => {
    try {
      listener(size);
    } catch {
      // ignore listener failures
    }
  });
};

const emitMutationEvent = (event: QueueMutationEvent) => {
  mutationListeners.forEach((listener) => {
    try {
      listener(event);
    } catch {
      // ignore listener errors
    }
  });
  if (event.type === 'queued') {
    Promise.resolve().then(() => void drainOfflineMutationQueue());
  }
};

const buildOfflineMutationId = () =>
  `mutation:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;

const buildSwipeDedupeKey = (payload: SwipeSyncPayload) =>
  `swipe_sync:${payload.userId}:${payload.targetId}`;

const buildProfileImageReactionDedupeKey = (payload: ProfileImageReactionSyncPayload) =>
  `profile_image_reaction_sync:${payload.profileId}:${payload.imageUrl}:${payload.reactorUserId}`;

const buildChatReactionDedupeKey = (payload: ChatReactionSyncPayload) =>
  `chat_reaction_sync:${payload.messageId}:${payload.userId}`;

const buildIntentRequestCreateDedupeKey = (payload: IntentRequestCreatePayload) =>
  `intent_request_create:${payload.recipientId}:${payload.type}:${String(payload.message ?? '').trim().toLowerCase()}:${Date.now()}`;

const buildIntentRequestDecisionDedupeKey = (payload: IntentRequestDecisionPayload) =>
  `intent_request_decision:${payload.requestId}`;

const buildIntentRequestCancelDedupeKey = (payload: IntentRequestCancelPayload) =>
  `intent_request_cancel:${payload.requestId}`;

const buildProfileUpdateDedupeKey = (payload: ProfileUpdatePayload) =>
  `profile_update:${payload.userId}`;

const buildProfileInterestsUpdateDedupeKey = (payload: ProfileInterestsUpdatePayload) =>
  `profile_interests_update:${payload.profileId}`;

const buildProfileMediaSyncDedupeKey = (payload: ProfileMediaSyncPayload) =>
  `profile_media_sync:${payload.userId}`;

const buildNotificationPrefsUpdateDedupeKey = (payload: NotificationPrefsUpdatePayload) =>
  `notification_prefs_update:${payload.userId}`;

const buildProfileGiftSendDedupeKey = (payload: ProfileGiftSendPayload) =>
  `profile_gift_send:${payload.recipientProfileId}:${payload.giftType}:${payload.clientNonce}`;

const buildProfileGiftRevealDedupeKey = (payload: ProfileGiftRevealPayload) =>
  `profile_gift_reveal:${payload.giftId}`;

const buildProfileGiftArchiveDedupeKey = (payload: ProfileGiftArchivePayload) =>
  `profile_gift_archive:${payload.giftId}`;

const buildProfileBoostCreateDedupeKey = (payload: ProfileBoostCreatePayload) =>
  `profile_boost_create:${payload.ownerProfileId}`;

const buildMomentTextCreateDedupeKey = (payload: MomentTextCreatePayload) =>
  `moment_text_create:${payload.tempId}`;

const buildMomentMediaCreateDedupeKey = (payload: MomentMediaCreatePayload) =>
  `moment_media_create:${payload.tempId}`;

const buildMomentDeleteDedupeKey = (payload: MomentDeletePayload) =>
  `moment_delete:${payload.momentId}`;

const buildMomentReactionSyncDedupeKey = (payload: MomentReactionSyncPayload) =>
  `moment_reaction_sync:${payload.momentId}:${payload.userId}`;

const buildMomentCommentCreateDedupeKey = (payload: MomentCommentCreatePayload) =>
  `moment_comment_create:${payload.tempId}`;

const buildMomentCommentUpdateDedupeKey = (payload: MomentCommentUpdatePayload) =>
  `moment_comment_update:${payload.commentId}`;

const buildMomentCommentDeleteDedupeKey = (payload: MomentCommentDeletePayload) =>
  `moment_comment_delete:${payload.commentId}`;

const buildMomentCommentReactionSyncDedupeKey = (payload: MomentCommentReactionSyncPayload) =>
  `moment_comment_reaction_sync:${payload.commentId}:${payload.userId}`;

const buildCirclePulseCommentCreateDedupeKey = (payload: CirclePulseCommentCreatePayload) =>
  `circle_pulse_comment_create:${payload.tempId}`;

const buildCirclePulseCommentUpdateDedupeKey = (payload: CirclePulseCommentUpdatePayload) =>
  `circle_pulse_comment_update:${payload.commentId}`;

const buildCirclePulseCommentDeleteDedupeKey = (payload: CirclePulseCommentDeletePayload) =>
  `circle_pulse_comment_delete:${payload.commentId}`;

const buildCirclePulseCommentReactionSyncDedupeKey = (payload: CirclePulseCommentReactionSyncPayload) =>
  `circle_pulse_comment_reaction_sync:${payload.commentId}:${payload.actorProfileId}`;

const buildCirclePulseCommentPinSyncDedupeKey = (payload: CirclePulseCommentPinSyncPayload) =>
  `circle_pulse_comment_pin_sync:${payload.itemId}:${payload.actorProfileId}`;

const buildCirclePulseCommentReportSyncDedupeKey = (payload: CirclePulseCommentReportSyncPayload) =>
  `circle_pulse_comment_report_sync:${payload.commentId}:${payload.actorProfileId}`;

export const isOfflineMomentId = (momentId?: string | null) =>
  typeof momentId === 'string' && momentId.startsWith('offline-moment:');

export const isOfflineMomentCommentId = (commentId?: string | null) =>
  typeof commentId === 'string' && commentId.startsWith('offline-comment:');

export const isOfflineCirclePulseCommentId = (commentId?: string | null) =>
  typeof commentId === 'string' && commentId.startsWith('offline-circle-pulse-comment:');

const stringifyMutationError = (error: unknown) => {
  const message =
    typeof error === 'string'
      ? error
      : (error as any)?.message || (error as any)?.error_description || (error as any)?.details || 'mutation_failed';
  const code = (error as any)?.code || (error as any)?.status || (error as any)?.name;
  return [code, message].filter(Boolean).join(': ').slice(0, 500);
};

const isExpiredMomentCreateMutation = (
  mutation: OfflineMutation | FailedOfflineMutation,
) =>
  (mutation.kind === 'moment_text_create' || mutation.kind === 'moment_media_create') &&
  new Date(mutation.payload.expiresAt).getTime() <= Date.now();

const isMomentInteractionMutation = (
  mutation: OfflineMutation | FailedOfflineMutation,
): mutation is Extract<
  OfflineMutation | FailedOfflineMutation,
  {
    kind:
      | 'moment_reaction_sync'
      | 'moment_comment_create'
      | 'moment_comment_update'
      | 'moment_comment_delete'
      | 'moment_comment_reaction_sync';
  }
> =>
  mutation.kind === 'moment_reaction_sync' ||
  mutation.kind === 'moment_comment_create' ||
  mutation.kind === 'moment_comment_update' ||
  mutation.kind === 'moment_comment_delete' ||
  mutation.kind === 'moment_comment_reaction_sync';

const isMomentCreateMutation = (
  mutation: OfflineMutation | FailedOfflineMutation,
): mutation is Extract<
  OfflineMutation | FailedOfflineMutation,
  { kind: 'moment_text_create' | 'moment_media_create' }
> => mutation.kind === 'moment_text_create' || mutation.kind === 'moment_media_create';

const isMomentDeleteMutation = (
  mutation: OfflineMutation | FailedOfflineMutation,
): mutation is Extract<
  OfflineMutation | FailedOfflineMutation,
  { kind: 'moment_delete' }
> => mutation.kind === 'moment_delete';

const isCirclePulseCommentMutation = (
  mutation: OfflineMutation | FailedOfflineMutation,
): mutation is Extract<
  OfflineMutation | FailedOfflineMutation,
  {
    kind:
      | 'circle_pulse_comment_create'
      | 'circle_pulse_comment_update'
      | 'circle_pulse_comment_delete'
      | 'circle_pulse_comment_reaction_sync'
      | 'circle_pulse_comment_pin_sync'
      | 'circle_pulse_comment_report_sync';
  }
> =>
  mutation.kind === 'circle_pulse_comment_create' ||
  mutation.kind === 'circle_pulse_comment_update' ||
  mutation.kind === 'circle_pulse_comment_delete' ||
  mutation.kind === 'circle_pulse_comment_reaction_sync' ||
  mutation.kind === 'circle_pulse_comment_pin_sync' ||
  mutation.kind === 'circle_pulse_comment_report_sync';

const shouldDropStaleQueuedMutation = (
  mutation: OfflineMutation | FailedOfflineMutation,
  allMutations: (OfflineMutation | FailedOfflineMutation)[],
) => {
  if (isTerminalDatingEligibilityMutation(mutation)) return true;
  if (isExpiredMomentCreateMutation(mutation)) return true;

  if (isMomentInteractionMutation(mutation)) {
    const momentId = mutation.payload.momentId;
    if (isOfflineMomentId(momentId)) {
      const hasBackingCreate = allMutations.some(
        (item) => isMomentCreateMutation(item) && item.payload.tempId === momentId,
      );
      if (!hasBackingCreate) return true;
    }
    const hasDelete = allMutations.some(
      (item) => isMomentDeleteMutation(item) && item.payload.momentId === momentId,
    );
    if (hasDelete) return true;

    if (
      (
        mutation.kind === 'moment_comment_update' ||
        mutation.kind === 'moment_comment_delete' ||
        mutation.kind === 'moment_comment_reaction_sync'
      ) &&
      isOfflineMomentCommentId(mutation.payload.commentId)
    ) {
      const hasBackingCommentCreate = allMutations.some(
        (item) =>
          item.kind === 'moment_comment_create' && item.payload.tempId === mutation.payload.commentId,
      );
      if (!hasBackingCommentCreate) return true;
    }
  }

  if (isMomentDeleteMutation(mutation) && isOfflineMomentId(mutation.payload.momentId)) {
    const hasBackingCreate = allMutations.some(
      (item) => isMomentCreateMutation(item) && item.payload.tempId === mutation.payload.momentId,
    );
    if (!hasBackingCreate) return true;
  }

  if (isCirclePulseCommentMutation(mutation)) {
    if (
      (mutation.kind === 'circle_pulse_comment_update' ||
        mutation.kind === 'circle_pulse_comment_delete' ||
        mutation.kind === 'circle_pulse_comment_reaction_sync' ||
        mutation.kind === 'circle_pulse_comment_pin_sync' ||
        mutation.kind === 'circle_pulse_comment_report_sync') &&
      isOfflineCirclePulseCommentId(mutation.payload.commentId)
    ) {
      const hasBackingCommentCreate = allMutations.some(
        (item) =>
          item.kind === 'circle_pulse_comment_create' &&
          item.payload.tempId === mutation.payload.commentId,
      );
      if (!hasBackingCommentCreate) return true;
    }
  }

  return false;
};

async function pruneStaleQueuedMutationsFromQueues() {
  return withQueueStateLock(async () => {
    const [pendingQueue, failedQueue] = await Promise.all([
      readMutationQueue(),
      readFailedMutationQueue(),
    ]);
    const retainedFailedQueue = failedQueue.filter(
      (mutation) => mutation.failedAt >= Date.now() - FAILED_MUTATION_RETENTION_MS,
    );
    const allMutations = [...pendingQueue, ...retainedFailedQueue];
    const nextPending = pendingQueue.filter(
      (mutation) => !shouldDropStaleQueuedMutation(mutation, allMutations),
    );
    const nextFailed = retainedFailedQueue.filter(
      (mutation) => !shouldDropStaleQueuedMutation(mutation, allMutations),
    );

    await Promise.all([
      nextPending.length === pendingQueue.length
        ? Promise.resolve()
        : writeMutationQueue(nextPending),
      nextFailed.length === failedQueue.length
        ? Promise.resolve()
        : writeFailedMutationQueue(nextFailed),
    ]);

    return { pending: nextPending, failed: nextFailed };
  });
}

const getRetryDelayMs = (attempts: number) => {
  const index = Math.max(0, Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1));
  return RETRY_DELAYS_MS[index] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]!;
};

const isRetryableMutationError = (error: unknown) => {
  if (isLikelyNetworkError(error)) return true;
  const status = Number((error as any)?.status ?? (error as any)?.statusCode ?? 0);
  if ([408, 425, 429].includes(status)) return true;
  if (status >= 500 && status <= 599) return true;
  const lower = String((error as any)?.message || error || '').toLowerCase();
  return (
    lower.includes('jwt expired') ||
    lower.includes('pgrst303') ||
    lower.includes('invalid jwt') ||
    lower.includes('refresh token') ||
    lower.includes('session expired') ||
    lower.includes('not authenticated') ||
    lower.includes('unauthorized') ||
    lower.includes('unauthenticated_storage') ||
    lower.includes('temporarily unavailable') ||
    lower.includes('service unavailable') ||
    lower.includes('too many requests')
  );
};

const isBenignIntentQueueError = (error: unknown) => {
  const lower = String((error as any)?.message || error || '').toLowerCase();
  return (
    lower.includes('already sent') ||
    lower.includes('already placed') ||
    lower.includes('request pending') ||
    lower.includes('already have a request') ||
    lower.includes('already matched') ||
    lower.includes('request not found or expired')
  );
};

const removeRetiredMutations = <T extends OfflineMutation | FailedOfflineMutation>(data: unknown): T[] =>
  Array.isArray(data)
    ? (data.filter((item) => (item as { kind?: string } | null)?.kind !== 'profile_note_create') as T[])
    : [];

async function readAllMutationQueue(): Promise<OfflineMutation[]> {
  return removeRetiredMutations<OfflineMutation>(
    await readOfflineData<OfflineMutation[]>(OFFLINE_MUTATION_QUEUE_KEY),
  );
}

async function readAllFailedMutationQueue(): Promise<FailedOfflineMutation[]> {
  return removeRetiredMutations<FailedOfflineMutation>(
    await readOfflineData<FailedOfflineMutation[]>(OFFLINE_MUTATION_FAILED_KEY),
  );
}

const getActiveQueueOwnerUserId = async () => {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
};

async function getLegacyQueueOwnerUserId(
  activeOwnerUserId: string,
  records: (OfflineMutation | FailedOfflineMutation)[],
) {
  if (!records.some((item) => !item.ownerUserId && !isLegacyChatSendMutation(item))) return null;
  const stored = await readOfflineData<string>(OFFLINE_MUTATION_LEGACY_OWNER_KEY);
  if (stored) return stored;
  await writeOfflineEnvelopeStrict(
    OFFLINE_MUTATION_LEGACY_OWNER_KEY,
    activeOwnerUserId,
    { kind: 'mutation-legacy-owner' },
  );
  return activeOwnerUserId;
}

const getStoredMutationOwner = (
  item: OfflineMutation | FailedOfflineMutation,
  legacyOwnerUserId: string | null,
) => item.ownerUserId ?? (
  isLegacyChatSendMutation(item) ? item.payload.senderId : legacyOwnerUserId
);

async function scopeQueueToOwner<T extends OfflineMutation | FailedOfflineMutation>(
  records: T[],
  ownerUserId: string,
): Promise<T[]> {
  const legacyOwnerUserId = await getLegacyQueueOwnerUserId(ownerUserId, records);
  return records
    .filter((item) => getStoredMutationOwner(item, legacyOwnerUserId) === ownerUserId)
    .map((item) => item.ownerUserId ? item : { ...item, ownerUserId } as T);
}

async function readMutationQueue(): Promise<OfflineMutation[]> {
  const ownerUserId = await getActiveQueueOwnerUserId();
  if (!ownerUserId) return [];
  return scopeQueueToOwner(await readAllMutationQueue(), ownerUserId);
}

async function readFailedMutationQueue(): Promise<FailedOfflineMutation[]> {
  const ownerUserId = await getActiveQueueOwnerUserId();
  if (!ownerUserId) return [];
  return scopeQueueToOwner(await readAllFailedMutationQueue(), ownerUserId);
}

async function mergeQueueForOwner<T extends OfflineMutation | FailedOfflineMutation>(
  allRecords: T[],
  ownerUserId: string,
  ownerRecords: T[],
) {
  const legacyOwnerUserId = await getLegacyQueueOwnerUserId(ownerUserId, allRecords);
  const otherOwners = allRecords.filter((item) =>
    getStoredMutationOwner(item, legacyOwnerUserId) !== ownerUserId);
  return [
    ...otherOwners,
    ...ownerRecords.map((item) => ({ ...item, ownerUserId }) as T),
  ];
}

async function writeMutationQueue(queue: OfflineMutation[], expectedOwnerUserId?: string) {
  const ownerUserId = await getActiveQueueOwnerUserId();
  if (expectedOwnerUserId && ownerUserId !== expectedOwnerUserId) return false;
  if (!ownerUserId) throw new Error('offline_queue_owner_unavailable');
  const merged = await mergeQueueForOwner(await readAllMutationQueue(), ownerUserId, queue);
  if (expectedOwnerUserId && await getActiveQueueOwnerUserId() !== expectedOwnerUserId) return false;
  await writeOfflineEnvelopeStrict(OFFLINE_MUTATION_QUEUE_KEY, merged, { kind: 'mutation-queue' });
  emitQueueSize(queue.length);
  return true;
}

async function writeFailedMutationQueue(queue: FailedOfflineMutation[], expectedOwnerUserId?: string) {
  const ownerUserId = await getActiveQueueOwnerUserId();
  if (expectedOwnerUserId && ownerUserId !== expectedOwnerUserId) return false;
  if (!ownerUserId) throw new Error('offline_queue_owner_unavailable');
  const cappedOwnerQueue = queue.slice(-100);
  const merged = await mergeQueueForOwner(
    await readAllFailedMutationQueue(),
    ownerUserId,
    cappedOwnerQueue,
  );
  if (expectedOwnerUserId && await getActiveQueueOwnerUserId() !== expectedOwnerUserId) return false;
  await writeOfflineEnvelopeStrict(OFFLINE_MUTATION_FAILED_KEY, merged, { kind: 'mutation-failed' });
  return true;
}

export async function clearOfflineMutationQueuesForOwner(
  ownerUserId: string,
  { preserveChatSends = false } = {},
) {
  if (!ownerUserId) return;
  await withQueueStateLock(async () => {
    const [pending, failed, legacyOwnerUserId] = await Promise.all([
      readAllMutationQueue(),
      readAllFailedMutationQueue(),
      readOfflineData<string>(OFFLINE_MUTATION_LEGACY_OWNER_KEY),
    ]);
    const keepRecord = (item: OfflineMutation | FailedOfflineMutation) =>
      (preserveChatSends && isLegacyChatSendMutation(item)) ||
      getStoredMutationOwner(item, legacyOwnerUserId) !== ownerUserId;
    await Promise.all([
      writeOfflineEnvelopeStrict(
        OFFLINE_MUTATION_QUEUE_KEY,
        pending.filter(keepRecord),
        { kind: 'mutation-queue' },
      ),
      writeOfflineEnvelopeStrict(
        OFFLINE_MUTATION_FAILED_KEY,
        failed.filter(keepRecord),
        { kind: 'mutation-failed' },
      ),
    ]);
    emitQueueSize(0);
  });
}

async function replaceQueuePair(
  updater: (
    pending: OfflineMutation[],
    failed: FailedOfflineMutation[],
  ) => {
    pending: OfflineMutation[];
    failed: FailedOfflineMutation[];
  },
) {
  const ownerUserId = await getActiveQueueOwnerUserId();
  if (!ownerUserId) throw new Error('offline_queue_owner_unavailable');
  return withQueueStateLock(async () => {
    if (await getActiveQueueOwnerUserId() !== ownerUserId) throw new Error('offline_queue_owner_changed');
    const [pendingRecords, failedRecords] = await Promise.all([
      readAllMutationQueue(),
      readAllFailedMutationQueue(),
    ]);
    const [pending, failed] = await Promise.all([
      scopeQueueToOwner(pendingRecords, ownerUserId),
      scopeQueueToOwner(failedRecords, ownerUserId),
    ]);
    if (await getActiveQueueOwnerUserId() !== ownerUserId) throw new Error('offline_queue_owner_changed');
    const next = updater(pending, failed);
    const results = await Promise.all([
      writeMutationQueue(next.pending, ownerUserId),
      writeFailedMutationQueue(next.failed, ownerUserId),
    ]);
    if (results.some((written) => !written)) throw new Error('offline_queue_owner_changed');
    return next;
  });
}

type LegacyChatSendQueueMutation = Extract<
  OfflineMutation | FailedOfflineMutation,
  { kind: 'chat_text_send' | 'chat_media_send' | 'chat_voice_send' }
>;

const isLegacyChatSendMutation = (
  mutation: OfflineMutation | FailedOfflineMutation,
): mutation is LegacyChatSendQueueMutation =>
  mutation.kind === 'chat_text_send' ||
  mutation.kind === 'chat_media_send' ||
  mutation.kind === 'chat_voice_send';

const toLegacyChatIso = (timestamp?: number | null) => {
  const value = typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : Date.now();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
};

const safeStringifyLegacyChat = (value: unknown) => {
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
};

const getLegacyChatLocalMessageId = (mutation: LegacyChatSendQueueMutation) =>
  mutation.payload.clientMessageId || mutation.id;

const getLegacyChatMessageType = (mutation: LegacyChatSendQueueMutation): ChatMessageRow['message_type'] => {
  if (mutation.kind === 'chat_media_send') return mutation.payload.mediaType;
  if (mutation.kind === 'chat_voice_send') return 'voice';
  return 'text';
};

const buildLegacyChatMessageBody = (mutation: LegacyChatSendQueueMutation) => {
  if (mutation.kind === 'chat_text_send') return mutation.payload.text;
  if (mutation.kind === 'chat_media_send' && mutation.payload.mediaType === 'document') {
    return `${DOCUMENT_TEXT_PREFIX} ${[
      mutation.payload.documentName || mutation.payload.fileName,
      mutation.payload.documentSizeLabel,
      mutation.payload.documentTypeLabel,
    ].filter(Boolean).join(' | ')}\n${mutation.payload.localUri}`;
  }
  return mutation.kind === 'chat_media_send' ? mutation.payload.localUri : '';
};

const buildLegacyChatMessageMetadata = (
  mutation: LegacyChatSendQueueMutation,
  localMessageId: string,
  createdAt: string,
  status: 'queued' | 'failed',
) => {
  const base = {
    id: localMessageId,
    clientMessageId: localMessageId,
    senderId: mutation.payload.senderId,
    timestamp: createdAt,
    reactions: [],
    status,
    replyToId: mutation.payload.replyToMessageId ?? null,
  };

  if (mutation.kind === 'chat_text_send') {
    return {
      ...base,
      text: mutation.payload.text,
      type: 'text',
    };
  }

  if (mutation.kind === 'chat_voice_send') {
    return {
      ...base,
      text: '',
      type: 'voice',
      voice: {
        audioPath: mutation.payload.localUri,
        durationSeconds: mutation.payload.durationSeconds,
        waveform: mutation.payload.waveform,
      },
    };
  }

  if (mutation.payload.mediaType === 'document') {
    return {
      ...base,
      text: buildLegacyChatMessageBody(mutation),
      type: 'document',
      document: {
        name: mutation.payload.documentName || mutation.payload.fileName,
        uri: mutation.payload.localUri,
        sizeLabel: mutation.payload.documentSizeLabel ?? null,
        typeLabel: mutation.payload.documentTypeLabel ?? null,
      },
    };
  }

  if (mutation.payload.mediaType === 'video') {
    return {
      ...base,
      text: '',
      type: 'video',
      videoUrl: mutation.payload.localUri,
      offlineVideoUri: mutation.payload.localUri,
    };
  }

  return {
    ...base,
    text: '',
    type: 'image',
    imageUrl: mutation.payload.localUri,
    offlineImageUri: mutation.payload.localUri,
  };
};

const buildLegacyChatMessageRow = (
  mutation: LegacyChatSendQueueMutation,
  failed: boolean,
): ChatMessageRow => {
  const localMessageId = getLegacyChatLocalMessageId(mutation);
  const createdAt = toLegacyChatIso(mutation.createdAt);
  const updatedAt = new Date().toISOString();
  const status: ChatMessageRow['status'] = failed ? 'failed' : 'pending';
  const metadata = buildLegacyChatMessageMetadata(
    mutation,
    localMessageId,
    createdAt,
    failed ? 'failed' : 'queued',
  );

  return {
    id: localMessageId,
    local_id: localMessageId,
    thread_id: mutation.payload.receiverId,
    owner_user_id: mutation.payload.senderId,
    sender_user_id: mutation.payload.senderId,
    receiver_user_id: mutation.payload.receiverId,
    body: buildLegacyChatMessageBody(mutation),
    message_type: getLegacyChatMessageType(mutation),
    status,
    direction: 'outgoing',
    created_at: createdAt,
    server_created_at: null,
    edited_at: null,
    deleted_at: null,
    reply_to_message_id: mutation.payload.replyToMessageId ?? null,
    is_view_once: 0,
    local_only: 1,
    error_code: failed ? 'legacy_queue_failed' : null,
    metadata_json: safeStringifyLegacyChat(metadata),
    remote_updated_at: null,
    local_updated_at: updatedAt,
  };
};

const buildLegacyChatOutboxRow = (
  mutation: LegacyChatSendQueueMutation,
  failed: boolean,
): ChatPendingOutboxRow => {
  const localMessageId = getLegacyChatLocalMessageId(mutation);
  const createdAt = toLegacyChatIso(mutation.createdAt);
  const updatedAt = new Date().toISOString();
  return {
    id: localMessageId,
    local_message_id: localMessageId,
    thread_id: mutation.payload.receiverId,
    owner_user_id: mutation.payload.senderId,
    payload_json: safeStringifyLegacyChat({
      kind: mutation.kind,
      ...mutation.payload,
      clientMessageId: localMessageId,
    }) ?? '{}',
    attempt_count: Math.max(0, mutation.attempts ?? 0),
    max_attempts: MAX_MUTATION_ATTEMPTS,
    next_retry_at: failed ? null : (mutation.nextAttemptAt ? toLegacyChatIso(mutation.nextAttemptAt) : null),
    status: failed ? 'failed' : 'queued',
    error_code: failed ? 'legacy_queue_failed' : null,
    error_message: mutation.lastError ?? ('failureReason' in mutation ? String(mutation.failureReason) : null),
    created_at: createdAt,
    updated_at: updatedAt,
  };
};

const persistLegacyChatSendMutationToSQLiteOutbox = async (
  mutation: LegacyChatSendQueueMutation,
  options?: { failed?: boolean; legacyEnvelope?: true },
) => {
  const { senderId, receiverId } = mutation.payload;
  if (!senderId || !receiverId || (mutation.ownerUserId && mutation.ownerUserId !== senderId)) {
    throw new Error('chat_outbox_owner_mismatch');
  }
  const failed = Boolean(options?.failed);
  const messageRow = buildLegacyChatMessageRow(mutation, failed);
  const outboxRow = buildLegacyChatOutboxRow(mutation, failed);
  // The stable local ID also makes replay after an envelope write failure safe.
  await ChatRepository.enqueueMessageWithOutbox(senderId, receiverId, messageRow, outboxRow, {
    legacyEnvelope: options?.legacyEnvelope,
  });
};

export async function migrateLegacyChatSendMutationsToSQLiteOutbox(expectedOwnerUserId?: string) {
  const ownerUserId = expectedOwnerUserId ?? await getActiveQueueOwnerUserId();
  if (!ownerUserId) return { migrated: 0, purged: 0 };

  return withQueueStateLock(async () => {
    const [pendingQueue, failedQueue] = await Promise.all([
      readAllMutationQueue(),
      readAllFailedMutationQueue(),
    ]);
    const isOwnedChatSend = (
      item: OfflineMutation | FailedOfflineMutation,
    ): item is LegacyChatSendQueueMutation =>
      isLegacyChatSendMutation(item) &&
      item.payload.senderId === ownerUserId &&
      getStoredMutationOwner(item, null) === ownerUserId;
    const pending = pendingQueue.filter(isOwnedChatSend);
    const failed = failedQueue.filter((item): item is FailedOfflineMutation & LegacyChatSendQueueMutation =>
      isOwnedChatSend(item));
    const count = pending.length + failed.length;
    if (!count) return { migrated: 0, purged: 0 };

    for (const mutation of pending) {
      await persistLegacyChatSendMutationToSQLiteOutbox(mutation, { legacyEnvelope: true });
    }
    for (const mutation of failed) {
      await persistLegacyChatSendMutationToSQLiteOutbox(mutation, { failed: true, legacyEnvelope: true });
    }

    await Promise.all([
      writeOfflineEnvelopeStrict(
        OFFLINE_MUTATION_QUEUE_KEY,
        pendingQueue.filter((item) => !isOwnedChatSend(item)),
        { kind: 'mutation-queue' },
      ),
      writeOfflineEnvelopeStrict(
        OFFLINE_MUTATION_FAILED_KEY,
        failedQueue.filter((item) => !isOwnedChatSend(item)),
        { kind: 'mutation-failed' },
      ),
    ]);
    if (await getActiveQueueOwnerUserId() === ownerUserId) {
      emitQueueSize((await scopeQueueToOwner(pendingQueue, ownerUserId)).length - pending.length);
    }
    return { migrated: count, purged: count };
  });
}

export async function clearMomentMutationArtifacts(momentId: string) {
  if (!momentId) return;

  const shouldKeep = (item: OfflineMutation | FailedOfflineMutation) => {
    if (
      item.kind === 'moment_reaction_sync' ||
      item.kind === 'moment_comment_create' ||
      item.kind === 'moment_comment_update' ||
      item.kind === 'moment_comment_delete' ||
      item.kind === 'moment_comment_reaction_sync' ||
      item.kind === 'moment_delete'
    ) {
      return item.payload.momentId !== momentId;
    }
    if ((item.kind === 'moment_text_create' || item.kind === 'moment_media_create') && item.payload.tempId === momentId) {
      return false;
    }
    return true;
  };

  await replaceQueuePair((pending, failed) => ({
    pending: pending.filter(shouldKeep),
    failed: failed.filter(shouldKeep),
  }));
}

export async function clearMomentCommentMutationArtifacts(commentId: string) {
  if (!commentId) return;

  const shouldKeep = (item: OfflineMutation | FailedOfflineMutation) => {
    if (
      item.kind === 'moment_comment_create' &&
      item.payload.tempId === commentId
    ) {
      return false;
    }
    if (
      (item.kind === 'moment_comment_update' || item.kind === 'moment_comment_delete') &&
      item.payload.commentId === commentId
    ) {
      return false;
    }
    if (item.kind === 'moment_comment_reaction_sync' && item.payload.commentId === commentId) {
      return false;
    }
    return true;
  };

  await replaceQueuePair((pending, failed) => ({
    pending: pending.filter(shouldKeep),
    failed: failed.filter(shouldKeep),
  }));
}

export async function clearCirclePulseCommentMutationArtifacts(commentId: string) {
  if (!commentId) return;

  const shouldKeep = (item: OfflineMutation | FailedOfflineMutation) => {
    if (
      item.kind === 'circle_pulse_comment_create' &&
      item.payload.tempId === commentId
    ) {
      return false;
    }
    if (
      (item.kind === 'circle_pulse_comment_update' ||
        item.kind === 'circle_pulse_comment_delete' ||
        item.kind === 'circle_pulse_comment_reaction_sync' ||
        item.kind === 'circle_pulse_comment_pin_sync' ||
        item.kind === 'circle_pulse_comment_report_sync') &&
      item.payload.commentId === commentId
    ) {
      return false;
    }
    return true;
  };

  await replaceQueuePair((pending, failed) => ({
    pending: pending.filter(shouldKeep),
    failed: failed.filter(shouldKeep),
  }));
}

const remapMomentReferenceOnMutation = (
  mutation: OfflineMutation | FailedOfflineMutation,
  tempMomentId: string,
  realMomentId: string,
) => {
  if (mutation.kind === 'moment_reaction_sync' && mutation.payload.momentId === tempMomentId) {
    return {
      ...mutation,
      dedupeKey: buildMomentReactionSyncDedupeKey({
        ...mutation.payload,
        momentId: realMomentId,
      }),
      payload: {
        ...mutation.payload,
        momentId: realMomentId,
      },
    };
  }

  if (mutation.kind === 'moment_comment_create' && mutation.payload.momentId === tempMomentId) {
    return {
      ...mutation,
      payload: {
        ...mutation.payload,
        momentId: realMomentId,
      },
    };
  }

  if (
    (mutation.kind === 'moment_comment_update' || mutation.kind === 'moment_comment_delete') &&
    mutation.payload.momentId === tempMomentId
  ) {
    return {
      ...mutation,
      payload: {
        ...mutation.payload,
        momentId: realMomentId,
      },
    };
  }

  if (mutation.kind === 'moment_delete' && mutation.payload.momentId === tempMomentId) {
    return {
      ...mutation,
      dedupeKey: buildMomentDeleteDedupeKey({
        ...mutation.payload,
        momentId: realMomentId,
      }),
      payload: {
        ...mutation.payload,
        momentId: realMomentId,
      },
    };
  }

  return mutation;
};

async function remapMomentReferenceAcrossQueues(tempMomentId: string, realMomentId: string) {
  if (!tempMomentId || !realMomentId || tempMomentId === realMomentId) return;
  await replaceQueuePair((pending, failed) => ({
    pending: pending.map((mutation) =>
      remapMomentReferenceOnMutation(mutation, tempMomentId, realMomentId) as OfflineMutation,
    ),
    failed: failed.map((mutation) =>
      remapMomentReferenceOnMutation(mutation, tempMomentId, realMomentId) as FailedOfflineMutation,
    ),
  }));
}

const remapCommentReferenceOnMutation = (
  mutation: OfflineMutation | FailedOfflineMutation,
  tempCommentId: string,
  realCommentId: string,
) => {
  if (mutation.kind === 'moment_comment_create' && mutation.payload.tempId === tempCommentId) {
    return {
      ...mutation,
      dedupeKey: buildMomentCommentCreateDedupeKey({
        ...mutation.payload,
        tempId: realCommentId,
      }),
      payload: {
        ...mutation.payload,
        tempId: realCommentId,
      },
    };
  }

  if (mutation.kind === 'moment_comment_update' && mutation.payload.commentId === tempCommentId) {
    return {
      ...mutation,
      dedupeKey: buildMomentCommentUpdateDedupeKey({
        ...mutation.payload,
        commentId: realCommentId,
      }),
      payload: {
        ...mutation.payload,
        commentId: realCommentId,
      },
    };
  }

  if (mutation.kind === 'moment_comment_delete' && mutation.payload.commentId === tempCommentId) {
    return {
      ...mutation,
      dedupeKey: buildMomentCommentDeleteDedupeKey({
        ...mutation.payload,
        commentId: realCommentId,
      }),
      payload: {
        ...mutation.payload,
        commentId: realCommentId,
      },
    };
  }

  return mutation;
};

const remapCirclePulseCommentReferenceOnMutation = (
  mutation: OfflineMutation | FailedOfflineMutation,
  tempCommentId: string,
  realCommentId: string,
) => {
  if (mutation.kind === 'circle_pulse_comment_create' && mutation.payload.tempId === tempCommentId) {
    return {
      ...mutation,
      dedupeKey: buildCirclePulseCommentCreateDedupeKey({
        ...mutation.payload,
        tempId: realCommentId,
      }),
      payload: {
        ...mutation.payload,
        tempId: realCommentId,
      },
    };
  }

  if (mutation.kind === 'circle_pulse_comment_update' && mutation.payload.commentId === tempCommentId) {
    return {
      ...mutation,
      dedupeKey: buildCirclePulseCommentUpdateDedupeKey({
        ...mutation.payload,
        commentId: realCommentId,
      }),
      payload: {
        ...mutation.payload,
        commentId: realCommentId,
      },
    };
  }

  if (mutation.kind === 'circle_pulse_comment_delete' && mutation.payload.commentId === tempCommentId) {
    return {
      ...mutation,
      dedupeKey: buildCirclePulseCommentDeleteDedupeKey({
        ...mutation.payload,
        commentId: realCommentId,
      }),
      payload: {
        ...mutation.payload,
        commentId: realCommentId,
      },
    };
  }

  if (mutation.kind === 'circle_pulse_comment_reaction_sync' && mutation.payload.commentId === tempCommentId) {
    return {
      ...mutation,
      dedupeKey: buildCirclePulseCommentReactionSyncDedupeKey({
        ...mutation.payload,
        commentId: realCommentId,
      }),
      payload: {
        ...mutation.payload,
        commentId: realCommentId,
      },
    };
  }

  if (mutation.kind === 'circle_pulse_comment_pin_sync' && mutation.payload.commentId === tempCommentId) {
    return {
      ...mutation,
      dedupeKey: buildCirclePulseCommentPinSyncDedupeKey({
        ...mutation.payload,
        commentId: realCommentId,
      }),
      payload: {
        ...mutation.payload,
        commentId: realCommentId,
      },
    };
  }

  if (mutation.kind === 'circle_pulse_comment_report_sync' && mutation.payload.commentId === tempCommentId) {
    return {
      ...mutation,
      dedupeKey: buildCirclePulseCommentReportSyncDedupeKey({
        ...mutation.payload,
        commentId: realCommentId,
      }),
      payload: {
        ...mutation.payload,
        commentId: realCommentId,
      },
    };
  }

  return mutation;
};

async function remapCommentReferenceAcrossQueues(tempCommentId: string, realCommentId: string) {
  if (!tempCommentId || !realCommentId || tempCommentId === realCommentId) return;
  await replaceQueuePair((pending, failed) => ({
    pending: pending.map((mutation) =>
      remapCommentReferenceOnMutation(mutation, tempCommentId, realCommentId) as OfflineMutation,
    ),
    failed: failed.map((mutation) =>
      remapCommentReferenceOnMutation(mutation, tempCommentId, realCommentId) as FailedOfflineMutation,
    ),
  }));
}

async function remapCirclePulseCommentReferenceAcrossQueues(tempCommentId: string, realCommentId: string) {
  if (!tempCommentId || !realCommentId || tempCommentId === realCommentId) return;
  await replaceQueuePair((pending, failed) => ({
    pending: pending.map((mutation) =>
      remapCirclePulseCommentReferenceOnMutation(
        mutation,
        tempCommentId,
        realCommentId,
      ) as OfflineMutation,
    ),
    failed: failed.map((mutation) =>
      remapCirclePulseCommentReferenceOnMutation(
        mutation,
        tempCommentId,
        realCommentId,
      ) as FailedOfflineMutation,
    ),
  }));
}

async function replaceQueue(updater: (current: OfflineMutation[]) => OfflineMutation[], expectedOwnerUserId?: string) {
  const ownerUserId = expectedOwnerUserId ?? await getActiveQueueOwnerUserId();
  if (!ownerUserId) throw new Error('offline_queue_owner_unavailable');
  const ownerChanged = () => {
    if (expectedOwnerUserId) return [];
    throw new Error('offline_queue_owner_changed');
  };
  return withQueueStateLock(async () => {
    if (await getActiveQueueOwnerUserId() !== ownerUserId) return ownerChanged();
    const current = await scopeQueueToOwner(await readAllMutationQueue(), ownerUserId);
    if (await getActiveQueueOwnerUserId() !== ownerUserId) return ownerChanged();
    const next = updater(current);
    return await writeMutationQueue(next, ownerUserId) ? next : ownerChanged();
  });
}

async function reconcileTerminalMutationFailure(mutation: FailedOfflineMutation) {
  try {
    if (mutation.kind === 'moment_text_create' || mutation.kind === 'moment_media_create') {
      await Promise.all([
        removeOwnMomentSnapshot(mutation.payload.userId, mutation.payload.tempId),
        removeMomentFromFeedSnapshot(mutation.payload.userId, mutation.payload.tempId),
        mutation.kind === 'moment_media_create'
          ? removeStagedOfflineMomentUpload(mutation.payload.localUri)
          : Promise.resolve(),
      ]);
      return;
    }

    if (mutation.kind === 'moment_comment_create') {
      await removeMomentCommentSnapshot(
        mutation.payload.userId,
        mutation.payload.momentId,
        mutation.payload.tempId,
      );
      return;
    }

    if (mutation.kind === 'circle_pulse_comment_create') {
      await removeCirclePulseCommentSnapshot(
        mutation.payload.itemId,
        mutation.payload.actorProfileId,
        mutation.payload.tempId,
      );
    }
  } catch (error) {
    captureException(error, {
      area: 'offline_mutation_terminal_reconciliation',
      mutationKind: mutation.kind,
    });
  }
}

async function moveMutationToFailed(mutation: OfflineMutation, failureReason: string, expectedOwnerUserId: string) {
  const failedMutation: FailedOfflineMutation = {
    ...mutation,
    failedAt: Date.now(),
    failureReason,
  };
  const nextPending = await withQueueStateLock(async () => {
    if (await getActiveQueueOwnerUserId() !== expectedOwnerUserId) return null;
    const [pending, failed] = await Promise.all([
      readMutationQueue(),
      readFailedMutationQueue(),
    ]);
    const next = pending.filter((item) => item.id !== mutation.id);
    if (pending.some((item) => item.ownerUserId !== expectedOwnerUserId) ||
      failed.some((item) => item.ownerUserId !== expectedOwnerUserId)) return null;
    // Write the failed copy first: if ownership changes between these two
    // non-transactional envelopes, the original stays queued for recovery.
    if (!await writeFailedMutationQueue([...failed, failedMutation], expectedOwnerUserId)) return null;
    if (!await writeMutationQueue(next, expectedOwnerUserId)) return null;
    return next;
  });
  if (!nextPending || await getActiveQueueOwnerUserId() !== expectedOwnerUserId) return [];
  await reconcileTerminalMutationFailure(failedMutation);
  captureMessage('offline_mutation_terminal_failure', {
    mutationKind: mutation.kind,
    attempts: mutation.attempts,
    queueAgeMs: Math.max(0, Date.now() - mutation.createdAt),
  });
  emitMutationEvent({ type: 'failed', mutation: failedMutation });
  return nextPending;
}

async function canDrainNow() {
  try {
    const state = await fetchNetInfo();
    if (state.isConnected === false) return false;
    if (state.isInternetReachable === false) return false;
    return true;
  } catch {
    return true;
  }
}

async function processSwipeSync(payload: SwipeSyncPayload) {
  const { error: swipeError } = await supabase.from('swipes').upsert(
    [
      {
        swiper_id: payload.userId,
        target_id: payload.targetId,
        action: payload.action,
      },
    ],
    { onConflict: 'swiper_id,target_id' },
  );
  if (swipeError) {
    if (isDatingNotEligibleError(swipeError)) return;
    throw swipeError;
  }

  if (!payload.mirrorIntent) return;

  const { error: intentError } = await supabase.rpc('rpc_create_intent_request', {
    p_recipient_id: payload.targetId,
    p_type: 'like_with_note',
    p_message: payload.message ?? null,
    p_metadata: {
      source: 'swipe',
      swipe_action: payload.action.toLowerCase(),
    },
  });
  if (intentError) throw intentError;
}

async function processProfileImageReactionSync(payload: ProfileImageReactionSyncPayload) {
  if (!payload.emoji) {
    const { error } = await supabase
      .from('profile_image_reactions')
      .delete()
      .eq('profile_id', payload.profileId)
      .eq('image_url', payload.imageUrl)
      .eq('reactor_user_id', payload.reactorUserId);
    if (error) throw error;
    return;
  }

  const { error } = await supabase
    .from('profile_image_reactions')
    .upsert(
      {
        profile_id: payload.profileId,
        image_url: payload.imageUrl,
        reactor_user_id: payload.reactorUserId,
        emoji: payload.emoji,
      },
      { onConflict: 'profile_id,image_url,reactor_user_id' },
    );
  if (error) throw error;
}

async function processChatReactionSync(payload: ChatReactionSyncPayload) {
  const dispatch = getChatGenerationAdmission(payload.userId).phase === 'NORMAL'
    ? beginChatOutboxDispatch(payload.userId)
    : null;
  if (!dispatch) throw new Error('chat_legacy_reaction_held');
  if (!payload.emoji) {
    const { error } = await dispatch.client
      .from('message_reactions')
      .delete()
      .eq('message_id', payload.messageId)
      .eq('user_id', payload.userId);
    if (error) throw error;
    return;
  }

  const { error } = await dispatch.client.from('message_reactions').upsert(
    {
      message_id: payload.messageId,
      user_id: payload.userId,
      emoji: payload.emoji,
    },
    { onConflict: 'message_id,user_id' },
  );
  if (error) throw error;
}

async function processIntentRequestCreate(payload: IntentRequestCreatePayload) {
  const { error } = await supabase.rpc('rpc_create_intent_request', {
    p_recipient_id: payload.recipientId,
    p_type: payload.type,
    p_message: payload.message ?? null,
    p_suggested_time: payload.suggestedTime ?? null,
    p_suggested_place: payload.suggestedPlace ?? null,
    p_metadata: payload.metadata ?? {},
  });
  if (error && !isBenignIntentQueueError(error) && !isDatingNotEligibleError(error)) throw error;
}

async function processIntentRequestDecision(payload: IntentRequestDecisionPayload) {
  const { error } = await supabase.rpc('rpc_decide_intent_request', {
    p_request_id: payload.requestId,
    p_decision: payload.decision,
  });
  if (error) {
    if (isBenignIntentQueueError(error)) return;
    throw error;
  }

  if (payload.decision === 'accept' && payload.insertAcceptanceSystemMessages !== false) {
    const { error: systemError } = await supabase.rpc('rpc_insert_request_acceptance_system_messages', {
      p_request_id: payload.requestId,
    });
    if (systemError) throw systemError;
  }
}

async function processIntentRequestCancel(payload: IntentRequestCancelPayload) {
  const { error } = await supabase.rpc('rpc_cancel_intent_request', {
    p_request_id: payload.requestId,
  });
  if (error && !isBenignIntentQueueError(error)) throw error;
}

async function processProfileUpdate(payload: ProfileUpdatePayload) {
  const guardInvocation = prepareProfileGuardInvocation(payload.updates);
  const { data, error } = await supabase.functions.invoke(
    guardInvocation.functionName,
    {
      body: guardInvocation.body,
    },
  );
  if (error) throw error;
  if (data?.ok === false) {
    throw Object.assign(new Error('PROFILE_CONTENT_NOT_ALLOWED'), {
      code: data.code ?? 'PROFILE_CONTENT_NOT_ALLOWED',
    });
  }
}

async function processProfileInterestsUpdate(
  payload: ProfileInterestsUpdatePayload,
  fallbackOperationId: string,
) {
  await replaceProfileInterestsAtomic({
    profileId: payload.profileId,
    interests: payload.interests,
    clientOperationId: payload.clientOperationId ?? fallbackOperationId,
  });
}

async function uploadQueuedStorageObject(params: {
  bucket: string;
  localUri: string;
  filePath: string;
  contentType: string;
  upsert?: boolean;
}) {
  const { data: sessionData } = await supabase.auth.getSession();
  const accessToken = sessionData.session?.access_token;
  if (!accessToken) {
    throw new Error('unauthenticated_storage');
  }

  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || '';
  const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('missing_supabase_upload_config');
  }

  await ChatUploadTransport.upload({
    bucket: params.bucket,
    objectPath: params.filePath,
    localUri: params.localUri,
    fileName: params.filePath.split('/').pop() || 'upload.bin',
    contentType: params.contentType,
    accessToken,
    anonKey: supabaseAnonKey,
    supabaseUrl,
    upsert: params.upsert ?? false,
  });
}

async function uploadQueuedProfileVideo(userId: string, item: LocalProfileMediaUpload) {
  const filePath = `${userId}/profile-video-${Date.now()}-${item.fileName}`;
  await uploadQueuedStorageObject({
    bucket: 'profile-videos',
    localUri: item.localUri,
    filePath,
    contentType: item.contentType,
  });
  return filePath;
}

export async function syncProfileMediaNow(payload: ProfileMediaSyncPayload) {
  let publishedMedia: Awaited<ReturnType<typeof guardAndPublishProfileMediaV1_2>> | null = null;
  const imageItems = [payload.avatar, payload.hero, ...(payload.photoItems ?? [])]
    .filter((item): item is LocalProfileMediaUpload => Boolean(item?.localUri));
  if (imageItems.length > 0) {
    publishedMedia = await guardAndPublishProfileMediaV1_2({
      userId: payload.userId,
      avatarUrl: normalizeProfilePhotoUri(payload.avatar?.localUri ?? payload.avatarUrl) || null,
      heroImageUrl: normalizeProfilePhotoUri(payload.heroImageUrl) || null,
      photos: (payload.photos ?? [])
        .map((photo) => normalizeProfilePhotoUri(photo))
        .filter((photo): photo is string => Boolean(photo)),
      localItems: imageItems,
      clientRequestId: payload.clientRequestId
        || `profile-media-${Date.parse(payload.updatedAt) || Date.now()}`,
    });
  }

  const updates: Record<string, unknown> = {};
  if (payload.video?.localUri) {
    const nextPath = await uploadQueuedProfileVideo(payload.userId, payload.video);
    updates.profile_video = nextPath;
    if (payload.video.previousPath && !payload.video.previousPath.startsWith('http')) {
      try {
        await supabase.storage.from('profile-videos').remove([payload.video.previousPath]);
      } catch {
        // best effort cleanup
      }
    }
  }

  if (Object.keys(updates).length === 0) return publishedMedia;

  const { data, error } = await supabase.functions.invoke('profile-guard-update', {
    body: {
      updates,
      safety_contract_version: '1.2.0',
    },
  });
  if (error) throw error;
  if (data?.ok === false) {
    throw Object.assign(new Error(data.code ?? 'PROFILE_MEDIA_NOT_ALLOWED'), {
      code: data.code ?? 'PROFILE_MEDIA_NOT_ALLOWED',
    });
  }
  return publishedMedia;
}

async function processProfileMediaSync(payload: ProfileMediaSyncPayload) {
  await syncProfileMediaNow(payload);
}

async function processNotificationPrefsUpdate(payload: NotificationPrefsUpdatePayload) {
  const { error } = await supabase
    .from('notification_prefs')
    .upsert(
      {
        user_id: payload.userId,
        ...payload.prefs,
        updated_at: payload.updatedAt,
      },
      { onConflict: 'user_id' },
    );
  if (error) throw error;
}

async function processProfileGiftSend(payload: ProfileGiftSendPayload, operationId: string) {
  const rpcPayload = {
    p_recipient_profile_id: payload.recipientProfileId,
    p_gift_type: payload.giftType,
    p_include_sandbox_preview: Boolean(payload.includeSandboxPreview),
  };
  let { error } = await supabase.rpc('rpc_send_profile_gift_v2' as any, {
    p_client_operation_id: payload.clientNonce || operationId,
    ...rpcPayload,
  });
  if (error && isMissingIdempotentRpc(error)) {
    ({ error } = await supabase.rpc('rpc_send_profile_gift' as any, rpcPayload));
  }
  if (error) throw error;
}

async function processProfileGiftReveal(payload: ProfileGiftRevealPayload) {
  const { error } = await supabase.rpc('rpc_reveal_profile_gift' as any, {
    p_gift_id: payload.giftId,
  });
  if (error) throw error;
}

async function processProfileGiftArchive(payload: ProfileGiftArchivePayload) {
  const { error } = await supabase.rpc('rpc_archive_profile_gift' as any, {
    p_gift_id: payload.giftId,
  });
  if (error) throw error;
}

async function processProfileBoostCreate(payload: ProfileBoostCreatePayload, operationId: string) {
  await createProfileBoostV2({
    boostType: payload.boostType,
    audienceMode: payload.audienceMode,
    focusMode: payload.focusMode,
    metadata: payload.metadata ?? {},
    clientOperationId: payload.clientOperationId ?? operationId,
  });
}

async function processMomentTextCreate(payload: MomentTextCreatePayload) {
  const result = await createTextMomentStrict({
    userId: payload.userId,
    type: 'text',
    textBody: payload.textBody,
    caption: payload.caption ?? null,
    visibility: payload.visibility ?? 'matches',
    metadata: (payload.metadata as MomentMetadata | null | undefined) ?? {},
    clientOperationId: payload.clientOperationId ?? null,
  });

  await Promise.all([
    replaceOwnMomentSnapshot(payload.userId, payload.tempId, {
      id: result.momentId,
      userId: payload.userId,
      type: 'text',
      textBody: payload.textBody,
      caption: payload.caption ?? null,
      metadata: payload.metadata ?? null,
      visibility: payload.visibility ?? 'matches',
      createdAt: payload.createdAt,
      expiresAt: payload.expiresAt,
    }),
    replaceMomentInFeedSnapshot(payload.userId, payload.tempId, {
      id: result.momentId,
      userId: payload.userId,
      type: 'text',
      textBody: payload.textBody,
      caption: payload.caption ?? null,
      metadata: payload.metadata ?? null,
      visibility: payload.visibility ?? 'matches',
      createdAt: payload.createdAt,
      expiresAt: payload.expiresAt,
    }),
    moveMomentCommentsSnapshot(payload.userId, payload.tempId, result.momentId),
    moveMomentReactorsSnapshot(payload.userId, payload.tempId, result.momentId),
    remapMomentReferenceAcrossQueues(payload.tempId, result.momentId),
  ]);
}

async function processMomentMediaCreate(payload: MomentMediaCreatePayload) {
  const result = await createMomentFromMediaStrict({
    userId: payload.userId,
    type: payload.type,
    uri: payload.localUri,
    caption: payload.caption ?? null,
    visibility: payload.visibility ?? 'matches',
    metadata: (payload.metadata as MomentMetadata | null | undefined) ?? {},
    clientOperationId: payload.clientOperationId ?? null,
    momentId: payload.serverMomentId ?? null,
  });

  await Promise.all([
    replaceOwnMomentSnapshot(payload.userId, payload.tempId, {
      id: result.momentId,
      userId: payload.userId,
      type: payload.type,
      mediaUrl: result.mediaPath,
      caption: payload.caption ?? null,
      metadata: payload.metadata ?? null,
      visibility: payload.visibility ?? 'matches',
      createdAt: payload.createdAt,
      expiresAt: payload.expiresAt,
    }),
    replaceMomentInFeedSnapshot(payload.userId, payload.tempId, {
      id: result.momentId,
      userId: payload.userId,
      type: payload.type,
      mediaUrl: result.mediaPath,
      caption: payload.caption ?? null,
      metadata: payload.metadata ?? null,
      visibility: payload.visibility ?? 'matches',
      createdAt: payload.createdAt,
      expiresAt: payload.expiresAt,
    }),
    moveMomentCommentsSnapshot(payload.userId, payload.tempId, result.momentId),
    moveMomentReactorsSnapshot(payload.userId, payload.tempId, result.momentId),
    remapMomentReferenceAcrossQueues(payload.tempId, result.momentId),
  ]);

  await removeStagedOfflineMomentUpload(payload.localUri);
}

async function processMomentDelete(payload: MomentDeletePayload) {
  if (isOfflineMomentId(payload.momentId)) {
    return;
  }
  await deleteMomentStrict({
    momentId: payload.momentId,
    mediaPath: payload.mediaPath ?? null,
  });
}

async function processMomentReactionSync(payload: MomentReactionSyncPayload) {
  const { data, error } = await supabase.rpc('rpc_sync_moment_reaction', {
    p_moment_id: payload.momentId,
    p_emoji: payload.emoji,
  });
  if (error) throw error;
  // A false return means the Moment is no longer actionable for this user.
  // Treat that as a benign stale-target outcome during replay.
  if (data === false) return;
}

async function processMomentCommentCreate(
  payload: MomentCommentCreatePayload,
  fallbackOperationId: string,
) {
  const rpcPayload = {
    p_moment_id: payload.momentId,
    p_body: payload.body,
    p_parent_comment_id: payload.parentCommentId ?? null,
  };
  let { data, error } = await supabase.rpc('rpc_create_moment_comment_v2' as any, {
    p_client_operation_id: payload.clientOperationId ?? fallbackOperationId,
    ...rpcPayload,
  });
  if (error && isMissingIdempotentRpc(error)) {
    ({ data, error } = await supabase.rpc('rpc_create_moment_comment', rpcPayload));
  }
  if (error) throw error;
  // A null return means the Moment is no longer actionable for this user.
  // Treat that as a benign stale-target outcome during replay.
  if (!data) return;
  await Promise.all([
    replaceMomentCommentSnapshotId(payload.userId, payload.momentId, payload.tempId, data),
    remapCommentReferenceAcrossQueues(payload.tempId, data.id),
  ]);
}

async function processMomentCommentUpdate(payload: MomentCommentUpdatePayload) {
  const { data, error } = await supabase.rpc('rpc_update_moment_comment', {
    p_comment_id: payload.commentId,
    p_body: payload.body,
  });
  if (error) throw error;
  if (!data) return;
  await upsertMomentCommentSnapshot(payload.userId, payload.momentId, data);
}

async function processMomentCommentDelete(payload: MomentCommentDeletePayload) {
  const { data, error } = await supabase.rpc('rpc_delete_moment_comment', {
    p_comment_id: payload.commentId,
  });
  if (error) throw error;
  if (data === false) {
    await clearMomentCommentMutationArtifacts(payload.commentId);
    return;
  }
  await Promise.all([
    removeMomentCommentSnapshot(payload.userId, payload.momentId, payload.commentId),
    clearMomentCommentMutationArtifacts(payload.commentId),
  ]);
}

async function processMomentCommentReactionSync(payload: MomentCommentReactionSyncPayload) {
  const { data, error } = await supabase.rpc('rpc_sync_moment_comment_reaction', {
    p_comment_id: payload.commentId,
    p_reaction: payload.reaction,
  });
  if (error) throw error;
  if (data === false) {
    await clearMomentCommentMutationArtifacts(payload.commentId);
  }
}

async function processCirclePulseCommentCreate(
  payload: CirclePulseCommentCreatePayload,
  fallbackOperationId: string,
) {
  const comment = await createCirclePulseComment(
    payload.itemId,
    payload.actorProfileId,
    payload.body,
    payload.parentCommentId ?? null,
    payload.clientOperationId ?? fallbackOperationId,
  );
  await Promise.all([
    replaceCirclePulseCommentSnapshotId(payload.itemId, payload.actorProfileId, payload.tempId, comment),
    remapCirclePulseCommentReferenceAcrossQueues(payload.tempId, comment.id),
  ]);
}

async function processCirclePulseCommentUpdate(payload: CirclePulseCommentUpdatePayload) {
  const comment = await updateCirclePulseComment(
    payload.commentId,
    payload.actorProfileId,
    payload.body,
  );
  await upsertCirclePulseCommentSnapshot(payload.itemId, payload.actorProfileId, comment);
}

async function processCirclePulseCommentDelete(payload: CirclePulseCommentDeletePayload) {
  await deleteCirclePulseComment(payload.commentId, payload.actorProfileId);
  await Promise.all([
    removeCirclePulseCommentSnapshot(payload.itemId, payload.actorProfileId, payload.commentId),
    clearCirclePulseCommentMutationArtifacts(payload.commentId),
  ]);
}

async function processCirclePulseCommentReactionSync(payload: CirclePulseCommentReactionSyncPayload) {
  const snapshot = await fetchCirclePulseCommentSnapshot(payload.commentId);
  const currentReaction = snapshot.myReaction ?? null;
  const desiredReaction = payload.reaction ?? null;

  if (currentReaction === desiredReaction) {
    await upsertCirclePulseCommentSnapshot(payload.itemId, payload.actorProfileId, snapshot);
    return;
  }

  const reactionToToggle = desiredReaction ?? currentReaction;
  if (!reactionToToggle) return;

  await toggleCirclePulseCommentReaction(
    payload.commentId,
    payload.actorProfileId,
    reactionToToggle,
  );

  const refreshed = await fetchCirclePulseCommentSnapshot(payload.commentId);
  await upsertCirclePulseCommentSnapshot(payload.itemId, payload.actorProfileId, refreshed);
}

async function processCirclePulseCommentPinSync(payload: CirclePulseCommentPinSyncPayload) {
  const snapshotState = await readCirclePulseCommentsSnapshotState(payload.itemId, payload.actorProfileId);
  const previousPinnedIds = (snapshotState.data ?? [])
    .filter((comment) => comment.id !== payload.commentId && !!comment.pinnedAt)
    .map((comment) => comment.id);

  await pinCirclePulseComment(
    payload.commentId,
    payload.actorProfileId,
    payload.pinned,
  );

  const refreshed = await fetchCirclePulseCommentSnapshot(payload.commentId);
  await upsertCirclePulseCommentSnapshot(payload.itemId, payload.actorProfileId, refreshed);

  if (payload.pinned) {
    await Promise.all(
      previousPinnedIds.map(async (commentId) => {
        try {
          const comment = await fetchCirclePulseCommentSnapshot(commentId);
          await upsertCirclePulseCommentSnapshot(payload.itemId, payload.actorProfileId, comment);
        } catch {
          // If the comment cannot be refreshed, keep the local copy and only clear its pinned state.
          const current = (await readCirclePulseCommentsSnapshotState(payload.itemId, payload.actorProfileId)).data ?? [];
          const fallback = current.find((entry) => entry.id === commentId);
          if (fallback) {
            await upsertCirclePulseCommentSnapshot(payload.itemId, payload.actorProfileId, {
              ...fallback,
              pinnedAt: null,
            });
          } else {
            await removeCirclePulseCommentSnapshot(payload.itemId, payload.actorProfileId, commentId);
          }
        }
      }),
    );
  }
}

async function processCirclePulseCommentReportSync(payload: CirclePulseCommentReportSyncPayload) {
  await reportCirclePulseComment(payload.commentId, payload.actorProfileId);
  const refreshed = await fetchCirclePulseCommentSnapshot(payload.commentId);
  await upsertCirclePulseCommentSnapshot(payload.itemId, payload.actorProfileId, refreshed);
}

async function processMutation(mutation: OfflineMutation) {
  switch (mutation.kind) {
    case 'swipe_sync':
      await processSwipeSync(mutation.payload);
      return;
    case 'profile_image_reaction_sync':
      await processProfileImageReactionSync(mutation.payload);
      return;
    case 'chat_text_send':
      await persistLegacyChatSendMutationToSQLiteOutbox(mutation, { legacyEnvelope: true });
      return;
    case 'chat_reaction_sync':
      await processChatReactionSync(mutation.payload);
      return;
    case 'chat_media_send':
      await persistLegacyChatSendMutationToSQLiteOutbox(mutation, { legacyEnvelope: true });
      return;
    case 'chat_voice_send':
      await persistLegacyChatSendMutationToSQLiteOutbox(mutation, { legacyEnvelope: true });
      return;
    case 'intent_request_create':
      await processIntentRequestCreate(mutation.payload);
      return;
    case 'intent_request_decision':
      await processIntentRequestDecision(mutation.payload);
      return;
    case 'intent_request_cancel':
      await processIntentRequestCancel(mutation.payload);
      return;
    case 'profile_update':
      await processProfileUpdate(mutation.payload);
      return;
    case 'profile_interests_update':
      await processProfileInterestsUpdate(mutation.payload, mutation.id);
      return;
    case 'profile_media_sync':
      await processProfileMediaSync(mutation.payload);
      return;
    case 'notification_prefs_update':
      await processNotificationPrefsUpdate(mutation.payload);
      return;
    case 'profile_gift_send':
      await processProfileGiftSend(mutation.payload, mutation.id);
      return;
    case 'profile_gift_reveal':
      await processProfileGiftReveal(mutation.payload);
      return;
    case 'profile_gift_archive':
      await processProfileGiftArchive(mutation.payload);
      return;
    case 'profile_boost_create':
      await processProfileBoostCreate(mutation.payload, mutation.id);
      return;
    case 'moment_text_create':
      await processMomentTextCreate(mutation.payload);
      return;
    case 'moment_media_create':
      await processMomentMediaCreate(mutation.payload);
      return;
    case 'moment_delete':
      await processMomentDelete(mutation.payload);
      return;
    case 'moment_reaction_sync':
      await processMomentReactionSync(mutation.payload);
      return;
    case 'moment_comment_create':
      await processMomentCommentCreate(mutation.payload, mutation.id);
      return;
    case 'moment_comment_update':
      await processMomentCommentUpdate(mutation.payload);
      return;
    case 'moment_comment_delete':
      await processMomentCommentDelete(mutation.payload);
      return;
    case 'moment_comment_reaction_sync':
      await processMomentCommentReactionSync(mutation.payload);
      return;
    case 'circle_pulse_comment_create':
      await processCirclePulseCommentCreate(mutation.payload, mutation.id);
      return;
    case 'circle_pulse_comment_update':
      await processCirclePulseCommentUpdate(mutation.payload);
      return;
    case 'circle_pulse_comment_delete':
      await processCirclePulseCommentDelete(mutation.payload);
      return;
    case 'circle_pulse_comment_reaction_sync':
      await processCirclePulseCommentReactionSync(mutation.payload);
      return;
    case 'circle_pulse_comment_pin_sync':
      await processCirclePulseCommentPinSync(mutation.payload);
      return;
    case 'circle_pulse_comment_report_sync':
      await processCirclePulseCommentReportSync(mutation.payload);
      return;
    default:
      return;
  }
}

export async function enqueueSwipeSyncMutation(payload: SwipeSyncPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildSwipeDedupeKey(payload),
    kind: 'swipe_sync',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
}

export async function enqueueProfileImageReactionSyncMutation(payload: ProfileImageReactionSyncPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildProfileImageReactionDedupeKey(payload),
    kind: 'profile_image_reaction_sync',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
}

export async function enqueueChatTextSendMutation(payload: ChatTextSendPayload) {
  const clientMessageId = payload.clientMessageId || createChatClientMessageId('text');
  const mutation: OfflineMutation = {
    id: clientMessageId,
    dedupeKey: `chat_text_send:${payload.senderId}:${payload.receiverId}:${clientMessageId}`,
    kind: 'chat_text_send',
    createdAt: Date.now(),
    attempts: 0,
    payload: { ...payload, clientMessageId },
  };

  await persistLegacyChatSendMutationToSQLiteOutbox(mutation);
}

export async function enqueueChatReactionSyncMutation(payload: ChatReactionSyncPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildChatReactionDedupeKey(payload),
    kind: 'chat_reaction_sync',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
}

export async function enqueueChatMediaSendMutation(payload: ChatMediaSendPayload) {
  const clientMessageId = payload.clientMessageId || createChatClientMessageId(payload.mediaType);
  const mutation: OfflineMutation = {
    id: clientMessageId,
    dedupeKey: `chat_media_send:${payload.senderId}:${payload.receiverId}:${clientMessageId}`,
    kind: 'chat_media_send',
    createdAt: Date.now(),
    attempts: 0,
    payload: { ...payload, clientMessageId },
  };

  await persistLegacyChatSendMutationToSQLiteOutbox(mutation);
}

export async function enqueueChatVoiceSendMutation(payload: ChatVoiceSendPayload) {
  const clientMessageId = payload.clientMessageId || createChatClientMessageId('voice');
  const mutation: OfflineMutation = {
    id: clientMessageId,
    dedupeKey: `chat_voice_send:${payload.senderId}:${payload.receiverId}:${clientMessageId}`,
    kind: 'chat_voice_send',
    createdAt: Date.now(),
    attempts: 0,
    payload: { ...payload, clientMessageId },
  };

  await persistLegacyChatSendMutationToSQLiteOutbox(mutation);
}

export async function enqueueIntentRequestCreateMutation(payload: IntentRequestCreatePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildIntentRequestCreateDedupeKey(payload),
    kind: 'intent_request_create',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => [...current, mutation]);
  emitMutationEvent({ type: 'queued', mutation });
  return mutation;
}

export async function enqueueIntentRequestDecisionMutation(payload: IntentRequestDecisionPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildIntentRequestDecisionDedupeKey(payload),
    kind: 'intent_request_decision',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
  return mutation;
}

export async function enqueueIntentRequestCancelMutation(payload: IntentRequestCancelPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildIntentRequestCancelDedupeKey(payload),
    kind: 'intent_request_cancel',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
  return mutation;
}

export async function enqueueProfileUpdateMutation(payload: ProfileUpdatePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildProfileUpdateDedupeKey(payload),
    kind: 'profile_update',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueProfileInterestsUpdateMutation(payload: ProfileInterestsUpdatePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildProfileInterestsUpdateDedupeKey(payload),
    kind: 'profile_interests_update',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueProfileMediaSyncMutation(payload: ProfileMediaSyncPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildProfileMediaSyncDedupeKey(payload),
    kind: 'profile_media_sync',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueNotificationPrefsUpdateMutation(payload: NotificationPrefsUpdatePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildNotificationPrefsUpdateDedupeKey(payload),
    kind: 'notification_prefs_update',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueProfileGiftSendMutation(payload: ProfileGiftSendPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildProfileGiftSendDedupeKey(payload),
    kind: 'profile_gift_send',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => [...current, mutation]);
  emitMutationEvent({ type: 'queued', mutation });
  return mutation;
}

export async function enqueueProfileGiftRevealMutation(payload: ProfileGiftRevealPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildProfileGiftRevealDedupeKey(payload),
    kind: 'profile_gift_reveal',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
  return mutation;
}

export async function enqueueProfileGiftArchiveMutation(payload: ProfileGiftArchivePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildProfileGiftArchiveDedupeKey(payload),
    kind: 'profile_gift_archive',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
  return mutation;
}

export async function enqueueProfileBoostCreateMutation(payload: ProfileBoostCreatePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildProfileBoostCreateDedupeKey(payload),
    kind: 'profile_boost_create',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
  return mutation;
}

export async function enqueueMomentTextCreateMutation(payload: MomentTextCreatePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildMomentTextCreateDedupeKey(payload),
    kind: 'moment_text_create',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => [...current, mutation]);
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueMomentMediaCreateMutation(payload: MomentMediaCreatePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildMomentMediaCreateDedupeKey(payload),
    kind: 'moment_media_create',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => [...current, mutation]);
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueMomentDeleteMutation(payload: MomentDeletePayload) {
  let collapsedQueuedCreate: OfflineMutation | null = null;

  await replaceQueue((current) => {
    if (isOfflineMomentId(payload.momentId)) {
      const next = current.filter((item) => {
        const isMatchingCreate =
          (item.kind === 'moment_text_create' || item.kind === 'moment_media_create') &&
          item.payload.tempId === payload.momentId;
        const isMatchingInteraction =
          (
            item.kind === 'moment_reaction_sync' ||
            item.kind === 'moment_comment_create' ||
            item.kind === 'moment_comment_update' ||
            item.kind === 'moment_comment_delete'
          ) &&
          item.payload.momentId === payload.momentId;
        if (isMatchingCreate) {
          collapsedQueuedCreate = item;
          return false;
        }
        if (isMatchingInteraction) {
          return false;
        }
        return true;
      });
      return next;
    }

    const mutation: OfflineMutation = {
      id: buildOfflineMutationId(),
      dedupeKey: buildMomentDeleteDedupeKey(payload),
      kind: 'moment_delete',
      createdAt: Date.now(),
      attempts: 0,
      payload,
    };
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    filtered.push(mutation);
    emitMutationEvent({ type: 'queued', mutation });
    return filtered;
  });

  if (collapsedQueuedCreate?.kind === 'moment_media_create') {
    await removeStagedOfflineMomentUpload(collapsedQueuedCreate.payload.localUri);
  }

  await clearMomentMutationArtifacts(payload.momentId);
}

export async function enqueueMomentReactionSyncMutation(payload: MomentReactionSyncPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildMomentReactionSyncDedupeKey(payload),
    kind: 'moment_reaction_sync',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueMomentCommentCreateMutation(payload: MomentCommentCreatePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildMomentCommentCreateDedupeKey(payload),
    kind: 'moment_comment_create',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => [...current, mutation]);
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueMomentCommentUpdateMutation(payload: MomentCommentUpdatePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildMomentCommentUpdateDedupeKey(payload),
    kind: 'moment_comment_update',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueMomentCommentDeleteMutation(payload: MomentCommentDeletePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildMomentCommentDeleteDedupeKey(payload),
    kind: 'moment_comment_delete',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter(
      (item) =>
        item.dedupeKey !== mutation.dedupeKey &&
        !(
          item.kind === 'moment_comment_update' &&
          item.payload.commentId === payload.commentId
        ) &&
        !(
          item.kind === 'moment_comment_reaction_sync' &&
          item.payload.commentId === payload.commentId
        ),
    );
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueMomentCommentReactionSyncMutation(payload: MomentCommentReactionSyncPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildMomentCommentReactionSyncDedupeKey(payload),
    kind: 'moment_comment_reaction_sync',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function replacePendingMomentCommentCreateBody(commentId: string, body: string) {
  const apply = <T extends OfflineMutation | FailedOfflineMutation>(mutation: T): T =>
    mutation.kind === 'moment_comment_create' && mutation.payload.tempId === commentId
      ? ({
          ...mutation,
          payload: {
            ...mutation.payload,
            body,
          },
        } as T)
      : mutation;

  await replaceQueuePair((pending, failed) => ({
    pending: pending.map((mutation) => apply(mutation)),
    failed: failed.map((mutation) => apply(mutation)),
  }));
}

export async function removePendingMomentCommentCreateMutation(commentId: string) {
  const shouldKeep = (mutation: OfflineMutation | FailedOfflineMutation) =>
    !(mutation.kind === 'moment_comment_create' && mutation.payload.tempId === commentId);

  await replaceQueuePair((pending, failed) => ({
    pending: pending.filter(shouldKeep),
    failed: failed.filter(shouldKeep),
  }));
}

export async function enqueueCirclePulseCommentCreateMutation(payload: CirclePulseCommentCreatePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildCirclePulseCommentCreateDedupeKey(payload),
    kind: 'circle_pulse_comment_create',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => [...current, mutation]);
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueCirclePulseCommentUpdateMutation(payload: CirclePulseCommentUpdatePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildCirclePulseCommentUpdateDedupeKey(payload),
    kind: 'circle_pulse_comment_update',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueCirclePulseCommentDeleteMutation(payload: CirclePulseCommentDeletePayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildCirclePulseCommentDeleteDedupeKey(payload),
    kind: 'circle_pulse_comment_delete',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter(
      (item) =>
        item.dedupeKey !== mutation.dedupeKey &&
        !(
          (item.kind === 'circle_pulse_comment_update' ||
            item.kind === 'circle_pulse_comment_reaction_sync' ||
            item.kind === 'circle_pulse_comment_pin_sync' ||
            item.kind === 'circle_pulse_comment_report_sync') &&
          item.payload.commentId === payload.commentId
        ),
    );
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueCirclePulseCommentReactionSyncMutation(payload: CirclePulseCommentReactionSyncPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildCirclePulseCommentReactionSyncDedupeKey(payload),
    kind: 'circle_pulse_comment_reaction_sync',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueCirclePulseCommentPinSyncMutation(payload: CirclePulseCommentPinSyncPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildCirclePulseCommentPinSyncDedupeKey(payload),
    kind: 'circle_pulse_comment_pin_sync',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function enqueueCirclePulseCommentReportSyncMutation(payload: CirclePulseCommentReportSyncPayload) {
  const mutation: OfflineMutation = {
    id: buildOfflineMutationId(),
    dedupeKey: buildCirclePulseCommentReportSyncDedupeKey(payload),
    kind: 'circle_pulse_comment_report_sync',
    createdAt: Date.now(),
    attempts: 0,
    payload,
  };

  await replaceQueue((current) => {
    const filtered = current.filter((item) => item.dedupeKey !== mutation.dedupeKey);
    return [...filtered, mutation];
  });
  emitMutationEvent({ type: 'queued', mutation });
}

export async function replacePendingCirclePulseCommentCreateBody(commentId: string, body: string) {
  const apply = <T extends OfflineMutation | FailedOfflineMutation>(mutation: T): T =>
    mutation.kind === 'circle_pulse_comment_create' && mutation.payload.tempId === commentId
      ? ({
          ...mutation,
          payload: {
            ...mutation.payload,
            body,
          },
        } as T)
      : mutation;

  await replaceQueuePair((pending, failed) => ({
    pending: pending.map((mutation) => apply(mutation)),
    failed: failed.map((mutation) => apply(mutation)),
  }));
}

export async function removePendingCirclePulseCommentCreateMutation(commentId: string) {
  const shouldKeep = (mutation: OfflineMutation | FailedOfflineMutation) =>
    !(mutation.kind === 'circle_pulse_comment_create' && mutation.payload.tempId === commentId);

  await replaceQueuePair((pending, failed) => ({
    pending: pending.filter(shouldKeep),
    failed: failed.filter(shouldKeep),
  }));
}

export async function hasPendingSwipeSyncMutation(
  userId: string,
  targetId: string,
  actions?: SwipeSyncPayload['action'][],
) {
  const queue = await readMutationQueue();
  return queue.some((item) => {
    if (item.kind !== 'swipe_sync') return false;
    if (item.payload.userId !== userId || item.payload.targetId !== targetId) return false;
    if (!actions?.length) return true;
    return actions.includes(item.payload.action);
  });
}

export async function getPendingProfileImageReactionMap(profileId: string, reactorUserId?: string | null) {
  const queue = await readMutationQueue();
  const next: Record<string, string | null> = {};

  queue.forEach((item) => {
    if (item.kind !== 'profile_image_reaction_sync') return;
    if (item.payload.profileId !== profileId) return;
    if (reactorUserId && item.payload.reactorUserId !== reactorUserId) return;
    next[item.payload.imageUrl] = item.payload.emoji;
  });

  return next;
}

export async function getPendingProfileMediaSyncMutation(userId: string) {
  const queue = await readMutationQueue();
  for (let index = queue.length - 1; index >= 0; index -= 1) {
    const item = queue[index];
    if (item?.kind === 'profile_media_sync' && item.payload.userId === userId) {
      return item;
    }
  }
  return null;
}

export async function getPendingOfflineMutationCount() {
  const queue = await readMutationQueue();
  return queue.length;
}

export async function getOfflineMutationQueueSnapshot() {
  const { pending, failed } = await pruneStaleQueuedMutationsFromQueues();
  const now = Date.now();
  return {
    pendingCount: pending.length,
    failedCount: failed.length,
    readyCount: pending.filter((item) => !item.nextAttemptAt || item.nextAttemptAt <= now).length,
    nextAttemptAt:
      pending
        .map((item) => item.nextAttemptAt)
        .filter((value): value is number => typeof value === 'number' && value > now)
        .sort((a, b) => a - b)[0] ?? null,
    pending,
    failed,
  };
}

export async function getIntentOfflineMutationSnapshot() {
  const { pending, failed } = await getOfflineMutationQueueSnapshot();
  return {
    pending: pending.filter((item) =>
      item.kind === 'intent_request_create' ||
      item.kind === 'intent_request_decision' ||
      item.kind === 'intent_request_cancel',
    ),
    failed: failed.filter((item) =>
      item.kind === 'intent_request_create' ||
      item.kind === 'intent_request_decision' ||
      item.kind === 'intent_request_cancel',
    ),
  };
}

export async function getMomentOfflineMutationSnapshot() {
  const { pending, failed } = await getOfflineMutationQueueSnapshot();
  return {
    pending: pending.filter((item) =>
      !isExpiredMomentCreateMutation(item) &&
      (
        item.kind === 'moment_text_create' ||
        item.kind === 'moment_media_create' ||
        item.kind === 'moment_delete' ||
        item.kind === 'moment_reaction_sync' ||
        item.kind === 'moment_comment_create' ||
        item.kind === 'moment_comment_update' ||
        item.kind === 'moment_comment_delete' ||
        item.kind === 'moment_comment_reaction_sync'
      ),
    ),
    failed: failed.filter((item) =>
      !isExpiredMomentCreateMutation(item) &&
      (
        item.kind === 'moment_text_create' ||
        item.kind === 'moment_media_create' ||
        item.kind === 'moment_delete' ||
        item.kind === 'moment_reaction_sync' ||
        item.kind === 'moment_comment_create' ||
        item.kind === 'moment_comment_update' ||
        item.kind === 'moment_comment_delete' ||
        item.kind === 'moment_comment_reaction_sync'
      ),
    ),
  };
}

export async function getBoostOfflineMutationSnapshot(profileId?: string) {
  const { pending, failed } = await getOfflineMutationQueueSnapshot();
  const matchesProfile = (
    item:
      | Extract<OfflineMutation, { kind: 'profile_boost_create' }>
      | Extract<FailedOfflineMutation, { kind: 'profile_boost_create' }>,
  ) => !profileId || item.payload.ownerProfileId === profileId;

  return {
    pending: pending.filter(
      (item): item is Extract<OfflineMutation, { kind: 'profile_boost_create' }> =>
        item.kind === 'profile_boost_create' && matchesProfile(item),
    ),
    failed: failed.filter(
      (item): item is Extract<FailedOfflineMutation, { kind: 'profile_boost_create' }> =>
        item.kind === 'profile_boost_create' && matchesProfile(item),
    ),
  };
}

export async function retryFailedOfflineMutation(mutationId: string) {
  const retriedMutation = await withQueueStateLock(async () => {
    const [pendingQueue, failedQueue] = await Promise.all([
      readMutationQueue(),
      readFailedMutationQueue(),
    ]);
    const target = failedQueue.find((item) => item.id === mutationId);
    if (!target) return null;

    const { failedAt: _failedAt, failureReason: _failureReason, ...baseMutation } = target;
    const retried: OfflineMutation = {
      ...baseMutation,
      attempts: 0,
      lastAttemptAt: null,
      nextAttemptAt: null,
      lastError: null,
    };
    await Promise.all([
      writeMutationQueue([...pendingQueue, retried]),
      writeFailedMutationQueue(failedQueue.filter((item) => item.id !== mutationId)),
    ]);
    return retried;
  });
  if (!retriedMutation) return false;
  emitMutationEvent({ type: 'queued', mutation: retriedMutation });
  void drainOfflineMutationQueue();
  return true;
}

export async function retryFailedOfflineMutations(filter?: (mutation: FailedOfflineMutation) => boolean) {
  const retriedMutations = await withQueueStateLock(async () => {
    const [pendingQueue, failedQueue] = await Promise.all([
      readMutationQueue(),
      readFailedMutationQueue(),
    ]);
    const selected = failedQueue.filter((mutation) => (filter ? filter(mutation) : true));
    if (selected.length === 0) return [];

    const retried: OfflineMutation[] = selected.map((target) => {
      const { failedAt: _failedAt, failureReason: _failureReason, ...baseMutation } = target;
      return {
        ...baseMutation,
        attempts: 0,
        lastAttemptAt: null,
        nextAttemptAt: null,
        lastError: null,
      };
    });
    const selectedIds = new Set(selected.map((mutation) => mutation.id));
    await Promise.all([
      writeMutationQueue([...pendingQueue, ...retried]),
      writeFailedMutationQueue(failedQueue.filter((mutation) => !selectedIds.has(mutation.id))),
    ]);
    return retried;
  });
  if (retriedMutations.length === 0) return 0;
  retriedMutations.forEach((mutation) => emitMutationEvent({ type: 'queued', mutation }));
  void drainOfflineMutationQueue();
  return retriedMutations.length;
}

const hasEarlierMutationDependency = (
  mutation: OfflineMutation,
  earlierMutations: OfflineMutation[],
) => {
  const hasMomentCreate = (momentId: string) =>
    earlierMutations.some(
      (item) => isMomentCreateMutation(item) && item.payload.tempId === momentId,
    );
  const hasMomentCommentCreate = (commentId: string) =>
    earlierMutations.some(
      (item) =>
        item.kind === 'moment_comment_create' && item.payload.tempId === commentId,
    );
  const hasCircleCommentCreate = (commentId: string) =>
    earlierMutations.some(
      (item) =>
        item.kind === 'circle_pulse_comment_create' && item.payload.tempId === commentId,
    );

  if (
    (isMomentInteractionMutation(mutation) || isMomentDeleteMutation(mutation)) &&
    isOfflineMomentId(mutation.payload.momentId) &&
    hasMomentCreate(mutation.payload.momentId)
  ) {
    return true;
  }

  if (mutation.kind === 'moment_comment_create' && mutation.payload.parentCommentId) {
    if (
      isOfflineMomentCommentId(mutation.payload.parentCommentId) &&
      hasMomentCommentCreate(mutation.payload.parentCommentId)
    ) {
      return true;
    }
  }

  if (
    (mutation.kind === 'moment_comment_update' ||
      mutation.kind === 'moment_comment_delete' ||
      mutation.kind === 'moment_comment_reaction_sync') &&
    isOfflineMomentCommentId(mutation.payload.commentId) &&
    hasMomentCommentCreate(mutation.payload.commentId)
  ) {
    return true;
  }

  if (mutation.kind === 'circle_pulse_comment_create' && mutation.payload.parentCommentId) {
    if (
      isOfflineCirclePulseCommentId(mutation.payload.parentCommentId) &&
      hasCircleCommentCreate(mutation.payload.parentCommentId)
    ) {
      return true;
    }
  }

  if (
    (mutation.kind === 'circle_pulse_comment_update' ||
      mutation.kind === 'circle_pulse_comment_delete' ||
      mutation.kind === 'circle_pulse_comment_reaction_sync' ||
      mutation.kind === 'circle_pulse_comment_pin_sync' ||
      mutation.kind === 'circle_pulse_comment_report_sync') &&
    isOfflineCirclePulseCommentId(mutation.payload.commentId) &&
    hasCircleCommentCreate(mutation.payload.commentId)
  ) {
    return true;
  }

  return false;
};

export const selectNextReadyOfflineMutation = (
  queue: OfflineMutation[],
  now = Date.now(),
) =>
  selectNextReadyQueueItem(queue.filter((item) => item.kind !== 'chat_reaction_sync' ||
    getChatGenerationAdmission(item.payload.userId).phase === 'NORMAL'), now, {
    isExpired: isExpiredMomentCreateMutation,
    dependsOnEarlier: hasEarlierMutationDependency,
  });

const deferChatReactionForMaintenance = (mutation: Extract<OfflineMutation, { kind: 'chat_reaction_sync' }>) =>
  replaceQueue((queue) => queue.map((item) => item.id === mutation.id
    ? { ...mutation, nextAttemptAt: Date.now() + CHAT_MAINTENANCE_RETRY_MS }
    : item), mutation.ownerUserId ?? mutation.payload.userId);

export async function drainOfflineMutationQueue() {
  if (drainInFlight) return drainInFlight;

  drainInFlight = (async () => {
    if (!(await canDrainNow())) return;

    let queue = await readMutationQueue();
    if (!queue.length) return;

    while (queue.length > 0) {
      const current = selectNextReadyOfflineMutation(queue);
      if (!current) break;
      const activeOwnerUserId = await getActiveQueueOwnerUserId();
      if (!activeOwnerUserId || current.ownerUserId !== activeOwnerUserId) break;
      if (current.kind === 'chat_reaction_sync' && hasStagingChatMaintenance()) {
        const dispatch = beginChatOutboxDispatch(current.payload.userId);
        if (!dispatch || await isStagingChatWriteHeld(dispatch) || !dispatch.isCurrent()) {
          queue = await deferChatReactionForMaintenance(current);
          continue;
        }
      }
      if (isExpiredMomentCreateMutation(current)) {
        if (current.kind === 'moment_media_create') {
          await removeStagedOfflineMomentUpload(current.payload.localUri);
        }
        if (await getActiveQueueOwnerUserId() !== activeOwnerUserId) break;
        queue = await replaceQueue((existing) => existing.filter((item) => item.id !== current.id), activeOwnerUserId);
        continue;
      }
      const nextCurrent = {
        ...current,
        attempts: current.attempts + 1,
        lastAttemptAt: Date.now(),
        nextAttemptAt: null,
        lastError: null,
      } as OfflineMutation;

      await replaceQueue((existing) => {
        return existing.map((item) => (item.id === current.id ? nextCurrent : item));
      }, activeOwnerUserId);
      if (await getActiveQueueOwnerUserId() !== activeOwnerUserId) break;

      try {
        await processMutation(nextCurrent);
        // A response can arrive after another account has taken over this queue.
        // Leave the old owner's item for its next session instead of settling it
        // against the new owner's records.
        if (await getActiveQueueOwnerUserId() !== activeOwnerUserId) break;
        if (nextCurrent.attempts > 1) {
          captureMessage('offline_mutation_recovered_after_retry', {
            mutationKind: nextCurrent.kind,
            attempts: nextCurrent.attempts,
            queueAgeMs: Math.max(0, Date.now() - nextCurrent.createdAt),
          });
        }
        queue = await replaceQueue((existing) => existing.filter((item) => item.id !== current.id), activeOwnerUserId);
        if (await getActiveQueueOwnerUserId() !== activeOwnerUserId) break;
        emitMutationEvent({ type: 'completed', mutation: nextCurrent });
      } catch (error) {
        if (await getActiveQueueOwnerUserId() !== activeOwnerUserId) break;
        if (current.kind === 'chat_reaction_sync' && isChatMaintenanceError(error)) {
          queue = await deferChatReactionForMaintenance(current);
          continue;
        }
        const failureReason = stringifyMutationError(error);
        if (current.kind === 'chat_reaction_sync' && getChatGenerationAdmission(current.payload.userId).phase !== 'NORMAL') {
          queue = await replaceQueue((existing) => existing.map((item) => item.id === current.id ? current : item), activeOwnerUserId);
          continue;
        }
        const failedCurrent = {
          ...nextCurrent,
          lastError: failureReason,
        } as OfflineMutation;

        if (isRetryableMutationError(error) && nextCurrent.attempts < MAX_MUTATION_ATTEMPTS) {
          const nextAttemptAt = Date.now() + getRetryDelayMs(nextCurrent.attempts);
          await replaceQueue((existing) =>
            existing.map((item) =>
              item.id === current.id
                ? {
                    ...failedCurrent,
                    nextAttemptAt,
                  } as OfflineMutation
                : item,
            ), activeOwnerUserId,
          );
          if (await getActiveQueueOwnerUserId() !== activeOwnerUserId) break;
          queue = await readMutationQueue();
          continue;
        }

        if (nextCurrent.attempts >= MAX_MUTATION_ATTEMPTS) {
          queue = await moveMutationToFailed(failedCurrent, failureReason, activeOwnerUserId);
          continue;
        }

        queue = await moveMutationToFailed(failedCurrent, failureReason, activeOwnerUserId);
      }
    }
  })().catch((error) => {
    captureException(error, { area: 'offline_mutation_drain' });
  }).finally(() => {
    drainInFlight = null;
  });

  return drainInFlight;
}

export function subscribeToOfflineMutationQueue(listener: QueueListener) {
  listeners.add(listener);
  void getPendingOfflineMutationCount().then((size) => listener(size));
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeToOfflineMutationEvents(listener: QueueMutationListener) {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

export function startOfflineMutationQueueAutoDrain() {
  let currentAppState: AppStateStatus = AppState.currentState;
  const isActive = () => currentAppState === 'active';

  if (isActive()) {
    void drainOfflineMutationQueue();
  }

  const interval = setInterval(() => {
    if (!isActive()) return;
    void drainOfflineMutationQueue();
  }, AUTO_DRAIN_INTERVAL_MS);

  const unsubscribe = addEventListener((state) => {
    if (!isActive()) return;
    if (state.isConnected === false || state.isInternetReachable === false) {
      return;
    }
    void drainOfflineMutationQueue();
  });

  const appStateSubscription = AppState.addEventListener('change', (state) => {
    currentAppState = state;
    if (state === 'active') {
      void drainOfflineMutationQueue();
    }
  });

  return () => {
    clearInterval(interval);
    unsubscribe();
    appStateSubscription.remove();
  };
}
