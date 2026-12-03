import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  buildPendingOutboxDueQueryParams,
  CHAT_PENDING_OUTBOX_DUE_QUERY,
  outboxConversationHeadPredicate,
} from '../lib/chat/local/chat-outbox-query.ts';

const now = '2026-11-25T10:00:00.000Z';
const future = '2026-11-25T10:10:00.000Z';
const past = '2026-11-25T09:00:00.000Z';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`create table chat_pending_outbox (
    id text primary key, owner_user_id text not null, thread_id text not null,
    status text not null, created_at text not null, updated_at text not null, next_retry_at text, error_code text
  );
  create table chat_outbox_recovery_quarantine (outbox_id text, owner_user_id text, recovery_generation_id text, recovery_target_id text);
  create table chat_mutation_generation (owner_user_id text, phase text, active_generation_id text, active_target_id text);
  create table chat_outbox_sequence (sequence integer primary key autoincrement, outbox_id text unique);
  create trigger sequence_insert after insert on chat_pending_outbox begin
    insert into chat_outbox_sequence(outbox_id) values(new.id);
  end;`);
  const insert = db.prepare('insert into chat_pending_outbox values (?, ?, ?, ?, ?, ?, ?, ?)');
  const add = (id: string, thread: string, created: string, status = 'queued', retry: string | null = null, owner = 'owner') =>
    insert.run(id, owner, thread, status, created, past, retry, null);
  const due = (owner = 'owner', after?: { sequence: number }, limit = 50) =>
    db.prepare(CHAT_PENDING_OUTBOX_DUE_QUERY).all(...buildPendingOutboxDueQueryParams({
      ownerUserId: owner, now, staleSendingBefore: now, after, limit,
    })).map((row) => row.id);
  return { db, add, due };
}

test('R06: held, ambiguous and in-flight heads block only their own conversation', () => {
  const { db, add, due } = fixture();
  try {
    add('a1', 'a', '01', 'queued', future);
    add('a2', 'a', '02');
    add('b1', 'b', '03', 'sending', future);
    add('b2', 'b', '04');
    add('c1', 'c', '05');
    add('d1', 'd', '06', 'failed');
    add('d2', 'd', '07');
    add('e1', 'e', '08', 'cancelled');
    add('e2', 'e', '09');
    assert.deepEqual(due(), ['c1', 'd2', 'e2']);
    db.prepare("update chat_pending_outbox set next_retry_at = null where id = 'a1'").run();
    assert.deepEqual(due(), ['a1', 'a2', 'c1', 'd2', 'e2']);
    db.prepare("update chat_pending_outbox set status = 'sent' where id = 'a1'").run();
    assert.deepEqual(due(), ['a2', 'c1', 'd2', 'e2']);
  } finally { db.close(); }
});

test('R06: eligible rows stay ordered across ties, accounts and pagination', () => {
  const { db, add, due } = fixture();
  try {
    add('a', 'same', '01');
    add('b', 'same', '01');
    add('c', 'other', '01');
    add('d', 'same', '00', 'queued', null, 'other-owner');
    assert.deepEqual(due('owner', undefined, 1), ['a']);
    assert.deepEqual(due('owner', { sequence: 1 }), ['b', 'c']);
    assert.deepEqual(due('other-owner'), ['d']);
    db.prepare("update chat_pending_outbox set status = 'sent' where id = 'a'").run();
    assert.deepEqual(due(), ['b', 'c']);
  } finally { db.close(); }
});

test('R06: a quarantined predecessor blocks later work and blocked retry timestamps do not spin', () => {
  const { db, add, due } = fixture();
  try {
    add('old', 'a', '01');
    add('later', 'a', '02', 'queued', past);
    add('independent', 'b', '03', 'queued', future);
    db.prepare('insert into chat_outbox_recovery_quarantine (outbox_id, owner_user_id) values (?, ?)').run('old', 'owner');
    assert.deepEqual(due(), []);
    const next = db.prepare(`select min(next_retry_at) as due from chat_pending_outbox
      where owner_user_id = ? and status = 'queued' and next_retry_at is not null
      and not exists (select 1 from chat_outbox_recovery_quarantine quarantine
        where quarantine.outbox_id = chat_pending_outbox.id and quarantine.owner_user_id = chat_pending_outbox.owner_user_id)
      and ${outboxConversationHeadPredicate('chat_pending_outbox')}`).get('owner');
    assert.equal(next?.due, future);
  } finally { db.close(); }
});

test('R06: an unresolved media outcome is reconciled before its blocked successors', () => {
  const { db, add, due } = fixture();
  try {
    add('media', 'a', '01', 'failed');
    db.prepare("update chat_pending_outbox set error_code = 'MEDIA_OUTCOME_UNRESOLVED' where id = 'media'").run();
    add('later-text', 'a', '02');
    add('independent', 'b', '03');
    assert.deepEqual(due(), ['media', 'independent']);
    db.prepare("update chat_pending_outbox set next_retry_at = ? where id = 'media'").run(future);
    assert.deepEqual(due(), ['independent']);
    db.prepare("update chat_pending_outbox set next_retry_at = ? where id = 'media'").run(past);
    assert.deepEqual(due(), ['media', 'independent']);
    db.prepare("update chat_pending_outbox set error_code = 'MEDIA_OUTCOME_REJECTED' where id = 'media'").run();
    assert.deepEqual(due(), ['later-text', 'independent']);
  } finally { db.close(); }
});
