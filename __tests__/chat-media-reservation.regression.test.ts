import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL } from '../lib/chat/local/chat-outbox-sequence.ts';
import { buildPendingOutboxDueQueryParams, CHAT_PENDING_OUTBOX_DUE_QUERY } from '../lib/chat/local/chat-outbox-query.ts';
import { CANCEL_MEDIA_RESERVATION, INSERT_MEDIA_RESERVATION, PROMOTE_MEDIA_RESERVATION,
  beginMediaPreparation, beginMediaReservationInsertion, isMediaPreparationActive,
  isMediaReservationEnabled, isMediaReservationInserting, mediaReservationInsertParams, mediaReservationWhereParams,
  validatePreparedMediaPayload } from '../lib/chat/local/chat-media-reservation.ts';

const now = '2026-11-26T12:00:00.000Z';
const scope = { ownerUserId: 'owner', threadId: 'peer', messageId: 'media', generationId: 'gen', targetId: 'target', preparationId: 'attempt', kind: 'media' as const };
const prepared = JSON.stringify({ kind: 'chat_media_send', senderId: 'owner', receiverId: 'peer', clientMessageId: 'media', localUri: 'file://staged' });

test('marker creation remains disabled until installed-client compatibility is qualified', () => {
  assert.equal(isMediaReservationEnabled(), false);
});

test('a repeated release cannot clear a later insertion or preparation fence', () => {
  const firstInsertion = beginMediaReservationInsertion(scope.ownerUserId, scope.threadId);
  const firstPreparation = beginMediaPreparation(scope.ownerUserId, scope.messageId);
  assert.ok(firstInsertion && firstPreparation);
  firstInsertion(); firstPreparation();
  const secondInsertion = beginMediaReservationInsertion(scope.ownerUserId, scope.threadId);
  const secondPreparation = beginMediaPreparation(scope.ownerUserId, scope.messageId);
  assert.ok(secondInsertion && secondPreparation);
  try {
    firstInsertion(); firstPreparation();
    assert.equal(isMediaReservationInserting(scope.ownerUserId, scope.threadId), true);
    assert.equal(isMediaPreparationActive(scope), true);
    assert.equal(beginMediaReservationInsertion(scope.ownerUserId, scope.threadId), null);
    assert.equal(beginMediaPreparation(scope.ownerUserId, scope.messageId), null);
  } finally {
    secondInsertion(); secondPreparation();
  }
  assert.equal(isMediaReservationInserting(scope.ownerUserId, scope.threadId), false);
  assert.equal(isMediaPreparationActive(scope), false);
});

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`create table chat_pending_outbox(id text primary key, local_message_id text, thread_id text, owner_user_id text,
    payload_json text, attempt_count integer, max_attempts integer, next_retry_at text, status text,
    error_code text, error_message text, created_at text, updated_at text);
    create table chat_mutation_generation(owner_user_id text, phase text, active_generation_id text, active_target_id text);
    create table chat_outbox_recovery_quarantine(outbox_id text, owner_user_id text, recovery_generation_id text, recovery_target_id text);
    insert into chat_mutation_generation values ('owner','NORMAL','gen','target');`);
  db.exec(CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL);
  const reserve = () => db.prepare(INSERT_MEDIA_RESERVATION).run(...mediaReservationInsertParams(scope, now, 6)).changes;
  const add = (id: string, thread: string) => db.prepare(`insert into chat_pending_outbox values (?, ?, ?, 'owner', '{}', 0, 6, null, 'queued', null, null, ?, ?)`).run(id, id, thread, now, now);
  const due = () => db.prepare(CHAT_PENDING_OUTBOX_DUE_QUERY).all(...buildPendingOutboxDueQueryParams({ ownerUserId: 'owner', now, staleSendingBefore: now, limit: 50 })).map((row) => row.id);
  return { db, reserve, add, due };
}

test('reservation keeps its sequence, blocks its own thread and is never eligible for dispatch', () => {
  const { db, reserve, add, due } = fixture();
  try {
    assert.equal(reserve(), 1); assert.equal(reserve(), 0);
    add('later', 'peer'); add('other', 'other');
    assert.deepEqual(due(), ['other']);
    validatePreparedMediaPayload(scope, prepared);
    assert.equal(db.prepare(PROMOTE_MEDIA_RESERVATION).run(prepared, now, ...mediaReservationWhereParams(scope)).changes, 1);
    assert.deepEqual(due(), ['media', 'later', 'other']);
    assert.equal(db.prepare('select sequence from chat_outbox_sequence where outbox_id = ?').get('media')?.sequence, 1);
    assert.equal(db.prepare(PROMOTE_MEDIA_RESERVATION).run(prepared, now, ...mediaReservationWhereParams(scope)).changes, 0);
  } finally { db.close(); }
});

test('cancellation, generation changes, quarantine and stale attempts fence late promotion', () => {
  for (const fence of ['cancel', 'generation', 'quarantine', 'attempt']) {
    const { db, reserve, add, due } = fixture();
    try {
      reserve(); add('later', 'peer');
      if (fence === 'cancel') {
        assert.equal(db.prepare(CANCEL_MEDIA_RESERVATION).run(now, ...mediaReservationWhereParams(scope)).changes, 1);
        assert.deepEqual(due(), ['later']);
      } else if (fence === 'generation') db.exec("update chat_mutation_generation set active_generation_id = 'new'");
      else if (fence === 'quarantine') db.exec("insert into chat_outbox_recovery_quarantine values ('media','owner','new','target')");
      const expected = fence === 'attempt' ? { ...scope, preparationId: 'stale' } : scope;
      assert.equal(db.prepare(PROMOTE_MEDIA_RESERVATION).run(prepared, now, ...mediaReservationWhereParams(expected)).changes, 0);
    } finally { db.close(); }
  }
});

test('view-once payload requires encrypted material and the original scoped identity', () => {
  const privateScope = { ...scope, kind: 'view_once' as const };
  assert.throws(() => validatePreparedMediaPayload(privateScope, prepared));
  assert.throws(() => validatePreparedMediaPayload(privateScope, JSON.stringify({ kind: 'chat_view_once_send', senderId: 'owner', receiverId: 'peer', clientMessageId: 'media', localUri: 'file://plain' })));
  assert.throws(() => validatePreparedMediaPayload(scope, JSON.stringify({ kind: 'chat_media_send', senderId: 'other', receiverId: 'peer', clientMessageId: 'media', localUri: 'file://staged' })));
  validatePreparedMediaPayload(privateScope, JSON.stringify({ kind: 'chat_view_once_send', senderId: 'owner', receiverId: 'peer', clientMessageId: 'media', localUri: 'file://encrypted', encryptedMediaAlg: 'nacl-secretbox', encryptedKeySender: 'a', encryptedKeyReceiver: 'b', encryptedKeyNonce: 'c', encryptedMediaNonce: 'd', senderPublicKey: 'e' }));
});
