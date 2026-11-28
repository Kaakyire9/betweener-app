import type { MessageType } from "@/components/chat/types";
import { mergeMessageWithMonotonicReceipt } from './message-state.ts';
import { isChatCanonicalId } from './sync/chat-history-cursor.ts';

const getMediaItemsRevision = (message: MessageType) =>
  (message.mediaItems ?? [])
    .map((item) =>
      [
        item.attachmentId,
        item.index,
        item.storagePath,
        item.mimeType ?? '',
        item.width ?? '',
        item.height ?? '',
        item.byteSize ?? '',
        item.localUri ?? '',
        item.signedUrl ?? '',
        item.previewStoragePath ?? '',
        item.localPreviewUri ?? '',
        item.previewSignedUrl ?? '',
        item.transferState ?? '',
        item.uploadProgress ?? '',
        item.transferError ?? '',
      ].join(':'),
    )
    .join(',');

/**
 * Captures every message field that can materially change a rendered row.
 *
 * Attachment lifecycle metadata is deliberately included. A realtime INSERT
 * can arrive before attachment finalization, so the later canonical row may
 * have the same id/text/status while adding the storage path needed to render
 * the media. Treating those rows as equal leaves the receiver on a permanent
 * "Preparing media" placeholder.
 */
export const getChatMessageRevisionKey = (message: MessageType) =>
  [
    message.id,
    message.clientMessageId ?? '',
    message.text,
    message.senderId,
    message.timestamp.getTime(),
    message.serverCreatedAt ?? '',
    message.authoritativeReactions ? 'canonical-reactions' : '',
    message.type,
    message.status ?? '',
    message.canonicalReceipt?.deliveredAt ?? '',
    message.canonicalReceipt?.readAt ?? '',
    message.sendErrorCode ?? '',
    message.deletedForAll ? 'deleted' : 'active',
    message.deletedAt?.getTime() ?? 0,
    message.deletedBy ?? '',
    message.editedAt?.getTime() ?? 0,
    message.replyToId ?? '',
    message.isViewOnce ? 'view-once' : '',
    message.encryptedMedia ? 'encrypted' : '',
    message.encryptedMediaPath ?? '',
    message.encryptedKeySender ?? '',
    message.encryptedKeyReceiver ?? '',
    message.encryptedKeyNonce ?? '',
    message.encryptedMediaNonce ?? '',
    message.encryptedMediaAlg ?? '',
    message.encryptedMediaMime ?? '',
    message.encryptedMediaSize ?? '',
    message.storagePath ?? '',
    message.mediaExpectedCount ?? '',
    message.mediaGroupId ?? '',
    message.mediaCaption ?? '',
    getMediaItemsRevision(message),
    message.imageUrl ?? '',
    message.videoUrl ?? '',
    message.offlineImageUri ?? '',
    message.offlineVideoUri ?? '',
    message.document
      ? [
          message.document.name,
          message.document.url,
          message.document.sizeLabel ?? '',
          message.document.typeLabel ?? '',
        ].join(':')
      : '',
    message.voiceMessage
      ? [
          message.voiceMessage.audioPath ?? '',
          message.voiceMessage.duration,
          message.voiceMessage.waveform.join(','),
        ].join(':')
      : '',
    message.location
      ? [
          message.location.lat,
          message.location.lng,
          message.location.label,
          message.location.address ?? '',
          message.location.live ? 'live' : '',
          message.location.expiresAt?.getTime() ?? '',
        ].join(':')
      : '',
    message.dateInvite
      ? [
          message.dateInvite.planId ?? '',
          message.dateInvite.status ?? '',
          message.dateInvite.scheduledFor.getTime(),
          message.dateInvite.placeName,
          message.dateInvite.conciergeRequested ? 'concierge' : '',
        ].join(':')
      : '',
    message.sticker
      ? [message.sticker.emoji, message.sticker.name, message.sticker.color].join(':')
      : '',
    message.reactions?.map((reaction) => `${reaction.userId}:${reaction.emoji}`).join(',') ?? '',
  ].join('\u001f');

