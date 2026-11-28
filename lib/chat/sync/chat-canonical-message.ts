import type { MessageType } from '@/components/chat/types';
import {
  DATE_PLAN_TEXT_PREFIX, DEFAULT_VOICE_WAVEFORM, DOCUMENT_TEXT_PREFIX,
  LOCATION_LIVE_PREFIX, LOCATION_TEXT_PREFIX, VIDEO_TEXT_PREFIX,
} from '@/constants/chat';
import { parseStickerFallback, parseStickerPayload, STICKER_COLORS, STICKER_TEXT_PREFIX } from '@/lib/chat-stickers';
import { getCanonicalOutgoingReceiptStatus, getCanonicalReceipt } from '@/lib/chat/canonical-receipts';
import { parseDateInviteMessage } from '@/lib/chat/date-plan/chat-date-plan-payload';
import { parseLocationMessage } from '@/lib/chat/location/chat-location-payload';
import { parseChatProviderMediaReference } from '@/lib/chat/expressions/chat-gif-provider';
import { parseChatExpressionMediaKind } from '@/lib/chat/expressions/chat-expression-presentation';
import { normalizeChatMediaItems } from '@/lib/chat/media-album';
import { getLegacyChatMediaStoragePath } from '@/lib/chat/media/chat-media-storage-paths';
import type { MessageDatabaseRow } from '@/lib/chat/message-mappers';
import { getFileTypeLabel } from '@/lib/chat/ui/message-formatters';

