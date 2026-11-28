import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL } from '../lib/chat/local/chat-outbox-sequence.ts';

test('R06: migration backfill is deterministic, idempotent and preserves legacy queue order', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`create table chat_pending_outbox(id text primary key, created_at text not null);
      insert into chat_pending_outbox values ('z', '01'), ('a', '01'), ('b', '02');`);
    db.exec(CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL);
    db.exec(CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL);
    assert.deepEqual(db.prepare('select outbox_id from chat_outbox_sequence order by sequence').all()
      .map((row) => row.outbox_id), ['a', 'z', 'b']);
    // An old writer that knows only the original outbox schema still gets a sequence.
    db.prepare('insert into chat_pending_outbox values (?, ?)').run('new', '00');
    assert.deepEqual(db.prepare('select outbox_id from chat_outbox_sequence order by sequence').all()
      .map((row) => row.outbox_id), ['a', 'z', 'b', 'new']);
  } finally { db.close(); }
});

test('R06: rolling back migration DDL retains the legacy outbox and can be retried', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("create table chat_pending_outbox(id text primary key, created_at text not null); insert into chat_pending_outbox values ('draft', '01'); begin;");
    db.exec(CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL);
    db.exec('rollback');
    assert.equal(db.prepare("select count(*) as n from sqlite_master where name = 'chat_outbox_sequence'").get()?.n, 0);
    assert.equal(db.prepare('select count(*) as n from chat_pending_outbox').get()?.n, 1);
    db.exec('begin');
    db.exec(CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL);
    db.exec('commit');
    assert.equal(db.prepare('select outbox_id from chat_outbox_sequence').get()?.outbox_id, 'draft');
  } finally { db.close(); }
});

test('R06: order survives restart, rollback, normal upsert, deletion and foreign-key cascade', () => {
  const directory = mkdtempSync(join(tmpdir(), 'betweener-outbox-sequence-'));
  const filename = join(directory, 'chat.sqlite');
  let db = new DatabaseSync(filename);
  try {
    db.exec(`pragma foreign_keys = on;
      create table chat_pending_outbox(id text primary key, created_at text not null);`);
    db.exec(CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL);
    db.exec(`insert into chat_pending_outbox values ('first', '01'), ('second', '01');
      begin; insert into chat_pending_outbox values ('rolled-back', '00'); rollback;
      insert into chat_pending_outbox values ('first', 'changed')
        on conflict(id) do update set created_at = excluded.created_at;`);
    db.close();
    db = new DatabaseSync(filename);
    db.exec('pragma foreign_keys = on');
    assert.deepEqual(db.prepare('select outbox_id from chat_outbox_sequence order by sequence').all()
      .map((row) => row.outbox_id), ['first', 'second']);
    db.exec("delete from chat_pending_outbox where id = 'first'; insert into chat_pending_outbox values ('third', '00');");
    assert.deepEqual(db.prepare('select outbox_id from chat_outbox_sequence order by sequence').all()
      .map((row) => row.outbox_id), ['second', 'third']);
    assert.equal(db.prepare('pragma foreign_key_check').all().length, 0);
  } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('R06: insert-or-replace leaves one consistent sequence mapping with either foreign-key setting', () => {
  for (const foreignKeys of ['on', 'off']) {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`pragma foreign_keys = ${foreignKeys};
        create table chat_pending_outbox(id text primary key, created_at text not null);`);
      db.exec(CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL);
      db.exec(`insert into chat_pending_outbox values ('one', '01'), ('two', '01');
        insert or replace into chat_pending_outbox values ('one', '02');`);
      assert.equal(db.prepare("select count(*) as n from chat_outbox_sequence where outbox_id = 'one'").get()?.n, 1);
      assert.equal(db.prepare('select count(*) as n from chat_pending_outbox').get()?.n, 2);
      assert.equal(db.prepare('pragma foreign_key_check').all().length, 0);
    } finally { db.close(); }
  }
});

test('R06: owner erasure removes only its sequence mappings, with foreign keys on or off', () => {
  for (const foreignKeys of ['on', 'off']) {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`pragma foreign_keys = ${foreignKeys};
        create table chat_pending_outbox(id text primary key, owner_user_id text not null, created_at text not null);`);
      db.exec(CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL);
      db.exec(`insert into chat_pending_outbox values ('a1', 'alice', '01'), ('b1', 'bob', '01'), ('a2', 'alice', '01');
        delete from chat_pending_outbox where owner_user_id = 'alice';`);
      assert.deepEqual(db.prepare('select outbox_id from chat_outbox_sequence order by sequence').all()
        .map((row) => row.outbox_id), ['b1']);
      assert.equal(db.prepare('pragma foreign_key_check').all().length, 0);
    } finally { db.close(); }
  }
});
