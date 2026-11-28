import assert from 'node:assert/strict';
import test from 'node:test';
import { compareUnreadRevisions, isUnreadRevision, parsePrivateUnreadSnapshot } from '../lib/chat/sync/chat-private-unread-snapshot.ts';

const generation = { generationId: 'generation-a', targetId: 'target-a' };
const snapshot = (revision: string, rows: unknown[]) => ({ ...generation, revision, rows });

test('unread revisions retain PostgreSQL bigint ordering beyond JavaScript integer precision', () => {
  assert.equal(compareUnreadRevisions('9007199254740992', '9007199254740993'), -1);
  assert.equal(compareUnreadRevisions('99', '100'), -1);
  assert.equal(compareUnreadRevisions('9223372036854775807', '9223372036854775807'), 0);
  for (const invalid of ['-1', '01', '', '9223372036854775808', '99999999999999999999']) {
    assert.equal(isUnreadRevision(invalid), false);
    assert.throws(() => compareUnreadRevisions(invalid, '0'));
  }
});

test('snapshot accepts a complete peer set and preserves an authoritative zero', () => {
  assert.deepEqual(parsePrivateUnreadSnapshot(snapshot('17', [
    { peerId: 'peer-b', unread: 0 }, { peerId: 'peer-a', unread: 3 },
  ]), generation, ['peer-a', 'peer-b']), {
    ...generation, revision: '17', rows: [{ peerId: 'peer-b', unread: 0 }, { peerId: 'peer-a', unread: 3 }],
  });
});

test('snapshot rejects stale generations, incomplete sets, duplicates and invalid counts', () => {
  const valid = snapshot('1', [{ peerId: 'peer-a', unread: 0 }, { peerId: 'peer-b', unread: 2 }]);
  assert.equal(parsePrivateUnreadSnapshot(valid, { ...generation, targetId: 'restored-target' }, ['peer-a', 'peer-b']), null);
  assert.equal(parsePrivateUnreadSnapshot(snapshot('1', [{ peerId: 'peer-a', unread: 0 }]), generation, ['peer-a', 'peer-b']), null);
  assert.equal(parsePrivateUnreadSnapshot(snapshot('1', [{ peerId: 'peer-a', unread: 0 }, { peerId: 'peer-a', unread: 1 }]), generation, ['peer-a', 'peer-b']), null);
  assert.equal(parsePrivateUnreadSnapshot(snapshot('1', [{ peerId: 'peer-a', unread: -1 }]), generation, ['peer-a']), null);
  assert.equal(parsePrivateUnreadSnapshot(snapshot('1', [{ peerId: 'peer-a', unread: '1' }]), generation, ['peer-a']), null);
  assert.equal(parsePrivateUnreadSnapshot(valid, generation, ['peer-a', 'peer-a']), null);
});
