/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const ts = require('typescript');
const { createNativeSessionOwner } = require('../lib/auth/native-session-owner.ts');

const alice = '11111111-1111-4111-8111-111111111111';
const bob = '22222222-2222-4222-8222-222222222222';
const firstSession = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const secondSession = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const thirdSession = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const now = 1_800_000_000_000;
const validExpiry = now / 1_000 + 60;

const session = (userId, sessionId, expiry = validExpiry) => {
  const claims = Buffer.from(JSON.stringify({
    sub: userId,
    session_id: sessionId,
    exp: expiry,
  })).toString('base64url');
  return { user: { id: userId }, access_token: `fixture.${claims}.signature` };
};
const createChatOwner = () => createNativeSessionOwner(() => now, {
  recoverableSuspension: true,
});

test('temporary auth loss and expiry require a fresh Chat generation on recovery', () => {
  const auth = createChatOwner();
  auth.accept(session(alice, firstSession));
  const original = auth.owner.snapshot();
  const refreshed = session(alice, firstSession, validExpiry + 60);
  auth.accept(refreshed);
  assert.equal(auth.owner.snapshot(), original);
  assert.equal(auth.owner.accessToken(original), refreshed.access_token);

  auth.accept(null);
  assert.equal(auth.owner.snapshot(), null);
  assert.throws(() => auth.owner.accessToken(original));
  auth.accept(refreshed);
  const recovered = auth.owner.snapshot();
  assert.equal(recovered.userId, alice);
  assert.notEqual(recovered.generation, original.generation);

  auth.accept(session(alice, firstSession, now / 1_000 + 10));
  assert.equal(auth.owner.snapshot(), null);
  auth.accept(refreshed);
  assert.notEqual(auth.owner.snapshot().generation, recovered.generation);
  assert.throws(() => auth.owner.accessToken(recovered));
});

test('an old session cannot revive Chat work after explicit logout or an account switch', () => {
  const auth = createChatOwner();
  auth.accept(session(alice, firstSession));
  const original = auth.owner.snapshot();
  auth.accept(null);
  auth.invalidate();
  auth.accept(session(alice, firstSession));
  assert.equal(auth.owner.snapshot(), null);

  auth.accept(session(bob, secondSession));
  const bobSnapshot = auth.owner.snapshot();
  auth.accept(session(alice, firstSession));
  assert.equal(auth.owner.snapshot(), bobSnapshot);

  auth.accept(session(alice, thirdSession));
  assert.equal(auth.owner.snapshot().userId, alice);
  assert.throws(() => auth.owner.accessToken(original));
  assert.throws(() => auth.owner.accessToken(bobSnapshot));
});

function loadChatSqlite(db) {
  const appRoot = path.resolve(__dirname, '..');
  const adapter = {
    execAsync: async (sql) => db.exec(sql),
    runAsync: async (sql, ...args) => db.prepare(sql).run(...args),
    getAllAsync: async (sql, ...args) => db.prepare(sql).all(...args),
    getFirstAsync: async (sql, ...args) => db.prepare(sql).get(...args),
    async withTransactionAsync(task) {
      db.exec('begin');
      try {
        await task();
        db.exec('commit');
      } catch (error) {
        db.exec('rollback');
        throw error;
      }
    },
  };
  const mocks = {
    'expo-sqlite': { openDatabaseAsync: async () => adapter },
    '@/lib/chat/local/chat-migrations': {
      runChatMigrations: async () => db.exec(load('@/lib/chat/local/chat-schema').CHAT_SCHEMA_SQL),
    },
    '@/lib/telemetry/sentry': { captureException() {}, captureMessage() {} },
  };
  const modules = new Map();
  const sandboxRuntime = {};
  function load(name) {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    assert.ok(name.startsWith('@/'), `Unexpected fixture dependency ${name}`);
    if (modules.has(name)) return modules.get(name).exports;
    const module = { exports: {} };
    modules.set(name, module);
    const filename = path.join(appRoot, `${name.slice(2)}.ts`);
    const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    compileFunction(outputText, ['module', 'exports', 'require', 'globalThis'], {
      filename,
    })(module, module.exports, load, sandboxRuntime);
    return module.exports;
  }
  return load('@/lib/storage/sqlite');
}

