import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  CANCEL_MEDIA_ASSET, CHAT_MEDIA_ASSET_LIFECYCLE_SCHEMA_SQL, CLAIM_MEDIA_ASSET_CLEANUP,
  COMPLETE_MEDIA_ASSET_CLEANUP, INSERT_MEDIA_PREPARATION_ASSET,
  LIST_POSSIBLE_MEDIA_ASSET_ORPHANS, PUBLISH_MEDIA_ASSET, SETTLE_MEDIA_ASSET_COPY,
  START_MEDIA_ASSET_COPY, mediaAssetActiveTransitionParams, mediaAssetInsertParams,
  mediaAssetSettlementParams, mediaAssetTransitionParams,
} from '../lib/chat/local/chat-media-asset-lifecycle.ts';
import { INSERT_MEDIA_RESERVATION, PROMOTE_MEDIA_RESERVATION, mediaReservationInsertParams,
  mediaReservationWhereParams } from '../lib/chat/local/chat-media-reservation.ts';

const now = '2026-11-26T12:00:00Z';
const asset = { ownerUserId: 'owner', threadId: 'peer', messageId: 'message',
  generationId: 'generation', targetId: 'target', preparationId: 'attempt',
  kind: 'media' as const, assetId: 'asset', stagedUri: 'file://allocated-asset' };

function fixture(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec(`create table if not exists chat_pending_outbox (id text primary key, local_message_id text,
    thread_id text, owner_user_id text, payload_json text, attempt_count integer, max_attempts integer,
    next_retry_at text, status text, error_code text, error_message text, created_at text, updated_at text);
    create table if not exists chat_mutation_generation (owner_user_id text, phase text,
      active_generation_id text, active_target_id text);
    create table if not exists chat_outbox_recovery_quarantine (outbox_id text, owner_user_id text);
    create table if not exists chat_messages (owner_user_id text, body text, metadata_json text);
    create table if not exists chat_message_media (owner_user_id text, local_uri text);
    create table if not exists chat_recovered_messages (owner_user_id text, message_json text);
    ${CHAT_MEDIA_ASSET_LIFECYCLE_SCHEMA_SQL}`);
  return db;
}

function createReservation(db: DatabaseSync) {
  db.exec("insert into chat_mutation_generation values ('owner', 'NORMAL', 'generation', 'target')");
  assert.equal(db.prepare(INSERT_MEDIA_RESERVATION).run(...mediaReservationInsertParams(asset, now, 6)).changes, 1);
}

const insert = (db: DatabaseSync, value = asset) =>
  db.prepare(INSERT_MEDIA_PREPARATION_ASSET).run(...mediaAssetInsertParams(value, now)).changes;
const start = (db: DatabaseSync, value = asset) =>
  db.prepare(START_MEDIA_ASSET_COPY).run(...mediaAssetActiveTransitionParams(value, now)).changes;
const cancel = (db: DatabaseSync, value = asset) =>
  db.prepare(CANCEL_MEDIA_ASSET).run(...mediaAssetTransitionParams(value, now)).changes;
const settle = (db: DatabaseSync, completed: boolean, value = asset) =>
  db.prepare(SETTLE_MEDIA_ASSET_COPY).run(...mediaAssetSettlementParams(value, now, completed)).changes;
const possible = (db: DatabaseSync) => db.prepare(LIST_POSSIBLE_MEDIA_ASSET_ORPHANS).all('owner');
const claim = (db: DatabaseSync, value = asset) =>
  db.prepare(CLAIM_MEDIA_ASSET_CLEANUP).run(...mediaAssetTransitionParams(value, now)).changes;
const complete = (db: DatabaseSync, value = asset) =>
  db.prepare(COMPLETE_MEDIA_ASSET_CLEANUP).run(...mediaAssetTransitionParams(value, now)).changes;

