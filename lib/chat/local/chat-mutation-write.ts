import type { ChatMessageRow } from '@/lib/chat/local/chat-schema';
import { CHAT_MESSAGE_INSERT_COLUMNS, CHAT_MESSAGE_UPSERT_CLAUSE, toMessageParams } from '@/lib/chat/local/chat-repository-mappers';
import { buildChatMessageValueGroups, chunkChatMessageWrites } from '@/lib/chat/local/chat-message-write-batch';

export const INITIAL_CHAT_MUTATION_CURSOR = '0:0';
const cursorShape = /^(0|[1-9][0-9]{0,19}):(0|[1-9][0-9]{0,19})$/;
const canonicalIdShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ChatMutationKey = { threadId: string; messageId: string };

export type ChatMutationPage = {
  ownerUserId: string;
  fromCursor: string;
  nextCursor: string;
  upserts: ChatMessageRow[];
  removals: ChatMutationKey[];
  assertActive?: () => void;
};

export const isChatMutationCursor = (cursor: string) => cursorShape.test(cursor);

const compareUnsignedDecimals = (left: string, right: string) =>
  left.length - right.length || (left < right ? -1 : left > right ? 1 : 0);

export const compareChatMutationCursors = (left: string, right: string) => {
  const [leftTxn, leftEvent] = left.split(':');
  const [rightTxn, rightEvent] = right.split(':');
  return compareUnsignedDecimals(leftTxn, rightTxn) || compareUnsignedDecimals(leftEvent, rightEvent);
};

export const toChatHistoryTime = (value: string) => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('chat_history_cursor_invalid');
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? '';
  return date.toISOString().slice(0, 23) + fraction.slice(3, 6).padEnd(3, '0');
};

const mutationScopeKey = (threadId: string, messageId: string) => `${threadId}:${messageId}`;

const messageMatchesPair = (row: ChatMessageRow, ownerUserId: string) => row.owner_user_id === ownerUserId && (
  (row.sender_user_id === ownerUserId && row.receiver_user_id === row.thread_id && row.direction === 'outgoing') ||
  (row.receiver_user_id === ownerUserId && row.sender_user_id === row.thread_id && row.direction === 'incoming')
);

export function validateChatMutationPage(page: ChatMutationPage) {
  if (
    !page.ownerUserId ||
    page.upserts.length + page.removals.length > 200 ||
    !isChatMutationCursor(page.fromCursor) ||
    !isChatMutationCursor(page.nextCursor) ||
    compareChatMutationCursors(page.nextCursor, page.fromCursor) < 0
  ) throw new Error('chat_mutation_cursor_invalid');

  const keys = new Set<string>();
  const validateNewScope = ({ threadId, messageId }: ChatMutationKey) => {
    const key = mutationScopeKey(threadId, messageId);
    if (
      !threadId || threadId === page.ownerUserId || !canonicalIdShape.test(messageId) ||
      keys.has(key)
    ) throw new Error('chat_mutation_message_key_invalid');
    keys.add(key);
  };
  const upsertIds = new Set<string>();
  for (const row of page.upserts) {
    validateNewScope({ threadId: row.thread_id, messageId: row.id });
    if (upsertIds.has(row.id)) throw new Error('chat_mutation_message_key_invalid');
    upsertIds.add(row.id);
    if (
      !messageMatchesPair(row, page.ownerUserId) ||
      row.local_only !== 0 || !row.server_created_at || row.message_type === 'system' ||
      !['sent', 'delivered', 'read', 'deleted'].includes(row.status)
    ) throw new Error('chat_mutation_message_scope_invalid');
  }
  for (const key of page.removals) validateNewScope(key);
}

type CachedMediaItem = { attachmentId?: string; storagePath?: string | null; localUri?: string };
type CachedMediaMetadata = {
  storagePath?: string | null;
  offlineImageUri?: string | null;
  offlineVideoUri?: string | null;
  mediaItems?: CachedMediaItem[];
};

