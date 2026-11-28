import type { MessageType } from '../../../components/chat/types';
import {
  getOptimisticChatClientId,
  isCanonicalChatMessage,
  mergeCanonicalChatProjections,
} from '../message-list-reconciliation.ts';
import { compareChatHistoryItems } from '../sync/chat-history-cursor.ts';

/** Merges incremental server rows without losing local playback or cached media. */
export const mergeIncrementalThreadMessages = (
  previousMessages: MessageType[],
  fetchedMessages: MessageType[],
  ownerUserId?: string | null,
) => {
  if (fetchedMessages.length === 0) return previousMessages;
  const byId = new Map(previousMessages.map((message) => [message.id, message] as const));
  const findExistingIdByClientMessageId = (next: MessageType) => {
    for (const [id, message] of byId.entries()) {
      if (message.senderId === next.senderId &&
        getOptimisticChatClientId(message) === next.clientMessageId) return id;
    }
    return null;
  };
  fetchedMessages.forEach((message) => {
    const existingClientId = message.clientMessageId && isCanonicalChatMessage(message)
      ? findExistingIdByClientMessageId(message)
      : null;
    const existing = byId.get(message.id);
    const previous = existing?.senderId === message.senderId
      ? existing : (existingClientId ? byId.get(existingClientId) : undefined);
    if (existingClientId) byId.delete(existingClientId);
    const projection = previous?.id === message.id && isCanonicalChatMessage(previous)
      ? mergeCanonicalChatProjections(previous, message, ownerUserId) : message;
    byId.set(message.id, previous && !projection.deletedForAll ? {
      ...previous,
      ...projection,
      reactions: projection.authoritativeReactions || projection.reactions?.length ? projection.reactions : previous.reactions,
      replyTo: projection.replyTo ?? previous.replyTo,
      offlineImageUri: projection.offlineImageUri ?? previous.offlineImageUri,
      offlineVideoUri: projection.offlineVideoUri ?? previous.offlineVideoUri,
      voiceMessage: projection.voiceMessage && previous.voiceMessage
        ? { ...projection.voiceMessage, isPlaying: previous.voiceMessage.isPlaying }
        : projection.voiceMessage ?? previous.voiceMessage,
    } : projection);
  });
  return Array.from(byId.values()).sort(compareChatHistoryItems);
};