test('allocation is scoped to the reservation and destination cannot be reused', () => {
  const db = fixture();
  try {
    createReservation(db);
    assert.equal(insert(db, { ...asset, generationId: 'other' }), 0);
    assert.equal(insert(db), 1);
    assert.equal(insert(db), 0);
    const other = { ...asset, messageId: 'other-message', assetId: 'other-asset', preparationId: 'other-attempt' };
    assert.equal(db.prepare(INSERT_MEDIA_RESERVATION).run(...mediaReservationInsertParams(other, now, 6)).changes, 1);
    assert.equal(insert(db, other), 0, 'two preparations cannot own the same destination');
    assert.equal(start(db, { ...asset, preparationId: 'stale' }), 0);
    assert.equal(start(db), 1);
    assert.equal(start(db), 0);
    db.exec("update chat_mutation_generation set active_generation_id = 'new'");
    assert.equal(settle(db, true), 1, 'late completion must be recorded in the original generation');
    assert.equal(db.prepare(PUBLISH_MEDIA_ASSET).run(...mediaAssetActiveTransitionParams(asset, now)).changes, 0);
  } finally { db.close(); }
});

test('quarantine stops a previously allocated asset from starting or publishing', () => {
  const db = fixture();
  try {
    createReservation(db); assert.equal(insert(db), 1);
    db.exec("insert into chat_outbox_recovery_quarantine values ('message', 'owner')");
    assert.equal(start(db), 0);
    assert.equal(db.prepare(PUBLISH_MEDIA_ASSET).run(...mediaAssetActiveTransitionParams(asset, now)).changes, 0);
  } finally { db.close(); }
});