test('ordinary account cleanup retains owner-scoped pending pairs and file references', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const sqlite = loadChatSqlite(db);
  await sqlite.initLocalChatDb();

  const createMessage = db.prepare(`
    insert into chat_messages (id, local_id, thread_id, owner_user_id, sender_user_id,
      body, status, direction, created_at, local_updated_at)
    values (?, ?, 'thread', ?, ?, ?, ?, ?, ?, ?)
  `);
  const createOutbox = db.prepare(`
    insert into chat_pending_outbox
      (id, local_message_id, thread_id, owner_user_id, payload_json, status, created_at, updated_at)
    values (?, ?, 'thread', ?, ?, ?, ?, ?)
  `);
  const createMedia = db.prepare(`
    insert into chat_message_media
      (id, message_id, thread_id, owner_user_id, media_type, local_uri, created_at, updated_at)
    values (?, ?, 'thread', ?, 'image', ?, ?, ?)
  `);
  const when = '2026-01-01T12:00:00.000Z';
  const later = '2026-01-02T12:00:00.000Z';
  const file = 'file:///test-account-A-staging/photo.jpg';
  createMessage.run('draft-A', 'draft-A', alice, alice, 'pending draft', 'pending', 'outgoing', when, when);
  createMessage.run('old-message', null, alice, bob, 'old remote text', 'read', 'incoming', later, later);
  createMessage.run('draft-B', 'draft-B', bob, bob, 'other account pending', 'pending', 'outgoing', when, when);
  createOutbox.run('outbox-A', 'draft-A', alice, JSON.stringify({ localUri: file }), 'sending', when, when);
  createOutbox.run('outbox-terminal', 'old-message', alice, '{}', 'sent', when, when);
  createOutbox.run('outbox-B', 'draft-B', bob, '{}', 'queued', when, when);
  createMedia.run('pending-file', 'draft-A', alice, file, when, when);
  createMedia.run('old-file', 'old-message', alice, 'file:///test-old-photo', when, when);
  const holdGeneration = db.prepare(`
    insert into chat_mutation_generation (owner_user_id, phase, observed_generation_id, observed_target_id)
    values (?, 'RECOVERY_BLOCKED', ?, ?)
  `);
  holdGeneration.run(alice, 'generation-a', 'target');
  holdGeneration.run(bob, 'generation-b', 'target');
  const observation = db.prepare(`insert into chat_qualified_read_observations
    (owner_user_id, generation_id, target_id, peer_user_id, message_id, qualified_at) values (?, 'g', 't', 'p', 'm', ?)`);
  observation.run(alice, when);
  observation.run(bob, when);
  const snapshot = db.prepare(`insert into chat_read_preference_snapshots
    (owner_user_id, generation_id, target_id, local_change_epoch, local_change_pending, enabled, revision, desired_enabled)
    values (?, 'g', 't', ?, ?, ?, ?, ?)`);
  snapshot.run(alice, 4, 1, 1, '7', 0);
  snapshot.run(bob, 8, 0, 1, '9', null);
  const unreadSnapshot = db.prepare(`insert into chat_private_unread_snapshots
    (owner_user_id, peer_user_id, generation_id, target_id, server_revision, local_epoch, unread_count)
    values (?, 'peer', 'g', 't', '1', 0, 2)`);
  unreadSnapshot.run(alice);
  unreadSnapshot.run(bob);
  db.prepare('insert or ignore into chat_private_unread_local_epoch(owner_user_id, epoch) values (?, 1)').run(bob);
  const unread = db.prepare('select unread_count from chat_private_unread_snapshots where owner_user_id = ?');
  const unreadEpoch = db.prepare('select epoch from chat_private_unread_local_epoch where owner_user_id = ?');
  assert.ok(unreadEpoch.get(alice));
  assert.ok(unreadEpoch.get(bob));
  const generation = db.prepare('select phase, observed_generation_id from chat_mutation_generation where owner_user_id = ?');
  const quarantine = db.prepare('select outbox_id from chat_outbox_recovery_quarantine where owner_user_id = ?');
  db.prepare(`
    insert into chat_threads
      (id, owner_user_id, last_message_id, last_activity_preview, last_activity_at, local_updated_at)
    values ('thread', ?, 'old-message', 'old private activity', ?, ?)
  `).run(alice, later, later);

  await sqlite.resetChatDbForUserSignOut(alice, { preservePendingSends: true });

  const outbox = db.prepare('select id, payload_json, status from chat_pending_outbox where owner_user_id = ?');
  assert.equal(outbox.all(alice).length, 1);
  assert.equal(outbox.get(alice).id, 'outbox-A');
  assert.equal(outbox.get(alice).status, 'sending');
  assert.equal(JSON.parse(outbox.get(alice).payload_json).localUri, file);
  assert.equal(outbox.get(bob).id, 'outbox-B');
  assert.equal(db.prepare('select id from chat_messages where owner_user_id = ?').get(alice).id, 'draft-A');
  assert.equal(db.prepare('select local_uri from chat_message_media where owner_user_id = ?').get(alice).local_uri, file);
  const thread = db.prepare('select last_message_id, last_activity_preview from chat_threads where owner_user_id = ?').get(alice);
  assert.equal(thread.last_message_id, 'draft-A');
  assert.equal(thread.last_activity_preview, null);
  assert.equal(generation.get(alice).phase, 'RECOVERY_BLOCKED');
  assert.equal(generation.get(bob).observed_generation_id, 'generation-b');
  assert.equal(quarantine.get(alice).outbox_id, 'outbox-A');
  assert.equal(quarantine.get(bob).outbox_id, 'outbox-B');
  const readObservations = db.prepare('select count(*) as n from chat_qualified_read_observations where owner_user_id = ?');
  assert.equal(readObservations.get(alice).n, 1);
  assert.equal(readObservations.get(bob).n, 1);
  const preference = db.prepare(`select local_change_epoch as epoch, local_change_pending as pending, enabled, revision, desired_enabled as desired
    from chat_read_preference_snapshots where owner_user_id = ?`);
  assert.deepEqual({ ...preference.get(alice) }, { epoch: 5, pending: 1, enabled: null, revision: null, desired: 0 });
  assert.deepEqual({ ...preference.get(bob) }, { epoch: 8, pending: 0, enabled: 1, revision: '9', desired: null });
  assert.equal(unread.get(alice), undefined);
  assert.equal(unreadEpoch.get(alice), undefined);
  assert.equal(unread.get(bob).unread_count, 2);
  assert.ok(unreadEpoch.get(bob));

  await sqlite.resetChatDbForUserSignOut(alice);
  assert.deepEqual(outbox.all(alice), []);
  assert.equal(outbox.get(bob).id, 'outbox-B');
  assert.equal(db.prepare('select count(*) as count from chat_message_media where owner_user_id = ?').get(alice).count, 0);
  assert.equal(generation.get(alice), undefined);
  assert.equal(generation.get(bob).observed_generation_id, 'generation-b');
  assert.equal(quarantine.get(alice), undefined);
  assert.equal(quarantine.get(bob).outbox_id, 'outbox-B');
  assert.equal(readObservations.get(alice).n, 0);
  assert.equal(readObservations.get(bob).n, 1);
  assert.deepEqual({ ...preference.get(alice) }, { epoch: 6, pending: 1, enabled: null, revision: null, desired: 0 });
  await sqlite.clearChatDataForUser(alice);
  assert.equal(preference.get(alice), undefined, 'account erasure removes its pending fence');
  assert.deepEqual({ ...preference.get(bob) }, { epoch: 8, pending: 0, enabled: 1, revision: '9', desired: null });
  assert.equal(unread.get(alice), undefined);
  assert.equal(unreadEpoch.get(alice), undefined);
  assert.equal(unread.get(bob).unread_count, 2);
  assert.ok(unreadEpoch.get(bob));
});
