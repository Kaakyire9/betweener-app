import assert from 'node:assert/strict';
import test from 'node:test';
import type { MessageType } from '../components/chat/types.ts';
import { mergeIncrementalThreadMessages } from '../lib/chat/loading/thread-message-state-merge.ts';
import { chatHistoryFilter, compareChatHistoryItems } from '../lib/chat/sync/chat-history-cursor.ts';
import {
  compareChatMutationCursors, drainChatMutationRecovery, EMPTY_CHAT_MUTATION_CURSOR,
  type ChatMutationEvent, type ChatMutationPage, type ChatMutationTarget,
} from '../lib/chat/sync/chat-mutation-recovery.ts';

const owner = 'ab120000-0000-4000-8000-000000000001';
const peer = 'ab120000-0000-4000-8000-000000000002';
const id = (index: number) => `ab120000-0000-4000-8000-${String(index + 10).padStart(12, '0')}`;
const event = (index: number, messageId = id(index)): ChatMutationEvent =>
  ({ txid: '9007199254740999', eventId: String(index), peerId: peer, messageId });

function fixture(events: ChatMutationEvent[] = [], start = EMPTY_CHAT_MUTATION_CURSOR) {
  const applied: { from: string; to: string; targets: ChatMutationTarget[] }[] = [];
  let cursor = start;
  let baseline = true;
  let active = true;
  const fixtureState = {
    applied,
    get cursor() { return cursor; },
    retire() { active = false; },
    deps: {
      ownerUserId: owner,
      getCursor: async () => cursor,
      hasBaseline: async () => baseline,
      cachedKeys: async (): Promise<ChatMutationTarget[]> => [],
      completeBaseline: async () => { baseline = true; },
      resetBaseline: async (expected: string) => {
        if (cursor !== expected) return false;
        baseline = false;
        cursor = EMPTY_CHAT_MUTATION_CURSOR;
        return true;
      },
      fetchPage: async (from: string, limit: number): Promise<ChatMutationPage> => {
        const available = events.filter((item) => compareChatMutationCursors(`${item.txid}:${item.eventId}`, from) > 0);
        return { events: available.slice(0, limit), hasMore: available.length > limit };
      },
      apply: async (from: string, to: string, targets: ChatMutationTarget[]) => {
        if (from !== cursor) return false;
        applied.push({ from, to, targets });
        cursor = to;
        return true;
      },
      assertActive() { if (!active) throw new Error('retired'); },
    },
  };
  return fixtureState;
}

test('a long offline journal drains in bounded pages and resumes from the durable key', async () => {
  const recovery = fixture(Array.from({ length: 501 }, (_, index) => event(index + 1)));
  assert.deepEqual(await drainChatMutationRecovery(recovery.deps), { hasMore: true, baselineAfterId: undefined });
  assert.equal(recovery.applied.length, 4);
  assert.equal(recovery.cursor, '9007199254740999:400');
  // A fresh coordinator after restart obtains its next key from storage.
  assert.deepEqual(await drainChatMutationRecovery({ ...recovery.deps }), { hasMore: false });
  assert.equal(recovery.cursor, '9007199254740999:501');
  assert.equal(new Set(recovery.applied.flatMap((page) => page.targets.map((target) => target.messageId))).size, 501);
});

test('old edits, reaction deletion and receipt invalidations can share one canonical lookup', async () => {
  const old = id(900);
  const recovery = fixture([event(1, old), event(2, old), event(3, old)]);
  await drainChatMutationRecovery(recovery.deps);
  assert.deepEqual(recovery.applied[0].targets, [{ messageId: old, threadId: peer }]);
  assert.equal(recovery.cursor, '9007199254740999:3');
  await drainChatMutationRecovery(recovery.deps);
  assert.equal(recovery.applied.length, 1);
});