const readMediaMetadata = (metadata: string | null): CachedMediaMetadata | null => {
  try {
    const value = metadata ? JSON.parse(metadata) : null;
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

const asDeviceFile = (value: unknown): string | undefined =>
  typeof value === 'string' && value.startsWith('file://') ? value : undefined;

// Preserve only device-local paths whose authoritative attachment still matches.
// No older content, reaction, or signed URL is copied into the new projection.
function preserveDeviceMedia(row: ChatMessageRow, previous?: ChatMessageRow): ChatMessageRow {
  if (row.status === 'deleted') return { ...row, body: null, metadata_json: null };
  if (!previous || row.is_view_once || previous.status === 'deleted') return row;
  const next = readMediaMetadata(row.metadata_json);
  const stored = readMediaMetadata(previous.metadata_json);
  if (!next || !stored) return row;
  if (next.storagePath && next.storagePath === stored.storagePath) {
    next.offlineImageUri ??= asDeviceFile(stored.offlineImageUri);
    next.offlineVideoUri ??= asDeviceFile(stored.offlineVideoUri);
  }
  if (Array.isArray(next.mediaItems) && Array.isArray(stored.mediaItems)) {
    const previousMedia = new Map(stored.mediaItems
      .filter((asset) => asset?.attachmentId && asset.storagePath)
      .map((asset) => [asset.attachmentId, asset]));
    for (const asset of next.mediaItems) {
      const before = previousMedia.get(asset?.attachmentId);
      if (before && asset.storagePath === before.storagePath) asset.localUri ??= asDeviceFile(before.localUri);
    }
  }
  return { ...row, metadata_json: JSON.stringify(next) };
}

type Write = { sql: string; params: (string | number | null)[] };
const scopedDelete = (table: 'chat_messages' | 'chat_message_media' | 'chat_view_once_status', messageId: string,
  ownerUserId: string, threadId: string): Write => ({
  sql: `delete from ${table} where owner_user_id = ? and thread_id = ? and ${table === 'chat_messages' ? 'id' : 'message_id'} = ?`,
  params: [ownerUserId, threadId, messageId],
});

export function buildChatMutationWrites(page: ChatMutationPage, currentRows: ChatMessageRow[]) {
  const current = new Map(currentRows.map((row) => [row.id, row]));
  const removals = new Set(page.removals.map(({ threadId, messageId }) => mutationScopeKey(threadId, messageId)));
  const writes: Write[] = [];
  for (const key of page.removals) {
    writes.push({
      sql: 'insert or ignore into chat_mutation_hidden (owner_user_id, thread_id, message_id) values (?, ?, ?)',
      params: [page.ownerUserId, key.threadId, key.messageId],
    });
    writes.push(
      scopedDelete('chat_message_media', key.messageId, page.ownerUserId, key.threadId),
      scopedDelete('chat_view_once_status', key.messageId, page.ownerUserId, key.threadId),
      scopedDelete('chat_messages', key.messageId, page.ownerUserId, key.threadId),
    );
  }
  const messages = page.upserts.map((row) => {
    const previous = current.get(row.id);
    // Participant recovery emits the old and new pair separately. The former
    // pair's removal retires its cached body, proofs and local media before the
    // new binding is inserted from its own authorized snapshot.
    const moved = Boolean(previous && previous.thread_id !== row.thread_id &&
      previous.local_only === 0 && previous.server_created_at &&
      messageMatchesPair(previous, page.ownerUserId) &&
      removals.has(mutationScopeKey(previous.thread_id, previous.id)));
    if (previous && (
      previous.thread_id !== row.thread_id || previous.sender_user_id !== row.sender_user_id ||
      (previous.receiver_user_id && previous.receiver_user_id !== row.receiver_user_id)
    ) && !moved) throw new Error('chat_mutation_existing_scope_invalid');
    if (row.status === 'deleted') {
      writes.push(
        scopedDelete('chat_message_media', row.id, page.ownerUserId, row.thread_id),
        scopedDelete('chat_view_once_status', row.id, page.ownerUserId, row.thread_id),
      );
    }
    if (row.direction === 'outgoing' && row.local_id) {
      writes.push({
        sql: `delete from chat_messages where owner_user_id = ? and thread_id = ?
              and local_id = ? and id <> ? and local_only = 1 and sender_user_id = ?`,
        params: [page.ownerUserId, row.thread_id, row.local_id, row.id, page.ownerUserId],
      });
    }
    return { ...preserveDeviceMedia(row, moved ? undefined : previous), mutation_cursor: page.nextCursor };
  });
  for (const batch of chunkChatMessageWrites(messages)) {
    writes.push({
      sql: `insert into chat_messages (${CHAT_MESSAGE_INSERT_COLUMNS})
            values ${buildChatMessageValueGroups(batch.length)}
            ${CHAT_MESSAGE_UPSERT_CLAUSE}`,
      params: batch.flatMap(toMessageParams),
    });
  }
  return writes;
}
