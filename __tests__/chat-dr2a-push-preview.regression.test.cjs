const assert = require('node:assert/strict');
const test = require('node:test');
const { readAuthorizedChatPushPreview } = require('../lib/chat/chat-push-preview.ts');

const incoming = { id: 'message', sender_id: 'peer', receiver_id: 'owner', text: 'Current message', deleted_for_all: false };
const peerReaction = { id: 'reaction', user_id: 'peer', message_id: 'message', emoji: '✨' };

function fixture(results, ownerUserId = 'owner', recovered = null) {
  let current = true;
  const operations = [];
  const dispatch = {
    ownerUserId,
    recovered,
    isCurrent: () => current,
    client: {
      from(table) {
        assert.ok(Object.hasOwn(results, table), `unexpected query for ${table}`);
        const filters = {};
        operations.push({ table, filters });
        const query = {
          select: () => query,
          eq(key, value) { filters[key] = value; return query; },
          async maybeSingle() { return { data: await results[table], error: null }; },
        };
        return query;
      },
    },
  };
  return { dispatch, operations, retire() { current = false; } };
}

test('healthy foreground push binds its preview and peer to the current canonical message', async () => {
  const f = fixture({ messages: incoming, message_hides: null });
  const authorized = await readAuthorizedChatPushPreview(f.dispatch, 'message', null);
  assert.deepEqual(authorized, { message: incoming, peerUserId: 'peer', reactionEmoji: null });
  assert.deepEqual(f.operations[1], { table: 'message_hides', filters: { user_id: 'owner', message_id: 'message' } });
});

test('a delayed push for a different account yields no authorized preview, even if a mismatched row is returned', async () => {
  for (const message of [incoming, null]) {
    const f = fixture({ messages: message }, 'replacement-account');
    assert.equal(await readAuthorizedChatPushPreview(f.dispatch, 'message', null), null);
    assert.equal(await readAuthorizedChatPushPreview(f.dispatch, 'message', 'reaction'), null);
    assert.deepEqual(f.operations.map(({ table }) => table), ['messages', 'messages']);
  }
});

test('the reaction is bound to the canonical message, peer actor, and reported reaction ID', async () => {
  const sent = { ...incoming, sender_id: 'owner', receiver_id: 'peer' };
  const f = fixture({ messages: sent, message_hides: null, message_reactions: peerReaction });
  assert.equal(await readAuthorizedChatPushPreview(f.dispatch, 'message', null), null);
  assert.deepEqual(await readAuthorizedChatPushPreview(f.dispatch, 'message', 'reaction'), {
    message: sent, peerUserId: 'peer', reactionEmoji: '✨',
  });
  assert.deepEqual(f.operations.at(-1).filters, { id: 'reaction', user_id: 'peer', message_id: 'message' });
  for (const invalid of [null, { ...peerReaction, user_id: 'other' }, { ...peerReaction, id: 'replaced' }]) {
    const mismatch = fixture({ messages: sent, message_hides: null, message_reactions: invalid });
    assert.equal(await readAuthorizedChatPushPreview(mismatch.dispatch, 'message', 'reaction'), null);
  }
});

test('recovery, deleted and hidden content cannot supply a foreground push preview', async () => {
  const held = fixture({}, 'owner', { generationId: 'restored' });
  assert.equal(await readAuthorizedChatPushPreview(held.dispatch, 'message', null), null);
  assert.equal(held.operations.length, 0);
  const deleted = fixture({ messages: { ...incoming, deleted_for_all: true } });
  assert.equal(await readAuthorizedChatPushPreview(deleted.dispatch, 'message', null), null);
  const tombstone = fixture({ messages: { ...incoming, deleted_at: '2026-11-21T00:00:00Z' } });
  assert.equal(await readAuthorizedChatPushPreview(tombstone.dispatch, 'message', null), null);
  const hidden = fixture({ messages: incoming, message_hides: { id: 'hidden' } });
  assert.equal(await readAuthorizedChatPushPreview(hidden.dispatch, 'message', null), null);
});

test('post-query scope retirement discards a positive preview before returning it', async () => {
  let complete;
  const f = fixture({ messages: incoming, message_hides: new Promise(resolve => { complete = resolve; }) });
  const inFlight = readAuthorizedChatPushPreview(f.dispatch, 'message', null);
  await new Promise(setImmediate);
  assert.equal(f.operations.length, 2);
  f.retire();
  complete(null);
  assert.equal(await inFlight, null);
});
