import type { MessageType } from '@/components/chat/types';
import { selectWithCanonicalReceipts } from '@/lib/chat/delivery-receipts';
import { supabase } from '@/lib/supabase';

import { chatHistoryFilter, getChatHistoryCursor, type ChatHistoryCursor } from './chat-history-cursor';
import { collectMissingReplyTargetIds, isMissingOptionalChatMediaColumnsError } from './chat-sync-policy';
import type { RemoteSystemMessageRow, RemoteThreadMessageRow } from './chat-sync-types';

type FetchRemoteThreadMessagesArgs = {
  currentUserId: string;
  peerUserId: string;
  pageSize: number;
  selectFields: string;
  fallbackSelectFields?: string;
  currentMessages: MessageType[];
  client: typeof supabase;
  before?: ChatHistoryCursor;
};

export const fetchRemoteThreadMessages = async ({
  currentUserId,
  peerUserId,
  pageSize,
  selectFields,
  fallbackSelectFields,
  currentMessages,
  client,
  before,
}: FetchRemoteThreadMessagesArgs) => {
  const historyFilter = chatHistoryFilter(currentUserId, peerUserId, before);
  const buildMessageQuery = (fields: string) => client.from('messages')
    .select(fields)
    .or(historyFilter)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(pageSize + 1);

  let { data, error } = await selectWithCanonicalReceipts(selectFields, buildMessageQuery);
  if (fallbackSelectFields && isMissingOptionalChatMediaColumnsError(error)) {
    ({ data, error } = await selectWithCanonicalReceipts(fallbackSelectFields, buildMessageQuery));
  }
  const rawRows = (data ?? []) as unknown as RemoteThreadMessageRow[];
  const rows = rawRows.slice(0, pageSize);
  const missingReplyTargetIds = error ? [] : collectMissingReplyTargetIds({ rows, currentMessages });
  let replyTargetRows: RemoteThreadMessageRow[] = [];
  if (missingReplyTargetIds.length) {
    const buildReplyQuery = (fields: string) => client.from('messages')
      .select(fields)
      .or(chatHistoryFilter(currentUserId, peerUserId))
      .in('id', missingReplyTargetIds);
    let result = await selectWithCanonicalReceipts(selectFields, buildReplyQuery);
    if (fallbackSelectFields && isMissingOptionalChatMediaColumnsError(result.error)) {
      result = await selectWithCanonicalReceipts(fallbackSelectFields, buildReplyQuery);
    }
    if (!result.error) replyTargetRows = (result.data ?? []) as unknown as RemoteThreadMessageRow[];
  }

  const nextBefore = getChatHistoryCursor(rows.at(-1));
  return {
    data: rows,
    replyTargetRows,
    error,
    isIncrementalFetch: false,
    threadSyncCursor: rows[0]?.created_at ?? null,
    hasMore: rawRows.length > pageSize,
    nextBefore,
  };
};

type FetchRemoteSystemMessagesArgs<T> = {
  currentUserId: string;
  peerUserId: string;
  mapRow: (row: RemoteSystemMessageRow) => T;
};

export const fetchRemoteSystemMessages = async <T>({
  currentUserId,
  peerUserId,
  mapRow,
}: FetchRemoteSystemMessagesArgs<T>): Promise<T[]> => {
  const { data, error } = await supabase
    .from('system_messages')
    .select('id,user_id,peer_user_id,text,created_at,event_type,intent_request_id,metadata')
    .eq('user_id', currentUserId)
    .eq('peer_user_id', peerUserId)
    .order('created_at', { ascending: false });

  if (error) {
    throw error;
  }

  return ((data || []) as RemoteSystemMessageRow[]).map(mapRow);
};