export const preserveUnchangedMessageReferences = (
  currentMessages: MessageType[],
  nextMessages: MessageType[],
  getMessageKey: (message: MessageType) => string,
) => {
  if (nextMessages.length === 0) {
    return currentMessages.length === 0 ? currentMessages : nextMessages;
  }

  const currentById = new Map(
    currentMessages.map((message) => [message.id, message] as const),
  );
  let listChanged = currentMessages.length !== nextMessages.length;

  const reconciled = nextMessages.map((nextMessage, index) => {
    const currentMessage = currentById.get(nextMessage.id);
    const resolvedMessage =
      currentMessage && getMessageKey(currentMessage) === getMessageKey(nextMessage)
        ? currentMessage
        : nextMessage;

    if (!listChanged && currentMessages[index] !== resolvedMessage) {
      listChanged = true;
    }

    return resolvedMessage;
  });

  return listChanged ? reconciled : currentMessages;
};

export const getOptimisticChatClientId = (message: MessageType) =>
  String(message.id).startsWith('temp-') ? message.clientMessageId || message.id : null;

export const isCanonicalChatMessage = (message: MessageType) =>
  isChatCanonicalId(message.id) && message.status !== 'queued' &&
  message.status !== 'sending' && message.status !== 'failed';

/** Within one owner-scoped thread, match a stable client ID only for the same sender. */
export const removeSupersededOptimisticMessages = (messages: MessageType[]) => {
  const canonicalClientIdsBySender = new Map<string, Set<string>>();
  for (const message of messages) {
    const { senderId, clientMessageId } = message;
    if (!senderId || !clientMessageId || !isCanonicalChatMessage(message)) continue;
    const ids = canonicalClientIdsBySender.get(senderId) ?? new Set<string>();
    ids.add(clientMessageId);
    canonicalClientIdsBySender.set(senderId, ids);
  }
  if (canonicalClientIdsBySender.size === 0) return messages;

  const filtered = messages.filter((message) => {
    const clientMessageId = getOptimisticChatClientId(message);
    return !clientMessageId || !canonicalClientIdsBySender.get(message.senderId)?.has(clientMessageId);
  });
  return filtered.length === messages.length ? messages : filtered;
};

/** The input is one thread. Prefer a matching canonical send over its pending row. */
export const dedupeChatThreadMessages = (messages: MessageType[], ownerUserId?: string | null) => {
  if (messages.length <= 1) return messages;
  const resolved = removeSupersededOptimisticMessages(messages);
  const seen = new Map<string, number>();
  const result: MessageType[] = [];
  for (let index = resolved.length - 1; index >= 0; index -= 1) {
    const message = resolved[index];
    const duplicate = seen.get(message.id);
    if (duplicate !== undefined) {
      if (isCanonicalChatMessage(message) && result[duplicate].senderId === message.senderId) {
        result[duplicate] = mergeCanonicalChatProjections(message, result[duplicate], ownerUserId);
      }
      continue;
    }
    seen.set(message.id, result.length);
    result.push(message);
  }
  return result.length === resolved.length ? resolved : result.reverse();
};

/** Protect proven state when an older projection for the same canonical row arrives late. */
export const isStaleCanonicalChatProjection = (previous: MessageType, next: MessageType) => {
  if (!isCanonicalChatMessage(previous) || previous.id !== next.id || previous.senderId !== next.senderId) return false;
  if (!isCanonicalChatMessage(next)) return true;
  if (previous.deletedForAll) return !next.deletedForAll;
  if (next.deletedForAll) return false;
  return (previous.authoritativeReactions === true && next.authoritativeReactions !== true) ||
    (previous.editedAt?.getTime() ?? 0) > (next.editedAt?.getTime() ?? 0);
};

export const mergeCanonicalChatProjections = (previous: MessageType, next: MessageType, ownerUserId?: string | null) => {
  if (previous.id !== next.id || previous.senderId !== next.senderId) return next;
  if (isStaleCanonicalChatProjection(previous, next)) {
    return isCanonicalChatMessage(next)
      ? mergeMessageWithMonotonicReceipt(previous, { ...previous, canonicalReceipt: next.canonicalReceipt }, ownerUserId)
      : previous;
  }
  return mergeMessageWithMonotonicReceipt(previous, next, ownerUserId);
};
