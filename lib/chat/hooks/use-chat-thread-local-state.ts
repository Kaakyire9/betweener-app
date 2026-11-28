import type { MessageType } from "@/components/chat/types";
import type { ChatMessageRow } from "@/lib/chat/local/chat-db";
import {
  isStaleCanonicalChatProjection,
  mergeCanonicalChatProjections,
  preserveUnchangedMessageReferences,
  removeSupersededOptimisticMessages,
} from "@/lib/chat/message-list-reconciliation";
import { mergeMessageWithMonotonicReceipt } from "@/lib/chat/message-state";
import { compareChatHistoryItems } from '@/lib/chat/sync/chat-history-cursor';
import {
  buildChatThreadLocalRevision,
  getChatMessageRowRevisionKey,
} from '@/lib/chat/local/chat-thread-local-revision';
import { useMemo } from "react";

type UseChatThreadLocalStateArgs = {
  rows: ChatMessageRow[];
  ownerUserId?: string | null;
  threadId?: string | null;
  hasLoadedLocal: boolean;
  pageSize: number;
  currentMessages: MessageType[];
  mapRow: (row: ChatMessageRow) => MessageType;
  mergeOfflineMediaIntoMessage: (nextMessage: MessageType, previous?: MessageType | null) => MessageType;
  linkReplies: (messages: MessageType[]) => MessageType[];
  getMessageRevisionKey: (message: MessageType) => string;
};

export const buildChatThreadLocalState = ({
  rows: observedRows,
  ownerUserId,
  threadId,
  hasLoadedLocal,
  pageSize,
  currentMessages,
  mapRow,
  mergeOfflineMediaIntoMessage,
  linkReplies,
  getMessageRevisionKey,
}: UseChatThreadLocalStateArgs) => {
  const rows = ownerUserId && threadId
    ? observedRows.filter((row) => row.owner_user_id === ownerUserId && row.thread_id === threadId)
    : [];
  if (!hasLoadedLocal || rows.length === 0) {
    return {
      mergedMessages: null as MessageType[] | null,
      hasMore: false,
      oldestTimestamp: null as Date | null,
      revision: null as string | null,
    };
  }

  const localMessages = rows.map(mapRow);
  const previousById = new Map(currentMessages.map((message) => [message.id, message] as const));
  const localIds = new Set(localMessages.map((message) => message.id));

  const mergedLocal = localMessages.map((message) => {
    const existing = previousById.get(message.id);
    const previous = existing?.senderId === message.senderId ? existing : undefined;
    if (previous && isStaleCanonicalChatProjection(previous, message)) {
      return mergeCanonicalChatProjections(previous, message, ownerUserId);
    }
    if (message.deletedForAll) return message;
    const withOfflineMedia = mergeOfflineMediaIntoMessage(message, previous);
    if (!previous) return withOfflineMedia;
    const withReceipt = mergeMessageWithMonotonicReceipt(previous, withOfflineMedia, ownerUserId);
    return {
      ...withReceipt,
      reactions: withReceipt.authoritativeReactions
        ? withReceipt.reactions
        : previous.reactions?.length ? previous.reactions : withReceipt.reactions,
      replyTo: previous.replyTo,
      offlineImageUri: withReceipt.offlineImageUri ?? previous.offlineImageUri,
      offlineVideoUri: withReceipt.offlineVideoUri ?? previous.offlineVideoUri,
      voiceMessage:
        withReceipt.voiceMessage && previous.voiceMessage
          ? {
              ...withReceipt.voiceMessage,
              isPlaying: previous.voiceMessage.isPlaying,
            }
          : withReceipt.voiceMessage,
    } satisfies MessageType;
  });

  const preserved = currentMessages.filter((message) => !localIds.has(message.id));
  const mergedMessages = linkReplies(
    [...removeSupersededOptimisticMessages([...mergedLocal, ...preserved])]
      .sort(compareChatHistoryItems),
  );

  const reconciledMessages = preserveUnchangedMessageReferences(
    currentMessages,
    mergedMessages,
    getMessageRevisionKey,
  );

  const hasMore = rows.length >= pageSize;
  const oldestTimestamp = rows[0] ? new Date(rows[0].created_at) : null;
  // This revision represents the SQLite snapshot only. Including merged React
  // state here makes a UI update look like a fresh database observation and
  // can recursively reapply an unchanged snapshot.
  const revision = buildChatThreadLocalRevision(
    rows,
    hasMore,
    oldestTimestamp,
    getChatMessageRowRevisionKey,
  );

  return {
    mergedMessages: reconciledMessages,
    hasMore,
    oldestTimestamp,
    revision,
  };
};

export const useChatThreadLocalState = (args: UseChatThreadLocalStateArgs) => {
  return useMemo(() => buildChatThreadLocalState(args), [
    args.currentMessages,
    args.getMessageRevisionKey,
    args.hasLoadedLocal,
    args.linkReplies,
    args.mapRow,
    args.mergeOfflineMediaIntoMessage,
    args.ownerUserId,
    args.pageSize,
    args.rows,
    args.threadId,
  ]);
};
