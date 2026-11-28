import { isChatCanonicalId } from './chat-history-cursor.ts';

export type ChatMutationTarget = { threadId: string; messageId: string };
export type ChatMutationEvent = { txid: string; eventId: string; peerId: string; messageId: string };
export type ChatMutationPage = { events: ChatMutationEvent[]; hasMore: boolean; resetRequired?: boolean };
export const EMPTY_CHAT_MUTATION_CURSOR = '0:0';
const PAGE_SIZE = 100;
const PAGE_BUDGET = 4;
const decimal = /^(0|[1-9]\d{0,19})$/;

const cursorParts = (cursor: string): [string, string] => {
  const [txid, eventId, extra] = cursor.split(':');
  if (extra !== undefined || !decimal.test(txid) || !decimal.test(eventId)) {
    throw new Error('chat_mutation_cursor_invalid');
  }
  return [txid, eventId];
};

const compareDecimal = (left: string, right: string) =>
  left.length - right.length || (left < right ? -1 : left === right ? 0 : 1);

export const compareChatMutationCursors = (left: string, right: string): number => {
  const [leftTx, leftEvent] = cursorParts(left);
  const [rightTx, rightEvent] = cursorParts(right);
  return compareDecimal(leftTx, rightTx) || compareDecimal(leftEvent, rightEvent);
};

const getMutationPageProgress = (ownerUserId: string, from: string, page: ChatMutationPage) => {
  if (!Array.isArray(page.events) || typeof page.hasMore !== 'boolean' || page.events.length > PAGE_SIZE) {
    throw new Error('chat_mutation_page_invalid');
  }
  const targets = new Map<string, ChatMutationTarget>();
  let nextCursor = from;
  for (const event of page.events) {
    if (typeof event.txid !== 'string' || typeof event.eventId !== 'string' ||
      !isChatCanonicalId(event.peerId) || event.peerId === ownerUserId || !isChatCanonicalId(event.messageId)) {
      throw new Error('chat_mutation_event_invalid');
    }
    const cursor = `${event.txid}:${event.eventId}`;
    if (compareChatMutationCursors(cursor, nextCursor) <= 0) throw new Error('chat_mutation_order_invalid');
    nextCursor = cursor;
    targets.set(`${event.peerId}:${event.messageId}`, { threadId: event.peerId, messageId: event.messageId });
  }
  if (!targets.size && page.hasMore) throw new Error('chat_mutation_missing_progress');
  return { nextCursor, targets: [...targets.values()] };
};

type ChatMutationRecovery = {
  ownerUserId: string;
  getCursor: () => Promise<string>;
  hasBaseline: () => Promise<boolean>;
  cachedKeys: (afterId: string | undefined, limit: number) => Promise<ChatMutationTarget[]>;
  completeBaseline: () => Promise<void>;
  resetBaseline: (expectedCursor: string) => Promise<boolean>;
  fetchPage: (cursor: string, limit: number) => Promise<ChatMutationPage>;
  apply: (from: string, to: string, targets: ChatMutationTarget[]) => Promise<boolean>;
  assertActive: () => void;
};

/** A successful apply moves the data and cursor together. Recovery can safely repeat a pending page. */
export const drainChatMutationRecovery = async (
  deps: ChatMutationRecovery,
  baselineAfterId?: string,
): Promise<{ hasMore: boolean; baselineAfterId?: string }> => {
  deps.assertActive();
  let cursor = await deps.getCursor();
  let ready = await deps.hasBaseline();
  for (let pass = 0; pass < PAGE_BUDGET; pass += 1) {
    deps.assertActive();
    if (!ready) {
      const keys = await deps.cachedKeys(baselineAfterId, PAGE_SIZE);
      deps.assertActive();
      if (keys.length && !await deps.apply(cursor, cursor, keys)) return { hasMore: true };
      if (keys.length === PAGE_SIZE) {
        baselineAfterId = keys[keys.length - 1].messageId;
        continue;
      }
      await deps.completeBaseline();
      ready = true;
      baselineAfterId = undefined;
    }

    deps.assertActive();
    const page = await deps.fetchPage(cursor, PAGE_SIZE);
    deps.assertActive();
    if (page.resetRequired) {
      if (cursor === EMPTY_CHAT_MUTATION_CURSOR) throw new Error('chat_mutation_initial_cursor_rejected');
      if (!await deps.resetBaseline(cursor)) return { hasMore: true };
      cursor = EMPTY_CHAT_MUTATION_CURSOR;
      ready = false;
      baselineAfterId = undefined;
      continue;
    }
    const { nextCursor, targets } = getMutationPageProgress(deps.ownerUserId, cursor, page);
    if (targets.length && !await deps.apply(cursor, nextCursor, targets)) return { hasMore: true };
    cursor = nextCursor;
    if (!page.hasMore) return { hasMore: false };
  }
  return { hasMore: true, baselineAfterId };
};