test('cancelled native copy remains in flight across restart and late completion cannot publish', () => {
  const directory = mkdtempSync(join(tmpdir(), 'media-ledger-'));
  const path = join(directory, 'chat.db');
  let db = fixture(path);
  try {
    createReservation(db); assert.equal(insert(db), 1); assert.equal(start(db), 1);
    assert.equal(cancel(db), 1); assert.equal(possible(db).length, 0);
    db.close(); db = fixture(path);
    assert.equal(possible(db).length, 0, 'restart cannot imply that native work finished');
    assert.equal(settle(db, true), 1);
    assert.equal(possible(db).length, 1, 'this is an inventory entry, not deletion permission');
    assert.equal(db.prepare(PUBLISH_MEDIA_ASSET).run(...mediaAssetActiveTransitionParams(asset, now)).changes, 0);
    assert.equal(settle(db, true), 0);
  } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('copy failure is uncertain and is never selected as a possible orphan', () => {
  const db = fixture();
  try {
    createReservation(db); insert(db); start(db); cancel(db);
    assert.equal(settle(db, false), 1); assert.equal(possible(db).length, 0);
    assert.equal(db.prepare('select state from chat_media_preparation_assets').get()?.state, 'uncertain');
  } finally { db.close(); }
});

test('asset publication and same-ID reservation promotion roll back together', () => {
  const db = fixture();
  try {
    createReservation(db); insert(db); start(db); settle(db, true);
    const publish = () => db.prepare(PUBLISH_MEDIA_ASSET).run(...mediaAssetActiveTransitionParams(asset, now)).changes;
    db.exec('begin'); assert.equal(publish(), 1); db.exec('rollback');
    assert.equal(db.prepare('select state from chat_media_preparation_assets').get()?.state, 'ready');
    db.exec('begin'); assert.equal(publish(), 1);
    assert.equal(db.prepare(PROMOTE_MEDIA_RESERVATION).run('{"kind":"chat_media_send"}', now,
      ...mediaReservationWhereParams(asset)).changes, 1);
    db.exec('commit');
    assert.equal(cancel(db), 0); assert.equal(possible(db).length, 0);
    assert.equal(db.prepare('select state from chat_media_preparation_assets').get()?.state, 'published');
  } finally { db.close(); }
});

test('cleanup claim holds when any known reference or malformed JSON exists, across owners', () => {
  const db = fixture();
  try {
    createReservation(db); insert(db); start(db); settle(db, true);
    db.prepare('insert into chat_media_preparation_asset_refs values (?, ?)').run('asset', 'other-ref');
    cancel(db);
    assert.equal(claim(db), 0);
    db.exec('delete from chat_media_preparation_asset_refs');
    db.prepare('insert into chat_message_media values (?, ?)').run('another-owner', asset.stagedUri);
    assert.equal(claim(db), 0); db.exec('delete from chat_message_media');
    db.prepare('insert into chat_messages values (?, ?, ?)').run('another-owner', null, JSON.stringify({ nested: [asset.stagedUri] }));
    assert.equal(claim(db), 0); db.exec('delete from chat_messages');
    db.prepare('insert into chat_recovered_messages values (?, ?)').run('another-owner', JSON.stringify({ media: asset.stagedUri }));
    assert.equal(claim(db), 0); db.exec('delete from chat_recovered_messages');
    db.prepare('insert into chat_recovered_messages values (?, ?)').run('another-owner', '{');
    assert.equal(claim(db), 0); db.exec('delete from chat_recovered_messages');
    db.prepare(`insert into chat_pending_outbox values (?, ?, ?, ?, ?, 0, 1, null, 'queued', null, null, ?, ?)`)
      .run('other', 'other', 'other', 'another-owner', JSON.stringify({ parts: [{ localUri: asset.stagedUri }] }), now, now);
    assert.equal(claim(db), 0); db.exec("delete from chat_pending_outbox where id = 'other'");
    assert.equal(claim(db), 1);
  } finally { db.close(); }
});

test('claimed cleanup fences the journalled writer and survives crash around idempotent unlink', () => {
  const directory = mkdtempSync(join(tmpdir(), 'media-reclaim-'));
  const database = join(directory, 'chat.db');
  const stagedPath = join(directory, 'asset.bin');
  const scoped = { ...asset, stagedUri: pathToFileURL(stagedPath).href };
  let db = fixture(database);
  try {
    createReservation(db); assert.equal(insert(db, scoped), 1);
    writeFileSync(stagedPath, 'ciphertext');
    assert.equal(start(db, scoped), 1); assert.equal(cancel(db, scoped), 1);
    assert.equal(claim(db, scoped), 0, 'in-flight native copy cannot be reclaimed');
    assert.equal(settle(db, true, scoped), 1);
    assert.equal(claim(db, scoped), 1);
    assert.equal(start(db, scoped), 0);
    assert.equal(db.prepare(PUBLISH_MEDIA_ASSET).run(...mediaAssetActiveTransitionParams(scoped, now)).changes, 0);
    assert.throws(() => db.prepare('insert into chat_media_preparation_asset_refs values (?, ?)').run('asset', 'late'));
    db.close(); db = fixture(database);
    assert.equal(db.prepare('select state from chat_media_preparation_assets').get()?.state, 'cleanup_claimed');
    unlinkSync(stagedPath);
    assert.equal(existsSync(stagedPath), false);
    db.close(); db = fixture(database);
    assert.equal(claim(db, scoped), 0, 'restart does not invent a second claim');
    assert.equal(complete(db, scoped), 1);
    assert.equal(complete(db, scoped), 0);
  } finally { db.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('failed or timed-out native work never becomes reclaimable by restart or cancellation', () => {
  const db = fixture();
  try {
    createReservation(db); insert(db); start(db); cancel(db);
    assert.equal(claim(db), 0);
    assert.equal(settle(db, false), 1);
    assert.equal(claim(db), 0);
    assert.equal(complete(db), 0);
  } finally { db.close(); }
});

test('a legacy unregistered writer can still add a reference after claim, so unlink remains disabled', () => {
  const db = fixture();
  try {
    createReservation(db); insert(db); cancel(db);
    assert.equal(claim(db), 1);
    db.prepare('insert into chat_message_media values (?, ?)').run('another-owner', asset.stagedUri);
    assert.equal(db.prepare('select count(*) as count from chat_message_media where local_uri = ?')
      .get(asset.stagedUri)?.count, 1);
    // A journal claim alone does not fence the currently installed app's
    // legacy writers or references outside this SQLite database.
  } finally { db.close(); }
});
