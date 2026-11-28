import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchPrivateUnreadCounts } from '../lib/chat/sync/chat-private-unread.ts';

const run = (fetchRows: () => PromiseLike<{ data: unknown; error: unknown }>, isCurrent = () => true, timeoutMs = 50) =>
  fetchPrivateUnreadCounts({ peerIds: ['peer-a'], fetchRows, isCurrent, timeoutMs });

test('accepts a valid count from the requested peer without interpreting privacy', async () => {
  assert.deepEqual(await run(async () => ({ data: [{ peer_id: 'peer-a', unread_count: '2' }], error: null })), {
    status: 'available', rows: [{ peerId: 'peer-a', unread: 2 }],
  });
});

test('error, missing response and malformed counts do not become zero', async () => {
  assert.deepEqual(await run(async () => ({ data: null, error: { code: 'sensitive' } })),
    { status: 'unavailable', reason: 'request_error' });
  assert.deepEqual(await run(async () => { throw new Error('sensitive'); }),
    { status: 'unavailable', reason: 'request_error' });
  for (const response of [
    { data: null, error: null },
    { data: [], error: null },
    { data: [{ peer_id: 'peer-a', unread_count: null }], error: null },
    { data: [{ peer_id: 'peer-a', unread_count: ' ' }], error: null },
    { data: [{ peer_id: 'peer-b', unread_count: 0 }], error: null },
    { data: [{ peer_id: 'peer-a', unread_count: 0 }, { peer_id: 'peer-a', unread_count: 1 }], error: null },
  ]) assert.deepEqual(await run(async () => response), { status: 'unavailable', reason: 'invalid_response' });
});

test('a partial batch is unavailable rather than a mixture of private and legacy counts', async () => {
  const result = await fetchPrivateUnreadCounts({
    peerIds: ['peer-a', 'peer-b'],
    isCurrent: () => true,
    fetchRows: async () => ({ data: [{ peer_id: 'peer-a', unread_count: 0 }], error: null }),
    timeoutMs: 50,
  });
  assert.deepEqual(result, { status: 'unavailable', reason: 'invalid_response' });
});

test('duplicate requested peers need only one row, matching the database contract', async () => {
  const result = await fetchPrivateUnreadCounts({
    peerIds: ['peer-a', 'peer-a'],
    isCurrent: () => true,
    fetchRows: async () => ({ data: [{ peer_id: 'peer-a', unread_count: 1 }], error: null }),
    timeoutMs: 50,
  });
  assert.deepEqual(result, { status: 'available', rows: [{ peerId: 'peer-a', unread: 1 }] });
});

test('timeout cannot be turned into a successful result by a late response', async () => {
  let finish!: (value: { data: unknown; error: unknown }) => void;
  const request = new Promise<{ data: unknown; error: unknown }>((resolve) => { finish = resolve; });
  const result = await run(() => request, () => true, 5);
  assert.deepEqual(result, { status: 'unavailable', reason: 'timeout' });
  finish({ data: [{ peer_id: 'peer-a', unread_count: 0 }], error: null });
  await request;
  assert.deepEqual(result, { status: 'unavailable', reason: 'timeout' });
});

test('session switch while waiting discards an otherwise valid response', async () => {
  let current = true;
  assert.deepEqual(await run(async () => {
    current = false;
    return { data: [{ peer_id: 'peer-a', unread_count: 0 }], error: null };
  }, () => current), { status: 'outdated' });
});