test('a failed projection and subsequent restart repeat the exact unapplied page', async () => {
  const recovery = fixture([event(1), event(2)]);
  await assert.rejects(drainChatMutationRecovery({
    ...recovery.deps,
    apply: async () => { throw new Error('persist rejected'); },
  }), /persist rejected/);
  assert.equal(recovery.cursor, EMPTY_CHAT_MUTATION_CURSOR);
  await drainChatMutationRecovery(recovery.deps);
  assert.deepEqual(recovery.applied[0].targets.map((target) => target.messageId), [id(1), id(2)]);
});

test('a response arriving after account retirement cannot mutate or advance the cursor', async () => {
  const recovery = fixture([event(1)]);
  const fetchPage = async (cursor: string, limit: number) => {
    const page = await recovery.deps.fetchPage(cursor, limit);
    recovery.retire();
    return page;
  };
  await assert.rejects(drainChatMutationRecovery({ ...recovery.deps, fetchPage }), /retired/);
  assert.equal(recovery.cursor, EMPTY_CHAT_MUTATION_CURSOR);
  assert.equal(recovery.applied.length, 0);
});

test('an expired anchor rewinds before replay and repairs cached keys first', async () => {
  const stale = '9500000000000000:88';
  const recovery = fixture([event(1)], stale);
  await drainChatMutationRecovery({
    ...recovery.deps,
    fetchPage: (cursor, limit) => cursor === stale
      ? Promise.resolve({ events: [], hasMore: false, resetRequired: true })
      : recovery.deps.fetchPage(cursor, limit),
    cachedKeys: async () => [{ threadId: peer, messageId: id(888) }],
  });
  assert.equal(recovery.applied[0].to, EMPTY_CHAT_MUTATION_CURSOR);
  assert.deepEqual(recovery.applied[0].targets, [{ threadId: peer, messageId: id(888) }]);
  assert.equal(recovery.cursor, '9007199254740999:1');
});

test('out-of-order, duplicate and wrong-peer feed responses do not advance progress', async () => {
  for (const events of [
    [event(2), event(1)], [event(1), event(1)], [{ ...event(1), peerId: owner }],
  ]) {
    const recovery = fixture();
    await assert.rejects(drainChatMutationRecovery({
      ...recovery.deps, fetchPage: async () => ({ events, hasMore: false }),
    }), /chat_mutation_(?:order|event)_invalid/);
    assert.equal(recovery.cursor, EMPTY_CHAT_MUTATION_CURSOR);
  }
});

test('history filters qualify the pair and tuple without truncating microseconds', () => {
  const instant = '2026-11-19T10:00:00.000321+00:00';
  assert.equal(chatHistoryFilter(owner, peer, { id: id(2), createdAt: instant }),
    `and(or(and(sender_id.eq.${owner},receiver_id.eq.${peer}),and(sender_id.eq.${peer},receiver_id.eq.${owner})),or(created_at.lt.${instant},and(created_at.eq.${instant},id.lt.${id(2)})))`);
  assert.throws(() => chatHistoryFilter(owner, peer, { id: id(2), createdAt: 'now,or(invalid)' }), /invalid_cursor/);
  const matching = [id(3), id(2), id(1)].map((messageId) =>
    ({ id: messageId, timestamp: new Date(instant), serverCreatedAt: instant }));
  assert.deepEqual(matching.sort(compareChatHistoryItems).map((message) => message.id), [id(1), id(2), id(3)]);
});

test('optimistic reconciliation keeps same client ID messages from different senders', () => {
  const timestamp = new Date('2026-11-19T10:00:00Z');
  const draft: MessageType = {
    id: 'temp-old', clientMessageId: 'legacy-shared', senderId: owner, text: 'Mine',
    type: 'text', timestamp, status: 'queued', reactions: [],
  };
  const remote = { ...draft, id: id(2), senderId: peer, text: 'Theirs', status: 'delivered' } as const;
  const own = { ...draft, id: id(1), status: 'sent' } as const;
  assert.deepEqual(mergeIncrementalThreadMessages([draft, remote], [own, own]).map((message) => message.id),
    [own.id, remote.id]);
});
