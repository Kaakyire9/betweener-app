import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectPrivateUnreadForList } from '../lib/chat/list/chat-private-unread-projection.ts';

test('unavailable evidence stays unknown instead of restoring a legacy unread badge', () => {
  const rows = [{ id: 'a', matchedUser: { userId: 'a' }, unreadCount: 6 }];
  assert.equal(projectPrivateUnreadForList(rows, new Map(), false), rows);
  assert.deepEqual(projectPrivateUnreadForList(rows, new Map(), true), [{ ...rows[0], unreadCount: 0, unreadKnown: false }]);
  assert.deepEqual(projectPrivateUnreadForList(rows, new Map([['a', 0]]), true), [{ ...rows[0], unreadCount: 0, unreadKnown: true }]);
  assert.deepEqual(projectPrivateUnreadForList(rows, new Map([['a', 1]]), true), [{ ...rows[0], unreadCount: 1, unreadKnown: true }]);
});
