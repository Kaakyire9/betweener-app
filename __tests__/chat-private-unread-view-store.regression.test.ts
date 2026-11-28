import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ChatPrivateUnreadViewStore } from '../lib/chat/sync/chat-private-unread-view-store.ts';

const generationId = 'generation';
const targetId = 'target';
const page = (revision: string, peerId: string, unread: number) => ({
  generationId, targetId, revision, rows: [{ peerId, unread }],
});

test('same-revision pages remain usable; a newer revision invalidates older pages', () => {
  const store = new ChatPrivateUnreadViewStore();
  const current = () => true;
  assert.equal(store.publish(page('10', 'a', 0), current), true);
  assert.equal(store.publish(page('10', 'b', 2), current), true);
  assert.deepEqual([...store.getSnapshot().counts], [['a', 0], ['b', 2]]);
  assert.equal(store.publish(page('11', 'b', 3), current), true);
  assert.deepEqual([...store.getSnapshot().counts], [['b', 3]], 'an older page is unknown after owner revision advances');
  assert.equal(store.publish(page('10', 'a', 8), current), false);
  assert.deepEqual([...store.getSnapshot().counts], [['b', 3]]);
  assert.equal(store.publish(page('11', 'a', 1), current), true);
  assert.equal(store.getSnapshot().counts.get('a'), 1, 'new incoming evidence is displayed');
});

test('a retired scope or invalidation makes previously published data unknown', () => {
  const store = new ChatPrivateUnreadViewStore();
  let current = true;
  let changes = 0;
  const unsubscribe = store.subscribe(() => { changes++; });
  store.publish(page('2', 'a', 0), () => current);
  assert.equal(store.getSnapshot().counts.get('a'), 0);
  current = false;
  assert.equal(store.getSnapshot().counts.has('a'), false, 'the final React snapshot rechecks the generation/session lease');
  store.invalidate();
  assert.equal(store.getSnapshot().revision, null);
  assert.equal(store.publish(page('3', 'a', 1), () => current), false);
  assert.equal(changes, 2);
  unsubscribe();
});

test('different generations and contradictory same-revision counts are never merged', () => {
  const store = new ChatPrivateUnreadViewStore();
  const current = () => true;
  assert.equal(store.publish(page('10', 'a', 0), current), true);
  assert.equal(store.publish({ ...page('10', 'b', 4), generationId: 'other' }, current), false);
  assert.equal(store.getSnapshot().revision, null);
  assert.equal(store.getSnapshot().counts.size, 0);

  assert.equal(store.publish(page('10', 'a', 0), current), true);
  assert.equal(store.publish(page('10', 'a', 2), current), false);
  assert.equal(store.getSnapshot().counts.size, 0, 'conflicting evidence removes the old badge');
  assert.equal(store.publish(page('11', 'a', 2), current), true, 'a fresh snapshot can recover');
});
