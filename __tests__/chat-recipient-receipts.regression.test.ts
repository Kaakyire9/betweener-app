import assert from 'node:assert/strict';
import test from 'node:test';

import type { MessageType } from '../components/chat/types.ts';
import {
  acknowledgeChatReceipts,
  classifyChatReceiptError,
  isVisibleReadReceiptCandidate,
  selectWithCanonicalReceipts,
  submitChatReceipts,
  syncIncomingChatDelivery,
} from '../lib/chat/delivery-receipts.ts';
import type { ChatOutboxDispatch } from '../lib/chat/outbox/chat-outbox-dispatch.ts';

const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const peer = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const secondPeer = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const otherAccount = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const createdAt = '2026-01-01T12:00:00.000Z';
const canonicalId = (index: number) => `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;

const envelope = (id: string, sender = peer, receiver = owner) => ({
  id,
  sender_id: sender,
  receiver_id: receiver,
  text: 'Synthetic message envelope',
  created_at: createdAt,
  message_type: 'text',
});

type Envelope = ReturnType<typeof envelope>;
type QueryStep = [string, ...unknown[]];
type QueryResult = { data: Envelope[] | null; error?: Error | null };
type ReceiptArgs = { p_peer_user_id: string; p_message_ids: string[]; p_read: boolean };
type RpcResult = { data?: number | null; error?: Error | null };

const success = (data: Envelope[]): QueryResult => ({ data, error: null });
const receipt = (sender: string, ids: string[], read = false): ReceiptArgs => ({
  p_peer_user_id: sender,
  p_message_ids: ids,
  p_read: read,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function receiptFixture(options: {
  query?: (steps: QueryStep[]) => QueryResult | Promise<QueryResult>;
  rpc?: (args: ReceiptArgs) => RpcResult | Promise<RpcResult>;
} = {}) {
  const queries: QueryStep[][] = [];
  const acknowledgements: ReceiptArgs[] = [];
  let session = { owner, generation: 1 };
  let active = true;
  const generation = session.generation;
  const isCurrent = () => session.owner === owner && session.generation === generation;
  const client = {
    from(table: string) {
      assert.equal(table, 'messages');
      const steps: QueryStep[] = [];
      const record = (method: string) => (...args: unknown[]) => {
        steps.push([method, ...args]);
        return builder;
      };
      const builder = {
        select: record('select'),
        eq: record('eq'),
        is: record('is'),
        order: record('order'),
        limit: record('limit'),
        in: record('in'),
        gt: record('gt'),
        async then(resolve: (result: QueryResult) => void, reject: (error: unknown) => void) {
          queries.push(steps);
          try {
            resolve(await (options.query?.(steps) ?? success([])));
          } catch (error) {
            reject(error);
          }
        },
      };
      return builder;
    },
    async rpc(name: string, args: ReceiptArgs) {
      assert.equal(name, 'rpc_ack_chat_receipts');
      acknowledgements.push(args);
      return options.rpc?.(args) ?? { error: null };
    },
  };
  const dispatch = {
    ownerUserId: owner,
    isCurrent,
    get client() {
      assert.ok(isCurrent(), 'a retired client cannot be acquired');
      return client;
    },
  } as unknown as ChatOutboxDispatch;

  return {
    dispatch,
    isActive: () => active,
    queries,
    acknowledgements,
    switchAccount: (userId: string) => { session = { owner: userId, generation: session.generation + 1 }; },
    background: () => { active = false; },
  };
}

test('a Realtime hint can only trigger a delivery acknowledgement after receiving a canonical envelope', async () => {
  const id = canonicalId(1);
  let data: Envelope[] = [];
  const fixture = receiptFixture({ query: () => success(data) });

  assert.equal(await syncIncomingChatDelivery(fixture.dispatch, fixture.isActive, [id]), true);
  assert.deepEqual(fixture.acknowledgements, []);
  const query = fixture.queries[0];
  const columns = String(query.find(([method]) => method === 'select')?.[1]).split(',');
  for (const column of ['id', 'sender_id', 'receiver_id', 'text', 'created_at', 'message_type']) {
    assert.ok(columns.includes(column), column);
  }
  assert.deepEqual(query.find(([method, column]) => method === 'eq' && column === 'receiver_id'),
    ['eq', 'receiver_id', owner]);
  assert.deepEqual(query.find(([method, column]) => method === 'is' && column === 'recipient_delivered_at'),
    ['is', 'recipient_delivered_at', null]);
  assert.deepEqual(query.find(([method]) => method === 'in'), ['in', 'id', [id]]);

  data = [envelope(id)];
  assert.equal(await syncIncomingChatDelivery(fixture.dispatch, fixture.isActive, [id]), true);
  assert.deepEqual(fixture.acknowledgements, [receipt(peer, [id])]);
});

test('delivery ignores unrelated account rows and groups unique canonical IDs by sender', async () => {
  const first = canonicalId(1);
  const second = canonicalId(2);
  const fixture = receiptFixture({ query: () => success([
    envelope(first), envelope(first), envelope(second, secondPeer),
    envelope(canonicalId(3), peer, otherAccount), envelope('local-pending'),
  ]) });

  assert.equal(await syncIncomingChatDelivery(fixture.dispatch, fixture.isActive), true);
  assert.deepEqual(fixture.acknowledgements, [receipt(peer, [first]), receipt(secondPeer, [second])]);
});

test('an A to B to A switch while fetching cannot acknowledge the old generation', async () => {
  const started = deferred<void>();
  const fetched = deferred<QueryResult>();
  const fixture = receiptFixture({ query: () => {
    started.resolve();
    return fetched.promise;
  } });
  const syncing = syncIncomingChatDelivery(fixture.dispatch, fixture.isActive);
  await started.promise;
  fixture.switchAccount(otherAccount);
  fixture.switchAccount(owner);
  fetched.resolve(success([envelope(canonicalId(1))]));

  assert.equal(await syncing, false);
  assert.deepEqual(fixture.acknowledgements, []);
});

test('backgrounding during a fetch prevents acknowledgement of its pending result', async () => {
  const started = deferred<void>();
  const fetched = deferred<QueryResult>();
  const fixture = receiptFixture({ query: () => {
    started.resolve();
    return fetched.promise;
  } });
  const syncing = syncIncomingChatDelivery(fixture.dispatch, fixture.isActive);
  await started.promise;
  fixture.background();
  fetched.resolve(success([envelope(canonicalId(1))]));

  assert.equal(await syncing, false);
  assert.deepEqual(fixture.acknowledgements, []);
});

test('an account switch during the receipt RPC rejects stale success and stops the next batch', async () => {
  const started = deferred<void>();
  const accepted = deferred<RpcResult>();
  const first = canonicalId(1);
  const fixture = receiptFixture({
    query: () => success([envelope(first), envelope(canonicalId(2), secondPeer)]),
    rpc: () => {
      started.resolve();
      return accepted.promise;
    },
  });
  const syncing = syncIncomingChatDelivery(fixture.dispatch, fixture.isActive);
  await started.promise;
  fixture.switchAccount(otherAccount);
  accepted.resolve({ error: null });

  assert.equal(await syncing, false);
  assert.deepEqual(fixture.acknowledgements, [receipt(peer, [first])]);
});

test('a reconnect recovers without a Realtime hint after offline fetch and receipt response loss', async () => {
  const id = canonicalId(1);
  let online = false;
  let accepted = false;
  const fixture = receiptFixture({
    query: () => online ? success(accepted ? [] : [envelope(id)]) : { data: null, error: Error('offline') },
    rpc: () => {
      if (!accepted) {
        accepted = true;
        throw Error('response lost');
      }
      assert.fail('the next read must observe the accepted receipt');
    },
  });

  assert.equal(await syncIncomingChatDelivery(fixture.dispatch, fixture.isActive, [id]), false);
  assert.deepEqual(fixture.acknowledgements, []);
  online = true;
  assert.equal(await syncIncomingChatDelivery(fixture.dispatch, fixture.isActive), false);
  assert.equal(await syncIncomingChatDelivery(fixture.dispatch, fixture.isActive), true);
  assert.deepEqual(fixture.acknowledgements, [receipt(peer, [id])]);
  assert.equal(fixture.queries.slice(1).some((steps) => steps.some(([method]) => method === 'in')), false);
});

test('a rejected receipt can be retried using the same canonical message ID', async () => {
  const id = canonicalId(1);
  let attempts = 0;
  const fixture = receiptFixture({
    query: () => success([envelope(id)]),
    rpc: () => {
      attempts += 1;
      return { error: attempts === 1 ? Error('receipt temporarily unavailable') : null };
    },
  });

  assert.equal(await syncIncomingChatDelivery(fixture.dispatch, fixture.isActive), false);
  assert.equal(await syncIncomingChatDelivery(fixture.dispatch, fixture.isActive), true);
  assert.deepEqual(fixture.acknowledgements, [receipt(peer, [id]), receipt(peer, [id])]);
});

test('reconnect drains a long backlog using the canonical cursor and bounded receipt requests', async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => envelope(canonicalId(index + 1)));
  const lastId = canonicalId(101);
  const fixture = receiptFixture({ query: (steps) =>
    success(steps.some(([method]) => method === 'gt') ? [envelope(lastId)] : firstPage),
  });

  assert.equal(await syncIncomingChatDelivery(fixture.dispatch, fixture.isActive), true);
  assert.equal(fixture.queries.length, 2);
  assert.deepEqual(fixture.queries[1].at(-1), ['gt', 'id', canonicalId(100)]);
  assert.deepEqual(fixture.acknowledgements, [receipt(peer, firstPage.map(({ id }) => id)), receipt(peer, [lastId])]);
});

test('read acknowledges only exact unique canonical IDs and rejects a retired session', async () => {
  const first = canonicalId(1);
  const later = canonicalId(3);
  const fixture = receiptFixture();
  assert.equal(await acknowledgeChatReceipts(fixture.dispatch, peer, ['local-pending'], true), false);
  assert.equal(await acknowledgeChatReceipts(fixture.dispatch, peer, [later, first, later, 'local'], true), true);
  fixture.switchAccount(otherAccount);
  assert.equal(await acknowledgeChatReceipts(fixture.dispatch, peer, [first], true), false);
  assert.deepEqual(fixture.acknowledgements, [receipt(peer, [later, first], true)]);
});

test('receipt submission preserves ambiguous zero and does not claim positive count is a read', async () => {
  for (const changed of [0, 1]) {
    const fixture = receiptFixture({ rpc: () => ({ data: changed, error: null }) });
    assert.deepEqual(await submitChatReceipts(fixture.dispatch, peer, [canonicalId(1)], true),
      { kind: 'submitted', changed });
  }
});

test('receipt submission distinguishes transient errors, explicit rejection and retired session', async () => {
  const id = canonicalId(1);
  const transient = receiptFixture({ rpc: () => { throw TypeError('network'); } });
  assert.deepEqual(await submitChatReceipts(transient.dispatch, peer, [id], true), { kind: 'retry' });
  const denied = receiptFixture({ rpc: () => ({ error: Object.assign(Error('denied'), { code: '42501' }) }) });
  assert.deepEqual(await submitChatReceipts(denied.dispatch, peer, [id], true), { kind: 'rejected' });
  denied.switchAccount(otherAccount);
  assert.deepEqual(await submitChatReceipts(denied.dispatch, peer, [id], true), { kind: 'retired' });
});

test('receipt failure classification retries known outages and pauses unknown errors', () => {
  for (const error of [{ status: 401 }, { status: 429 }, { status: 503 }, { code: '40001' },
    { code: '08006' }, { code: 'PGRST301' }, new TypeError('fetch failed')]) {
    assert.equal(classifyChatReceiptError(error), 'retry');
  }
  for (const error of [{ code: '22023' }, { code: '23514' }, { code: '42501' }, { code: 'PGRST202' }]) {
    assert.equal(classifyChatReceiptError(error), 'rejected');
  }
  for (const error of [null, {}, { code: 'XX000' }, { status: 403 }, Error('unknown')]) {
    assert.equal(classifyChatReceiptError(error), 'blocked');
  }
});

test('a recovered acknowledgement uses its bound RPC and never falls back on a denial', async () => {
  const generationId = canonicalId(11);
  const targetId = canonicalId(12);
  const permit = canonicalId(13);
  const calls: { name: string; args: unknown }[] = [];
  const dispatch = {
    ownerUserId: owner,
    isCurrent: () => true,
    recovered: { generationId, targetId, permit },
    client: {
      async rpc(name: string, args: unknown) {
        calls.push({ name, args });
        return { error: { code: '42501' } };
      },
    },
  } as unknown as ChatOutboxDispatch;
  assert.equal(await acknowledgeChatReceipts(dispatch, peer, [canonicalId(1)]), false);
  assert.deepEqual(calls, [{ name: 'rpc_chat_recovered_ack_receipts', args: {
    ...receipt(peer, [canonicalId(1)]), p_generation_id: generationId, p_target_id: targetId, p_permit: permit,
  } }]);
});

test('read eligibility accepts visible peer messages and filters synthetic, other, deleted and confirmed rows', () => {
  const candidate: MessageType = {
    id: canonicalId(1),
    senderId: peer,
    text: 'Synthetic visible message',
    timestamp: new Date(createdAt),
    type: 'text',
    reactions: [],
  };
  assert.equal(isVisibleReadReceiptCandidate(candidate, owner, peer), true);
  for (const invalid of [
    { id: 'local-placeholder' },
    { senderId: owner },
    { senderId: secondPeer },
    { type: 'system' as const },
    { deletedForAll: true },
    { canonicalReceipt: { deliveredAt: createdAt, readAt: createdAt } },
  ]) {
    assert.equal(isVisibleReadReceiptCandidate({ ...candidate, ...invalid }, owner, peer), false);
  }
  assert.equal(isVisibleReadReceiptCandidate(candidate, null, peer), false);
  assert.equal(isVisibleReadReceiptCandidate(candidate, owner, owner), false);
  assert.equal(isVisibleReadReceiptCandidate(null, owner, peer), false);
});

test('an older schema can return a persisted message without providing canonical receipt evidence', async () => {
  const id = canonicalId(1);
  const projections: string[] = [];
  const legacyRow = { id, delivered_at: createdAt, is_read: true };
  const result = await selectWithCanonicalReceipts('id,delivered_at,is_read', async (fields) => {
    projections.push(fields);
    return fields.includes('recipient_delivered_at')
      ? { error: { code: '42703', message: 'column messages.recipient_delivered_at does not exist' }, data: null }
      : { error: null, data: [legacyRow] };
  });

  assert.deepEqual(projections, [
    'id,delivered_at,is_read,recipient_delivered_at,recipient_read_at',
    'id,delivered_at,is_read',
  ]);
  assert.deepEqual(result, { error: null, data: [legacyRow] });
});

test('canonical projection leaves unrelated failures intact', async () => {
  for (const error of [
    { code: '42501', message: 'permission denied for messages' },
    { code: '42703', message: 'column messages.deleted_for_all does not exist' },
  ]) {
    let attempts = 0;
    const result = await selectWithCanonicalReceipts('id', async () => {
      attempts += 1;
      return { error };
    });
    assert.equal(attempts, 1);
    assert.equal(result.error, error);
  }
});