export const mapCanonicalChatMessage = (row: MessageDatabaseRow, currentUserId: string): MessageType => {
  if (row.deleted_for_all) {
    return {
      id: row.id, clientMessageId: row.client_message_id ?? null, senderId: row.sender_id,
      type: 'text', text: 'Message deleted', status: 'sent', reactions: [],
      timestamp: new Date(row.created_at), serverCreatedAt: row.created_at,
      deletedForAll: true, deletedAt: new Date(row.deleted_at ?? row.created_at),
      deletedBy: row.deleted_by ?? null,
    };
  }
  const isMine = row.sender_id === currentUserId;
  const canonicalReceipt = getCanonicalReceipt(row);
  const status: MessageType['status'] = isMine
    ? getCanonicalOutgoingReceiptStatus(row)
    : row.is_read
    ? 'read'
    : 'delivered';
  const messageType = (row.message_type ?? 'text') as MessageType['type'];
  const isViewOnce = Boolean(row.is_view_once);
  const encryptedMedia = Boolean(row.encrypted_media);
  const encryptedMediaPath = row.encrypted_media_path ?? null;
  const encryptedKeySender = row.encrypted_key_sender ?? null;
  const encryptedKeyReceiver = row.encrypted_key_receiver ?? null;
  const encryptedKeyNonce = row.encrypted_key_nonce ?? null;
  const encryptedMediaNonce = row.encrypted_media_nonce ?? null;
  const encryptedMediaAlg = row.encrypted_media_alg ?? null;
  const encryptedMediaMime = row.encrypted_media_mime ?? null;
  const encryptedMediaSize = row.encrypted_media_size ?? null;
  const statusValue = status;
  const deletedForAll = Boolean(row.deleted_for_all);
  const deletedAt = row.deleted_at ? new Date(row.deleted_at) : null;
  const deletedBy = row.deleted_by ?? null;
  const editedAt = row.edited_at ? new Date(row.edited_at) : null;
  let waveform = DEFAULT_VOICE_WAVEFORM;
  if (Array.isArray(row.audio_waveform)) {
    waveform = row.audio_waveform;
  } else if (typeof row.audio_waveform === 'string') {
    try {
      const parsed = JSON.parse(row.audio_waveform);
      if (Array.isArray(parsed)) {
        waveform = parsed;
      }
    } catch (error) {
      console.log('[chat] audio_waveform parse error', error);
    }
  }

  let imageUrl: string | undefined;
  let videoUrl: string | undefined;
  let documentName: string | undefined;
  let documentUrl: string | undefined;
  let documentSizeLabel: string | null | undefined;
  let documentTypeLabel: string | null | undefined;
  let messageText = row.text ?? '';
  let storagePath = row.storage_path ?? null;
  const mediaItems = normalizeChatMediaItems(row.media_items);
  let location: MessageType['location'] | undefined;
  let dateInvite: MessageType['dateInvite'] | undefined;
  let sticker: MessageType['sticker'] | undefined;
  const replyToId = row.reply_to_message_id ?? null;

  let resolvedType = messageType;
  if (deletedForAll) {
    resolvedType = 'text';
    messageText = 'Message deleted';
  }
  if (!deletedForAll) {
    if (messageType === 'image') {
      if (!encryptedMedia) {
        const [firstLine, ...rest] = messageText.split('\n');
        storagePath = storagePath ?? getLegacyChatMediaStoragePath(firstLine);
        imageUrl = storagePath ? undefined : firstLine || undefined;
        messageText = rest.join('\n');
        storagePath = storagePath ?? mediaItems[0]?.storagePath ?? null;
      }
    } else if (messageType === 'video') {
      if (!encryptedMedia) {
        const [firstLine, ...rest] = messageText.split('\n');
        storagePath = storagePath ?? getLegacyChatMediaStoragePath(firstLine);
        videoUrl = storagePath ? undefined : firstLine || undefined;
        messageText = rest.join('\n');
      }
    } else if (messageType === 'text' && messageText.startsWith(`${VIDEO_TEXT_PREFIX}\n`)) {
      const [label, url, ...rest] = messageText.split('\n');
      if (url) {
        resolvedType = 'video';
        videoUrl = url;
        messageText = rest.join('\n');
      } else {
        messageText = label;
      }
    } else if (messageType === 'text' && messageText.startsWith('Video\n')) {
      const [label, url, ...rest] = messageText.split('\n');
      if (url) {
        resolvedType = 'video';
        videoUrl = url;
        messageText = rest.join('\n');
      } else {
        messageText = label;
      }
    } else if (messageType === 'document' || (messageType === 'text' && (messageText.startsWith(DOCUMENT_TEXT_PREFIX) || messageText.startsWith('dY\"Z')))) {
      const [label, url, ...rest] = messageText.split('\n');
      const prefixPattern = messageText.startsWith('dY\"Z')
        ? /^dY"Z\s*/
        : new RegExp(`^${DOCUMENT_TEXT_PREFIX}\\s*`);
      const cleanedLabel = label.replace(prefixPattern, '').trim();
      const labelParts = cleanedLabel.split(' | ').map((part) => part.trim()).filter(Boolean);
      const [namePart, sizePart, typePart] = labelParts;
      storagePath = storagePath ?? getLegacyChatMediaStoragePath(url);
      if (url || storagePath || messageType === 'document') {
        resolvedType = 'document';
        documentUrl = storagePath ? '' : url;
        documentName = namePart || 'Document';
        documentSizeLabel = sizePart ?? null;
        documentTypeLabel = typePart ?? null;
        if (!documentTypeLabel) {
          documentTypeLabel = getFileTypeLabel(null, documentName ?? documentUrl ?? null);
        }
        messageText = rest.join('\n');
      } else {
        messageText = label;
      }
    }
    if (
      messageType === 'location' ||
      (messageText.startsWith(LOCATION_TEXT_PREFIX) ||
        messageText.startsWith(LOCATION_LIVE_PREFIX))
    ) {
      const parsedLocation = parseLocationMessage(messageText);
      if (parsedLocation) {
        resolvedType = 'location';
        location = parsedLocation;
        messageText = '';
      }
    }
    if (messageType === 'text' && messageText.startsWith(DATE_PLAN_TEXT_PREFIX)) {
      const parsedDateInvite = parseDateInviteMessage(messageText);
      if (parsedDateInvite) {
        resolvedType = 'date_plan';
        dateInvite = parsedDateInvite;
        messageText = '';
      }
    }
    if (
      messageType === 'mood_sticker' ||
      messageText.startsWith(STICKER_TEXT_PREFIX)
    ) {
      const parsedSticker = parseStickerPayload(messageText) ?? parseStickerFallback(messageText);
      if (parsedSticker) {
        resolvedType = 'mood_sticker';
        sticker = {
          emoji: parsedSticker.emoji,
          name: parsedSticker.name,
          color: parsedSticker.color || STICKER_COLORS.mood,
        };
        messageText = '';
      }
    }
  }

  if (deletedForAll) {
    imageUrl = undefined;
    videoUrl = undefined;
    documentName = undefined;
    documentUrl = undefined;
    documentSizeLabel = undefined;
    documentTypeLabel = undefined;
    location = undefined;
    dateInvite = undefined;
    sticker = undefined;
  }

  return {
    id: row.id,
    clientMessageId: row.client_message_id ?? null,
    text: messageText,
    senderId: row.sender_id,
    timestamp: new Date(row.created_at),
    serverCreatedAt: row.created_at,
    type: resolvedType,
    reactions: [],
    status: statusValue,
    canonicalReceipt,
    readAt: canonicalReceipt?.readAt ? new Date(canonicalReceipt.readAt) : undefined,
    deletedForAll,
    deletedAt,
    deletedBy,
    editedAt,
    isViewOnce,
    encryptedMedia,
    encryptedMediaPath,
    encryptedKeySender,
    encryptedKeyReceiver,
    encryptedKeyNonce,
    encryptedMediaNonce,
    encryptedMediaAlg,
    encryptedMediaMime,
    encryptedMediaSize,
    storagePath,
    mediaItems,
    mediaExpectedCount: row.media_expected_count ?? null,
    mediaGroupId: row.media_group_id ?? null,
    mediaCaption: row.media_caption ?? null,
    mediaKind: parseChatExpressionMediaKind(row.media_kind),
    providerMedia: parseChatProviderMediaReference(row.provider_media),
    previewStoragePath: mediaItems[0]?.previewStoragePath ?? null,
    imageUrl,
    videoUrl,
    document:
      resolvedType === 'document' && (documentUrl || storagePath)
        ? {
            name: documentName || 'Document',
            url: documentUrl || '',
            sizeLabel: documentSizeLabel ?? null,
            typeLabel: documentTypeLabel ?? null,
          }
        : undefined,
    voiceMessage:
      resolvedType === 'voice'
        ? {
            duration: Number(row.audio_duration ?? 0),
            waveform,
            isPlaying: false,
            audioPath: row.audio_path ?? undefined,
          }
        : undefined,
    location,
    dateInvite,
    replyToId,
    sticker,
  };
};
