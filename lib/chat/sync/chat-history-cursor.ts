export type ChatHistoryCursor = { createdAt: string; id: string };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const instantPattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/i;

export const isChatCanonicalId = (id: unknown): id is string =>
  typeof id === 'string' && uuidPattern.test(id);

export const getChatHistoryCursor = (row?: { id: string; created_at: string }): ChatHistoryCursor | null =>
  row && isChatCanonicalId(row.id) && instantPattern.test(row.created_at) && Number.isFinite(Date.parse(row.created_at))
    ? { id: row.id, createdAt: row.created_at }
    : null;

/** The server timestamp stays a string so PostgreSQL microseconds survive pagination. */
export const chatHistoryFilter = (owner: string, peer: string, before?: ChatHistoryCursor) => {
  if (!isChatCanonicalId(owner) || !isChatCanonicalId(peer) || owner === peer) {
    throw new Error('chat_history_invalid_pair');
  }
  const pair = `and(sender_id.eq.${owner},receiver_id.eq.${peer}),and(sender_id.eq.${peer},receiver_id.eq.${owner})`;
  if (!before) return pair;
  if (!getChatHistoryCursor({ id: before.id, created_at: before.createdAt })) {
    throw new Error('chat_history_invalid_cursor');
  }
  return `and(or(${pair}),or(created_at.lt.${before.createdAt},and(created_at.eq.${before.createdAt},id.lt.${before.id})))`;
};

const subMillisecond = (instant?: string) => {
  const fraction = instant?.match(/\.(\d{1,6})(?:Z|[+-])/i)?.[1] ?? '';
  return Number(fraction.padEnd(6, '0').slice(3));
};

export const compareChatHistoryItems = (
  left: { id: string; timestamp: Date; serverCreatedAt?: string },
  right: { id: string; timestamp: Date; serverCreatedAt?: string },
) => left.timestamp.getTime() - right.timestamp.getTime() ||
  subMillisecond(left.serverCreatedAt) - subMillisecond(right.serverCreatedAt) ||
  (left.id < right.id ? -1 : left.id === right.id ? 0 : 1);
