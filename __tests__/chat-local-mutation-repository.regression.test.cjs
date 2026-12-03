/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const alice = '11111111-1111-4111-8111-111111111111';
const bob = '22222222-2222-4222-8222-222222222222';
const peer = '33333333-3333-4333-8333-333333333333';
const at = '2026-01-01T12:00:00.000Z';
const ids = [1, 2, 3].map((value) => `44444444-4444-4444-8444-00000000000${value}`);
const compiled = new Map();

function fixture(t, { afterAsyncWrite = async () => {}, beforeCommit = () => {}, onDisk = false } = {}) {
  const directory = onDisk ? fs.mkdtempSync(path.join(os.tmpdir(), 'chat-mutation-')) : null;
  const filename = directory ? path.join(directory, 'cache.db') : ':memory:';
  let database = new DatabaseSync(filename);
  t.after(() => {
    database.close();
    if (directory) {
      fs.unlinkSync(filename);
      fs.rmdirSync(directory);
    }
  });
  let schedule = Promise.resolve();
  const db = {
    async execAsync(sql) { database.exec(sql); },
    runSync: (sql, ...params) => database.prepare(sql).run(...params),
    getFirstSync: (sql, ...params) => database.prepare(sql).get(...params) ?? null,
    getAllSync: (sql, ...params) => database.prepare(sql).all(...params),
    async runAsync(sql, ...params) {
      const result = db.runSync(sql, ...params);
      await afterAsyncWrite(sql);
      return result;
    },
    async getFirstAsync(sql, ...params) { return db.getFirstSync(sql, ...params); },
    async getAllAsync(sql, ...params) { return db.getAllSync(sql, ...params); },
    async withTransactionAsync(task) {
      database.exec('begin');
      try {
        await task();
        beforeCommit();
        database.exec('commit');
      } catch (error) {
        database.exec('rollback');
        throw error;
      }
    },
  };
  const mocks = {
    'react-native': { Platform: { OS: 'android' } },
    '@/lib/telemetry/sentry': { captureException() {}, captureMessage() {} },
    '@/lib/storage/sqlite': {
      getChatDb: async () => db,
      isChatDatabaseLockedError: () => false,
      runSerializedChatDbOperation(task) {
        const operation = schedule.then(task);
        schedule = operation.catch(() => {});
        return operation;
      },
      async withSerializedChatDbTransaction(task) {
        const operation = schedule.then(() => db.withTransactionAsync(() => task(db)));
        schedule = operation.catch(() => {});
        await operation;
      },
    },
  };
  function loadRepository() {
    const modules = new Map();
    function load(file) {
      const absolute = path.resolve(root, file.endsWith('.ts') ? file : `${file}.ts`);
      if (modules.has(absolute)) return modules.get(absolute).exports;
      if (!compiled.has(absolute)) {
        const { outputText } = ts.transpileModule(fs.readFileSync(absolute, 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
        });
        compiled.set(absolute, compileFunction(outputText, [
          'require', 'module', 'exports', '__DEV__',
        ], { filename: absolute }));
      }
      const module = { exports: {} };
      modules.set(absolute, module);
      const requireFixture = (name) => {
        if (Object.hasOwn(mocks, name)) return mocks[name];
        if (name.startsWith('@/')) return load(name.slice(2));
        if (name.startsWith('.')) return load(path.resolve(path.dirname(absolute), name));
        throw new Error(`Unexpected local repository dependency: ${name}`);
      };
      compiled.get(absolute)(requireFixture, module, module.exports, false);
      return module.exports;
    }
    database.exec(load('lib/chat/local/chat-schema').CHAT_SCHEMA_SQL);
    return {
      repository: load('lib/chat/local/chat-repository').ChatRepository,
      loadModule: load,
      schemaVersion: load('lib/chat/local/chat-schema').CHAT_SCHEMA_VERSION,
      historicalRecovery: () => load('lib/chat/sync/chat-historical-recovery'),
      runMigrations: () => load('lib/chat/local/chat-migrations').runChatMigrations(db),
    };
  }
  const opened = loadRepository();
  return {
    ...opened, get database() { return database; },
    reopenHistoricalRecovery: () => loadRepository().historicalRecovery(),
    restart() {
      assert.ok(onDisk, 'a restart must reopen a durable database');
      database.close();
      database = new DatabaseSync(filename);
      return loadRepository().repository;
    },
  };
}

const message = (id, overrides = {}) => ({
  id, local_id: null, thread_id: peer, owner_user_id: alice,
  sender_user_id: peer, receiver_user_id: alice, body: 'Synthetic message',
  message_type: 'text', status: 'delivered', direction: 'incoming', created_at: at,
  server_created_at: at, edited_at: null, deleted_at: null, reply_to_message_id: null,
  is_view_once: 0, local_only: 0, error_code: null, metadata_json: null,
  remote_updated_at: at, local_updated_at: at, ...overrides,
});

test('view-once open attempts persist one resumable identity and clear only on completion', async (t) => {
  const f = fixture(t);
  const repo = f.repository;
  const messageId = ids[0];
  const firstAttempt = '55555555-5555-4555-8555-555555555551';
  const secondAttempt = '55555555-5555-4555-8555-555555555552';
  const firstExpiry = new Date(Date.now() + 60_000).toISOString();

  assert.deepEqual(
    await repo.getOrCreateViewOnceOpenAttempt(alice, peer, messageId, firstAttempt, firstExpiry),
    { attemptId: firstAttempt, expiresAt: firstExpiry },
  );
  assert.deepEqual(
    await repo.getOrCreateViewOnceOpenAttempt(
      alice, peer, messageId, secondAttempt, new Date(Date.now() + 120_000).toISOString(),
    ),
    { attemptId: firstAttempt, expiresAt: firstExpiry },
    'a concurrent retry must reuse the first durable attempt',
  );

  assert.equal(await repo.completeViewOnceOpenAttempt(alice, peer, messageId, secondAttempt), false);
  assert.equal(await repo.completeViewOnceOpenAttempt(alice, peer, messageId, firstAttempt), true);
  const [status] = await repo.getViewOnceStatuses(alice, [messageId]);
  assert.equal(status.viewed_by_me, 1);
  assert.equal(status.open_attempt_id, null);
  assert.equal(status.open_attempt_expires_at, null);
});

test('private unread snapshots fence local changes, stale revisions and generations across restart', async (t) => {
  const f = fixture(t, { onDisk: true });
  const store = f.loadModule('lib/chat/local/chat-private-unread-store');
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  const snapshot = (revision, unread) => ({ ...generation, revision, rows: [{ peerId: peer, unread }] });
  const staleTicket = await store.beginPrivateUnreadSnapshot(alice, generation, [peer], active);
  f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`).run(ids[0], peer, alice, peer, alice, at, at);
  assert.equal(await store.commitPrivateUnreadSnapshot(staleTicket, snapshot('1', 0), active), 'local_changed', 'late snapshot cannot hide a locally arrived message');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), null);
  const currentTicket = await store.beginPrivateUnreadSnapshot(alice, generation, [peer], active);
  assert.equal(await store.commitPrivateUnreadSnapshot(currentTicket, snapshot('9007199254740993', 1), active), 'accepted');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), 1);
  f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'pending', 'outgoing', ?, ?)`).run(ids[1], peer, alice, alice, peer, at, at);
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), 1, 'an unrelated outgoing send does not invalidate unread membership');
  assert.equal(await store.commitPrivateUnreadSnapshot(currentTicket, { ...generation, revision: '9007199254740994', rows: [
    { peerId: peer, unread: 4 }, { peerId: peer, unread: -1 },
  ] }, active), 'stale', 'malformed peer batches cannot partially overwrite a valid snapshot');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), 1);
  assert.equal(await store.commitPrivateUnreadSnapshot(currentTicket, snapshot('9007199254740992', 0), active), 'stale');
  assert.equal(await store.commitPrivateUnreadSnapshot(currentTicket, snapshot('9007199254740993', 0), active), 'stale', 'same revision cannot change a count');
  f.restart();
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), 1, 'accepted state survives SQLite reopen');
  f.database.prepare("update chat_messages set status = 'read' where owner_user_id = ? and id = ?").run(alice, ids[0]);
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), null, 'a private read invalidates an old count');
  const afterSeen = await store.beginPrivateUnreadSnapshot(alice, generation, [peer], active);
  assert.equal(await store.commitPrivateUnreadSnapshot(afterSeen, snapshot('9007199254740994', 0), active), 'accepted');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), 0);
  f.database.prepare('insert into chat_mutation_hidden(owner_user_id, thread_id, message_id) values (?, ?, ?)').run(alice, peer, ids[0]);
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), null, 'hide invalidates the snapshot');
  f.database.prepare("update chat_mutation_generation set phase = 'GENERATION_MISMATCH', observed_generation_id = ? where owner_user_id = ?")
    .run('cccccccc-cccc-4ccc-8ccc-cccccccccccc', alice);
  assert.equal(await store.beginPrivateUnreadSnapshot(alice, generation, [peer], active), null);
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), null);
});

test('unread thread publication rechecks generation, revision, local changes and the whole page', async (t) => {
  const f = fixture(t);
  const store = f.loadModule('lib/chat/local/chat-private-unread-store');
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  const insertThread = f.database.prepare('insert into chat_threads(id, owner_user_id, peer_user_id, unread_count, local_updated_at) values (?, ?, ?, ?, ?)');
  insertThread.run(peer, alice, peer, 5, at);
  insertThread.run(bob, alice, bob, 6, at);
  const counts = () => Object.fromEntries(f.database.prepare('select id, unread_count from chat_threads where owner_user_id = ?').all(alice).map((r) => [r.id, r.unread_count]));
  const page = (revision, first, second) => ({ ...generation, revision, rows: [{ peerId: peer, unread: first }, { peerId: bob, unread: second }] });
  const ticket = await store.beginPrivateUnreadSnapshot(alice, generation, [peer, bob], active);
  const initial = page('1', 0, 2);
  assert.equal(await store.commitPrivateUnreadSnapshot(ticket, initial, active), 'accepted');
  let notices = 0;
  const stopObserving = f.repository.observeThreads(alice, () => { notices++; });
  assert.equal(await f.repository.applyVersionedPrivateUnread(alice, generation, initial, active), 'applied');
  assert.equal(notices, 1, 'observers are notified only after an applied page');
  assert.deepEqual(counts(), { [peer]: 0, [bob]: 2 });
  const staleSummary = f.database.prepare('select * from chat_threads where owner_user_id = ? and id = ?').get(alice, peer);
  await f.repository.upsertThreads(alice, [{ ...staleSummary, unread_count: 5 }], { preserveUnreadCounts: true });
  assert.equal(counts()[peer], 0, 'a legacy list-summary refresh cannot restore a cleared badge');
  f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`).run(ids[0], peer, alice, peer, alice, at, at);
  assert.equal(await f.repository.applyVersionedPrivateUnread(alice, generation, initial, active), 'stale', 'new incoming data fences publication');
  assert.equal(notices, 2, 'a rejected page does not notify observers');
  assert.deepEqual(counts(), { [peer]: 0, [bob]: 2 });
  const fresh = await store.beginPrivateUnreadSnapshot(alice, generation, [peer, bob], active);
  const newer = page('2', 1, 2);
  assert.equal(await store.commitPrivateUnreadSnapshot(fresh, newer, active), 'accepted');
  assert.equal(await store.applyPrivateUnreadSnapshotToThreads(alice, generation, initial, active), 'stale', 'older server revisions cannot publish');
  f.database.prepare('delete from chat_threads where owner_user_id = ? and id = ?').run(alice, bob);
  assert.equal(await store.applyPrivateUnreadSnapshotToThreads(alice, generation, newer, active), 'stale', 'missing one page member prevents partial publication');
  assert.equal(counts()[peer], 0);
  insertThread.run(bob, alice, bob, 2, at);
  const apply = store.applyPrivateUnreadSnapshotToThreads(alice, generation, newer, active);
  newer.rows[0].unread = 50;
  assert.equal(await apply, 'applied', 'caller mutation cannot alter captured evidence');
  assert.equal(counts()[peer], 1, 'the genuinely new message appears in the count');
  f.database.prepare("update chat_mutation_generation set phase = 'GENERATION_MISMATCH' where owner_user_id = ?").run(alice);
  assert.equal(await store.applyPrivateUnreadSnapshotToThreads(alice, generation, page('2', 1, 2), active), 'stale');
  assert.equal(counts()[peer], 1);
  stopObserving();
});

test('unread page publication rolls back all peers if the session retires mid-write', async (t) => {
  let retireOnWrite = false;
  let current = true;
  const f = fixture(t, { afterAsyncWrite: async (sql) => {
    if (retireOnWrite && sql.startsWith('update chat_threads set unread_count')) current = false;
  } });
  const store = f.loadModule('lib/chat/local/chat-private-unread-store');
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => { if (!current) throw new Error('scope retired'); };
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  const insert = f.database.prepare('insert into chat_threads(id, owner_user_id, peer_user_id, unread_count, local_updated_at) values (?, ?, ?, ?, ?)');
  insert.run(peer, alice, peer, 5, at); insert.run(bob, alice, bob, 6, at);
  const snapshot = { ...generation, revision: '8', rows: [{ peerId: peer, unread: 0 }, { peerId: bob, unread: 0 }] };
  const ticket = await store.beginPrivateUnreadSnapshot(alice, generation, [peer, bob], active);
  assert.equal(await store.commitPrivateUnreadSnapshot(ticket, snapshot, active), 'accepted');
  retireOnWrite = true;
  await assert.rejects(store.applyPrivateUnreadSnapshotToThreads(alice, generation, snapshot, active), /scope retired/);
  const counts = f.database.prepare('select id, unread_count from chat_threads where owner_user_id = ?').all(alice);
  assert.deepEqual(Object.fromEntries(counts.map((r) => [r.id, r.unread_count])), { [peer]: 5, [bob]: 6 });
});

test('v19 upgrade creates unread fences and preserves pending preference intent as unknown', async (t) => {
  const f = fixture(t);
  f.database.exec(`drop trigger chat_unread_epoch_message_insert;
    drop trigger chat_unread_epoch_message_update;
    drop trigger chat_unread_epoch_message_delete;
    drop trigger chat_unread_epoch_hide_insert;
    drop trigger chat_unread_epoch_hide_update;
    drop trigger chat_unread_epoch_hide_delete;
    drop trigger chat_unread_epoch_seen_insert;
    drop trigger chat_unread_epoch_seen_update;
    drop trigger chat_unread_epoch_seen_delete;
    drop table chat_private_unread_snapshots;
    drop table chat_private_unread_high_water;
    drop table chat_private_unread_local_epoch;
    alter table chat_read_preference_snapshots drop column opt_in_base_revision;
    alter table chat_read_preference_snapshots drop column desired_enabled;
    insert or replace into local_schema_meta values ('chat_schema_version', '19', 'legacy');`);
  f.database.prepare(`insert into chat_read_preference_snapshots
    (owner_user_id, generation_id, target_id, local_change_pending) values (?, ?, ?, 1)`).run(alice, 'old-gen', 'old-target');
  await f.runMigrations();
  assert.equal(f.database.prepare("select value from local_schema_meta where key = 'chat_schema_version'").get().value, String(f.schemaVersion));
  assert.equal(f.database.prepare('select desired_enabled from chat_read_preference_snapshots where owner_user_id = ?').get(alice).desired_enabled, null);
  assert.equal(f.database.prepare('select count(*) as n from chat_private_unread_snapshots').get().n, 0);
  f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`).run(ids[0], peer, alice, peer, alice, at, at);
  assert.equal(f.database.prepare('select epoch from chat_private_unread_local_epoch where owner_user_id = ?').get(alice).epoch, 1);
});

test('v21 pending opt-in upgrades without inventing a confirmed revision', async (t) => {
  const f = fixture(t);
  f.database.exec(`alter table chat_read_preference_snapshots drop column opt_in_base_revision;
    insert or replace into local_schema_meta values ('chat_schema_version', '21', 'legacy');`);
  f.database.prepare(`insert into chat_read_preference_snapshots
    (owner_user_id, generation_id, target_id, local_change_pending, desired_enabled)
    values (?, ?, ?, 1, 1)`).run(alice, 'old-gen', 'old-target');
  await f.runMigrations();
  assert.equal(f.database.prepare("select value from local_schema_meta where key = 'chat_schema_version'").get().value, String(f.schemaVersion));
  assert.equal(f.database.prepare('select opt_in_base_revision from chat_read_preference_snapshots where owner_user_id = ?').get(alice).opt_in_base_revision, null);
});

test('offline opt-in cannot overwrite a later opt-out after SQLite restart', async (t) => {
  const f = fixture(t, { onDisk: true });
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  const ticket = await f.repository.beginReadPreferenceSnapshotFetch(alice, generation, active);
  assert.equal(await f.repository.saveReadPreferenceSnapshot(alice, generation, ticket, { enabled: false, revision: '7' }, active), true);
  const { setReadPreference, reconcilePendingReadPreference } = f.loadModule('lib/chat/read-state/set-read-preference');
  let online = false;
  let revision = 8;
  let enabled = false;
  let writes = 0;
  const dispatch = { ownerUserId: alice, isCurrent: () => true, recovered: null, client: {
    rpc(name, args) {
      if (!online) return Promise.resolve({ data: null, error: { code: '08006' } });
      if (name === 'rpc_get_chat_read_preference_snapshot') return Promise.resolve({ data: { enabled, revision: String(revision) }, error: null });
      writes++;
      assert.equal(args.p_enabled, false, 'a stale opt-in may never overwrite the other device');
      assert.equal(args.p_expected_revision, String(revision));
      enabled = false; revision++;
      return Promise.resolve({ data: { kind: 'applied', enabled, revision: String(revision) }, error: null });
    },
  } };
  assert.equal(await setReadPreference(dispatch, generation, true, f.repository, 20, '7'), 'pending');
  const reopened = f.restart();
  assert.deepEqual(await reopened.getPendingLocalReadPreferenceChange(alice, generation, active),
    { localChangeEpoch: 1, enabled: true, optInBaseRevision: '7' });
  online = true;
  assert.equal(await reconcilePendingReadPreference(dispatch, generation, reopened, 20), 'blocked');
  assert.equal(writes, 0);
  assert.equal(enabled, false);
  assert.equal(await setReadPreference(dispatch, generation, false, reopened, 20), 'updated');
  assert.equal(writes, 1, 'opt-out remains retryable against the latest revision');
});

test('unknown baseline and lost opt-in response remain fenced after restart', async (t) => {
  const f = fixture(t, { onDisk: true });
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  const { setReadPreference, reconcilePendingReadPreference } = f.loadModule('lib/chat/read-state/set-read-preference');
  const { fetchReadPreferenceConfirmation } = f.loadModule('lib/chat/read-state/fetch-read-preference-confirmation');
  let revision = 7;
  let enabled = false;
  let writes = 0;
  const dispatch = { ownerUserId: alice, isCurrent: () => true, recovered: null, client: {
    rpc(name, args) {
      if (name === 'rpc_get_chat_read_preference_snapshot') return Promise.resolve({ data: { enabled, revision: String(revision) }, error: null });
      assert.equal(args.p_expected_revision, String(revision));
      writes++; enabled = args.p_enabled; revision++;
      return writes === 1 ? new Promise(() => {}) // committed; response was lost
        : Promise.resolve({ data: { kind: 'applied', enabled, revision: String(revision) }, error: null });
    },
  } };
  assert.equal(await setReadPreference(dispatch, generation, true, f.repository, 20), 'blocked');
  assert.equal(writes, 0, 'a fresh server fetch does not manufacture consent');
  let reopened = f.restart();
  assert.equal(await reconcilePendingReadPreference(dispatch, generation, reopened, 20), 'blocked');
  assert.equal(writes, 0);
  const confirmation = await fetchReadPreferenceConfirmation(dispatch, generation, reopened, 20);
  assert.deepEqual(confirmation, { kind: 'ready', enabled: false, revision: '7' });
  assert.equal(await reopened.getReadPreferenceObservationToken(alice, generation, active), null,
    'refreshing the settings display does not clear the privacy fence');
  assert.equal(writes, 0, 'refreshing current state never enables sharing');
  assert.equal(await setReadPreference(dispatch, generation, true, reopened, 20, confirmation.revision), 'pending');
  assert.equal(writes, 1);
  reopened = f.restart();
  assert.equal(await reconcilePendingReadPreference(dispatch, generation, reopened, 20), 'blocked');
  assert.equal(writes, 1, 'a lost response must not cause a second opt-in against a newer revision');
  assert.equal(await reopened.getReadPreferenceObservationToken(alice, generation, active), null);
  const afterLoss = await fetchReadPreferenceConfirmation(dispatch, generation, reopened, 20);
  assert.deepEqual(afterLoss, { kind: 'ready', enabled: true, revision: '8' });
  assert.equal(await setReadPreference(dispatch, generation, true, reopened, 20, afterLoss.revision), 'updated');
  assert.equal(writes, 2, 'only another explicit confirmation resolves uncertainty');
});

test('stale confirmation snapshots cannot override newer state or a later opt-out', async (t) => {
  const f = fixture(t);
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  await f.repository.beginLocalReadPreferenceChange(alice, generation, active, true);
  const first = await f.repository.beginReadPreferenceConfirmationFetch(alice, generation, active);
  const second = await f.repository.beginReadPreferenceConfirmationFetch(alice, generation, active);
  assert.equal(await f.repository.saveReadPreferenceConfirmationSnapshot(alice, generation, second, { enabled: false, revision: '8' }, active), true);
  assert.equal(await f.repository.saveReadPreferenceConfirmationSnapshot(alice, generation, first, { enabled: true, revision: '7' }, active), false);
  assert.equal(await f.repository.getReadPreferenceObservationToken(alice, generation, active), null);
  const delayed = await f.repository.beginReadPreferenceConfirmationFetch(alice, generation, active);
  await f.repository.beginLocalReadPreferenceChange(alice, generation, active, false);
  assert.equal(await f.repository.saveReadPreferenceConfirmationSnapshot(alice, generation, delayed, { enabled: true, revision: '9' }, active), false);
  assert.equal(await f.repository.beginReadPreferenceConfirmationFetch(alice, generation, active), null);
  const pending = await f.repository.getPendingLocalReadPreferenceChange(alice, generation, active);
  assert.equal(pending.enabled, false);
  assert.equal(pending.optInBaseRevision, null);
});

test('stale settings screen cannot overwrite a newer pending opt-out', async (t) => {
  const f = fixture(t, { onDisk: true });
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  const ticket = await f.repository.beginReadPreferenceSnapshotFetch(alice, generation, active);
  await f.repository.saveReadPreferenceSnapshot(alice, generation, ticket, { enabled: true, revision: '7' }, active);
  await f.repository.beginLocalReadPreferenceChange(alice, generation, active, false, null, ticket.localChangeEpoch);
  const reopened = f.restart();
  await assert.rejects(reopened.beginLocalReadPreferenceChange(alice, generation, active, true, '7', ticket.localChangeEpoch), /screen_stale/);
  assert.deepEqual(await reopened.getPendingLocalReadPreferenceChange(alice, generation, active),
    { localChangeEpoch: 1, enabled: false, optInBaseRevision: null });
});

test('settings flow integrates SQLite restart, newer remote opt-out and explicit reconfirmation', async (t) => {
  const f = fixture(t, { onDisk: true });
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  const { loadReadPreferenceSettings } = f.loadModule('lib/chat/read-state/read-preference-settings');
  const { readPreferenceSettingsRow } = f.loadModule('lib/chat/local/chat-read-preference-settings-store');
  const { fetchReadPreferenceSnapshot } = f.loadModule('lib/chat/read-state/fetch-read-preference-snapshot');
  const { fetchReadPreferenceConfirmation } = f.loadModule('lib/chat/read-state/fetch-read-preference-confirmation');
  const { setReadPreference, reconcilePendingReadPreference } = f.loadModule('lib/chat/read-state/set-read-preference');
  let repo = f.repository;
  let online = true;
  let serverEnabled = false;
  let revision = 7;
  let writes = 0;
  const dispatch = { ownerUserId: alice, isCurrent: () => true, recovered: null, client: {
    rpc(name, args) {
      if (!online) return Promise.resolve({ data: null, error: { code: '08006' } });
      if (name === 'rpc_get_chat_read_preference_snapshot') return Promise.resolve({ data: { enabled: serverEnabled, revision: String(revision) }, error: null });
      assert.equal(args.p_expected_revision, String(revision));
      writes++; serverEnabled = args.p_enabled; revision++;
      return Promise.resolve({ data: { kind: 'applied', enabled: serverEnabled, revision: String(revision) }, error: null });
    },
  } };
  const deps = { generation: (owner) => repo.getMutationGenerationState(owner), read: readPreferenceSettingsRow,
    refresh: (d, g) => fetchReadPreferenceSnapshot(d, g, repo, 30),
    confirm: (d, g) => fetchReadPreferenceConfirmation(d, g, repo, 30) };
  let view = await loadReadPreferenceSettings(dispatch, deps);
  assert.equal(view.confirmation.revision, '7');
  online = false;
  assert.equal(await setReadPreference(dispatch, generation, true, repo, 30, view.confirmation.revision, view.row.localChangeEpoch), 'pending');
  repo = f.restart();
  online = true; revision = 8; // another device's later opt-out
  assert.equal(await reconcilePendingReadPreference(dispatch, generation, repo, 30), 'blocked');
  assert.equal(writes, 0);
  view = await loadReadPreferenceSettings(dispatch, deps);
  assert.equal(view.confirmation.revision, '8');
  assert.equal(view.confirmation.enabled, false);
  assert.equal(writes, 0, 'refresh alone does not opt in');
  assert.equal(await setReadPreference(dispatch, generation, true, repo, 30, view.confirmation.revision, view.row.localChangeEpoch), 'updated');
  assert.equal(writes, 1);
  assert.equal(serverEnabled, true);
});

test('versioned unread fetch ignores late, retired and local-racing responses', async (t) => {
  const f = fixture(t);
  const { fetchVersionedPrivateUnread } = f.loadModule('lib/chat/sync/chat-private-unread-versioned-fetch');
  const store = f.loadModule('lib/chat/local/chat-private-unread-store');
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  let current = true;
  let resolveRequest;
  const dispatch = { ownerUserId: alice, recovered: null, isCurrent: () => current,
    client: { rpc: () => new Promise((resolve) => { resolveRequest = resolve; }) } };
  const response = (revision, unread) => ({ data: { ...generation, revision, rows: [{ peerId: peer, unread }] }, error: null });
  const waitForRequest = async () => { for (let i = 0; i < 100 && !resolveRequest; i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(resolveRequest); };
  const active = () => {};
  let pending = fetchVersionedPrivateUnread(dispatch, generation, [peer], 1000);
  await waitForRequest();
  f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`).run(ids[0], peer, alice, peer, alice, at, at);
  resolveRequest(response('1', 0));
  assert.equal((await pending).kind, 'stale', 'new local message fences an older server count');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), null);
  resolveRequest = undefined;
  pending = fetchVersionedPrivateUnread(dispatch, generation, [peer], 30);
  await waitForRequest();
  assert.equal((await pending).kind, 'unavailable');
  resolveRequest(response('2', 1));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), null, 'a late response cannot commit after timeout');
  resolveRequest = undefined;
  pending = fetchVersionedPrivateUnread(dispatch, generation, [peer], 1000);
  await waitForRequest();
  current = false;
  resolveRequest(response('2', 1));
  assert.equal((await pending).kind, 'retired');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), null, 'retired session cannot commit');
  current = true;
  dispatch.client.rpc = async () => response('2', 1);
  assert.equal((await fetchVersionedPrivateUnread(dispatch, generation, [peer], 1000)).kind, 'available');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), 1);
  const requestedPeers = [peer];
  const requestedGeneration = { ...generation };
  let sentArgs;
  dispatch.client.rpc = async (_name, args) => { sentArgs = args; return response('2', 1); };
  pending = fetchVersionedPrivateUnread(dispatch, requestedGeneration, requestedPeers, 1000);
  requestedPeers[0] = bob;
  requestedGeneration.targetId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  assert.equal((await pending).kind, 'available');
  assert.deepEqual(sentArgs.p_peer_user_ids, [peer]);
  assert.equal(sentArgs.p_expected_target, generation.targetId, 'the RPC uses the captured scope, not mutable caller input');
});

test('versioned unread retries bounded transient database contention without retrying permission errors', async (t) => {
  const f = fixture(t);
  const { fetchVersionedPrivateUnread } = f.loadModule('lib/chat/sync/chat-private-unread-versioned-fetch');
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  let calls = 0;
  const dispatch = { ownerUserId: alice, recovered: null, isCurrent: () => true, client: { rpc: async () => {
    calls++;
    if (calls === 1) return { data: null, error: { code: '40P01' } };
    if (calls === 2) return { data: null, error: { code: '40001' } };
    return { data: { ...generation, revision: '1', rows: [{ peerId: peer, unread: 1 }] }, error: null };
  } } };
  assert.equal((await fetchVersionedPrivateUnread(dispatch, generation, [peer], 1000)).kind, 'available');
  assert.equal(calls, 3);
  calls = 0;
  dispatch.client.rpc = async () => { calls++; return { data: null, error: { code: '42501' } }; };
  assert.equal((await fetchVersionedPrivateUnread(dispatch, generation, [peer], 1000)).kind, 'unavailable');
  assert.equal(calls, 1, 'authorization errors are not retried');
  calls = 0;
  dispatch.client.rpc = async () => { calls++; return { data: null, error: { code: '55P03' } }; };
  assert.equal((await fetchVersionedPrivateUnread(dispatch, generation, [peer], 10)).kind, 'unavailable');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(calls, 1, 'a timed-out retry must not issue a late RPC');
});

test('unread snapshot batches reject older evidence and roll back on session retirement', async (t) => {
  const f = fixture(t);
  const store = f.loadModule('lib/chat/local/chat-private-unread-store');
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  const active = () => {};
  const peerTicket = await store.beginPrivateUnreadSnapshot(alice, generation, [peer], active);
  const bobTicket = await store.beginPrivateUnreadSnapshot(alice, generation, [bob], active);
  const batchTicket = await store.beginPrivateUnreadSnapshot(alice, generation, [peer, bob], active);
  const snapshot = (revision, rows) => ({ ...generation, revision, rows });
  assert.equal(await store.commitPrivateUnreadSnapshot(peerTicket, snapshot('10', [{ peerId: peer, unread: 1 }]), active), 'accepted');
  assert.equal(await store.commitPrivateUnreadSnapshot(bobTicket, snapshot('9', [{ peerId: bob, unread: 8 }]), active), 'stale',
    'an older disjoint peer batch cannot bypass the owner high-water mark');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, bob, active), null);
  assert.equal(await store.commitPrivateUnreadSnapshot(bobTicket, snapshot('20', [{ peerId: bob, unread: 2 }]), active), 'accepted');
  assert.equal(await store.commitPrivateUnreadSnapshot(batchTicket, snapshot('15', [
    { peerId: peer, unread: 7 }, { peerId: bob, unread: 8 },
  ]), active), 'stale');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), null, 'older peer snapshot is not projected after the owner advances');
  assert.equal(f.database.prepare('select unread_count from chat_private_unread_snapshots where owner_user_id = ? and peer_user_id = ?').get(alice, peer).unread_count, 1,
    'older batch does not partially update its other peer');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, bob, active), 2);
  let assertions = 0;
  const retireDuringWrite = () => { assertions += 1; if (assertions === 6) throw new Error('session retired'); };
  await assert.rejects(store.commitPrivateUnreadSnapshot(batchTicket, snapshot('21', [
    { peerId: peer, unread: 7 }, { peerId: bob, unread: 8 },
  ]), retireDuringWrite), /session retired/);
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), null);
  assert.equal(f.database.prepare('select unread_count from chat_private_unread_snapshots where owner_user_id = ? and peer_user_id = ?').get(alice, peer).unread_count, 1);
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, bob, active), 2);
});

test('background private-seen confirmation fences unread responses without changing the message row', async (t) => {
  const f = fixture(t);
  const store = f.loadModule('lib/chat/local/chat-private-unread-store');
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`).run(ids[0], peer, alice, peer, alice, at, at);
  let unreadInvalidations = 0;
  const stopObserving = f.repository.observeThreads(alice, () => { unreadInvalidations++; });
  const beforeRead = await store.beginPrivateUnreadSnapshot(alice, generation, [peer], active);
  assert.equal(await f.repository.recordQualifiedReadObservation(alice, peer, ids[0], generation, active, false), true);
  assert.equal(unreadInvalidations, 1, 'recording a qualified read invalidates list evidence');
  assert.equal(await store.commitPrivateUnreadSnapshot(beforeRead,
    { ...generation, revision: '1', rows: [{ peerId: peer, unread: 1 }] }, active), 'local_changed');
  assert.equal(await store.beginPrivateUnreadSnapshot(alice, generation, [peer], active), null, 'pending private seen blocks remote counts');
  assert.equal(await f.repository.confirmQualifiedReadPrivateSeen(alice, peer, ids[0], generation, active), true);
  assert.equal(unreadInvalidations, 2, 'background confirmation also invalidates list evidence');
  assert.equal(f.database.prepare('select status from chat_messages where owner_user_id = ? and id = ?').get(alice, ids[0]).status, 'delivered');
  const afterSeen = await store.beginPrivateUnreadSnapshot(alice, generation, [peer], active);
  assert.equal(await store.commitPrivateUnreadSnapshot(afterSeen,
    { ...generation, revision: '2', rows: [{ peerId: peer, unread: 0 }] }, active), 'accepted');
  stopObserving();
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), 0);
});

test('pending private seen holds only affected peers and the ticket binds the full peer set', async (t) => {
  const f = fixture(t);
  const store = f.loadModule('lib/chat/local/chat-private-unread-store');
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`).run(ids[0], peer, alice, peer, alice, at, at);

  const pendingBatch = await store.beginPrivateUnreadSnapshot(alice, generation, [peer, bob], active);
  assert.equal(await f.repository.recordQualifiedReadObservation(alice, peer, ids[0], generation, active, false), true);
  assert.equal(await store.commitPrivateUnreadSnapshot(pendingBatch, { ...generation, revision: '1', rows: [
    { peerId: peer, unread: 1 }, { peerId: bob, unread: 2 },
  ] }, active), 'local_changed', 'a newly pending read fences an in-flight relevant batch');
  assert.equal(await store.beginPrivateUnreadSnapshot(alice, generation, [peer], active), null);
  assert.equal(await store.beginPrivateUnreadSnapshot(alice, generation, [peer, bob], active), null);
  assert.deepEqual(await store.filterPrivateUnreadReadyPeers(alice, generation, [peer, bob], active), [bob],
    'the list can request an unrelated peer without waiting for the pending private read');
  const otherPeer = await store.beginPrivateUnreadSnapshot(alice, generation, [bob], active);
  assert.ok(otherPeer, 'an unrelated conversation can still refresh');
  assert.equal(await store.commitPrivateUnreadSnapshot(otherPeer,
    { ...generation, revision: '1', rows: [{ peerId: bob, unread: 2 }] }, active), 'accepted');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, bob, active), 2);
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), null);

  assert.equal(await f.repository.confirmQualifiedReadPrivateSeen(alice, peer, ids[0], generation, active), true);
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, bob, active), null,
    'the owner-wide epoch still invalidates all previous snapshots on confirmation');
  const requested = [peer, bob];
  const batch = await store.beginPrivateUnreadSnapshot(alice, generation, requested, active);
  requested.pop();
  assert.equal(await store.commitPrivateUnreadSnapshot(batch,
    { ...generation, revision: '2', rows: [{ peerId: peer, unread: 0 }] }, active), 'stale',
    'a partial response cannot exploit later caller mutation');
  assert.equal(await store.commitPrivateUnreadSnapshot(batch, { ...generation, revision: '2', rows: [
    { peerId: peer, unread: 0 }, { peerId: bob, unread: 2 },
  ] }, active), 'accepted');
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, peer, active), 0);
  assert.equal(await store.readPrivateUnreadSnapshot(alice, generation, bob, active), 2);
  assert.equal(await store.beginPrivateUnreadSnapshot(alice, generation, [], active), null);
  assert.equal(await store.beginPrivateUnreadSnapshot(alice, generation, [peer, peer], active), null);
});

test('qualified read observations are durable, deduplicated and scoped by owner and server generation', async (t) => {
  const f = fixture(t, { onDisk: true });
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`).run(ids[0], peer, alice, peer, alice, at, at);
  const current = () => {};
  assert.equal(await f.repository.recordQualifiedReadObservation(alice, peer, ids[0], generation, current, false), true);
  assert.equal(await f.repository.recordQualifiedReadObservation(alice, peer, ids[0], generation, current, true), false);
  const afterRestart = f.restart();
  const pending = await afterRestart.getQualifiedReadObservations(alice, generation);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].peerUserId, peer);
  assert.equal(pending[0].messageId, ids[0]);
  assert.equal((await afterRestart.getQualifiedReadObservationProvenance(alice, peer, ids[0], generation)).observedOnline, false);
  assert.equal(await afterRestart.getQualifiedReadObservationProvenance(bob, peer, ids[0], generation), null);
  assert.deepEqual(await afterRestart.getQualifiedReadObservations(bob, generation), []);
  f.database.prepare(`update chat_mutation_generation set phase = 'GENERATION_MISMATCH',
    observed_generation_id = ? where owner_user_id = ?`).run('cccccccc-cccc-4ccc-8ccc-cccccccccccc', alice);
  assert.deepEqual(await afterRestart.getQualifiedReadObservations(alice, generation), []);
  assert.equal(f.database.prepare('select count(*) as n from chat_qualified_read_observations').get().n, 1);
});

test('preference observation captures only the matching pre-dwell server snapshot', async (t) => {
  const f = fixture(t, { onDisk: true });
  const gen = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, gen.generationId, gen.targetId, gen.generationId, gen.targetId);
  const insert = f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`);
  insert.run(ids[0], peer, alice, peer, alice, at, at);
  insert.run(ids[1], peer, alice, peer, alice, at, at);
  const ticket = await f.repository.beginReadPreferenceSnapshotFetch(alice, gen, active);
  assert.ok(ticket);
  assert.equal(await f.repository.saveReadPreferenceSnapshot(alice, gen, ticket, { enabled: true, revision: '7' }, active), true);
  const beforeDwell = await f.repository.getReadPreferenceObservationToken(alice, gen, active);
  assert.deepEqual(beforeDwell, { localChangeEpoch: 0, revision: '7', ...gen });
  assert.equal(await f.repository.saveReadPreferenceSnapshot(alice, gen, ticket, { enabled: true, revision: '8' }, active), true);
  assert.equal(await f.repository.saveReadPreferenceSnapshot(alice, gen, ticket, { enabled: true, revision: '7' }, active), false);
  assert.equal(await f.repository.saveReadPreferenceSnapshot(alice, gen, ticket, { enabled: false, revision: '8' }, active), false);
  assert.equal(await f.repository.recordQualifiedReadObservation(alice, peer, ids[0], gen, active, false, beforeDwell), true);
  const fresh = await f.repository.getReadPreferenceObservationToken(alice, gen, active);
  assert.equal(await f.repository.recordQualifiedReadObservation(alice, peer, ids[1], gen, active, false, fresh), true);
  const rows = f.database.prepare('select message_id as id, observed_preference_revision as revision from chat_qualified_read_observations order by message_id').all();
  assert.deepEqual(rows.map((row) => ({ ...row })), [{ id: ids[0], revision: null }, { id: ids[1], revision: '8' }]);
  const afterRestart = f.restart();
  assert.deepEqual(await afterRestart.getReadPreferenceObservationToken(alice, gen, active), fresh);
  assert.equal(await afterRestart.getReadPreferenceObservationToken(bob, gen, active), null);
  assert.equal(await afterRestart.getGuardedReadObservationRevision(alice, peer, ids[1], gen, active), null,
    'private seen must first be confirmed');
  assert.equal(await afterRestart.confirmQualifiedReadPrivateSeen(alice, peer, ids[1], gen, active), true);
  assert.equal(await afterRestart.getGuardedReadObservationRevision(alice, peer, ids[1], gen, active), '8');
  await afterRestart.beginLocalReadPreferenceChange(alice, gen, active);
  assert.equal(await afterRestart.getGuardedReadObservationRevision(alice, peer, ids[1], gen, active), null,
    'pending local preference changes block a guarded submission');
});

test('local preference changes fence stale responses and remain pending across restart', async (t) => {
  const f = fixture(t, { onDisk: true });
  const gen = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, gen.generationId, gen.targetId, gen.generationId, gen.targetId);
  const before = await f.repository.beginReadPreferenceSnapshotFetch(alice, gen, active);
  const first = await f.repository.beginLocalReadPreferenceChange(alice, gen, active);
  const second = await f.repository.beginLocalReadPreferenceChange(alice, gen, active);
  assert.equal(await f.repository.saveReadPreferenceSnapshot(alice, gen, before, { enabled: true, revision: '1' }, active), false);
  assert.equal(await f.repository.finishLocalReadPreferenceChange(alice, gen, first, active), false);
  const afterRestart = f.restart();
  assert.equal(await afterRestart.beginReadPreferenceSnapshotFetch(alice, gen, active), null);
  assert.equal(await afterRestart.finishLocalReadPreferenceChange(alice, gen, second, active), true);
  assert.equal(await afterRestart.getReadPreferenceObservationToken(alice, gen, active), null);
  assert.equal(await afterRestart.saveReadPreferenceSnapshot(alice, gen, before, { enabled: true, revision: '1' }, active), false);
  const fresh = await afterRestart.beginReadPreferenceSnapshotFetch(alice, gen, active);
  assert.equal(await afterRestart.saveReadPreferenceSnapshot(alice, gen, fresh, { enabled: false, revision: '2' }, active), true);
  assert.equal(await afterRestart.getReadPreferenceObservationToken(alice, gen, active), null);
});

test('bounded preference change automatically reconciles its desired value after SQLite restart', async (t) => {
  const f = fixture(t, { onDisk: true });
  const gen = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, gen.generationId, gen.targetId, gen.generationId, gen.targetId);
  const { setReadPreference } = f.loadModule('lib/chat/read-state/set-read-preference');
  const { reconcilePendingReadPreference } = f.loadModule('lib/chat/read-state/set-read-preference');
  const { startReadPreferenceReplay } = f.loadModule('lib/chat/read-state/read-preference-replay');
  let revision = 7;
  let serverEnabled = true;
  let first = true;
  const dispatch = { ownerUserId: alice, isCurrent: () => true, recovered: null, client: {
    rpc(name, args) {
      if (name === 'rpc_get_chat_read_preference_snapshot') return Promise.resolve({ data: { enabled: serverEnabled, revision: String(revision) }, error: null });
      assert.equal(args.p_expected_revision, String(revision));
      serverEnabled = args.p_enabled; revision++;
      if (first) { first = false; return new Promise(() => {}); }
      return Promise.resolve({ data: { kind: 'applied', enabled: serverEnabled, revision: String(revision) }, error: null });
    },
  } };
  assert.equal(await setReadPreference(dispatch, gen, false, f.repository, 20), 'pending');
  assert.equal(serverEnabled, false, 'the first server operation committed but its response was lost');
  const afterRestart = f.restart();
  assert.equal(await afterRestart.beginReadPreferenceSnapshotFetch(alice, gen, active), null,
    'the durable pending fence survives reopening SQLite');
  assert.deepEqual(await afterRestart.getPendingLocalReadPreferenceChange(alice, gen, active),
    { localChangeEpoch: 1, enabled: false, optInBaseRevision: null }, 'the desired setting survives restart');
  let updated = false;
  const worker = startReadPreferenceReplay({ owner: alice, isActive: () => true, begin: () => dispatch,
    generation: (owner) => afterRestart.getMutationGenerationState(owner),
    reconcile: (api, generation) => reconcilePendingReadPreference(api, generation, afterRestart, 20),
    onUpdated: () => { updated = true; },
  });
  t.after(() => worker.stop());
  worker.wake();
  for (let attempt = 0; attempt < 100 && !updated; attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(updated, true, 'the lifecycle worker retries without a new user action');
  assert.equal(serverEnabled, false);
  assert.equal(revision, 9);
  assert.notEqual(await afterRestart.beginReadPreferenceSnapshotFetch(alice, gen, active), null,
    'a successful newer CAS clears the pending fence');
});

test('a local opt-out during visibility dwell prevents capture of its earlier token', async (t) => {
  const f = fixture(t);
  const gen = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, gen.generationId, gen.targetId, gen.generationId, gen.targetId);
  f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`).run(ids[0], peer, alice, peer, alice, at, at);
  const ticket = await f.repository.beginReadPreferenceSnapshotFetch(alice, gen, active);
  await f.repository.saveReadPreferenceSnapshot(alice, gen, ticket, { enabled: true, revision: '7' }, active);
  const beforeDwell = await f.repository.getReadPreferenceObservationToken(alice, gen, active);
  await f.repository.beginLocalReadPreferenceChange(alice, gen, active);
  assert.equal(await f.repository.recordQualifiedReadObservation(alice, peer, ids[0], gen, active, false, beforeDwell), true);
  assert.equal(f.database.prepare('select observed_preference_revision as revision from chat_qualified_read_observations').get().revision, null);
});

test('a retired session rolls back preference snapshot writes', async (t) => {
  const f = fixture(t);
  const gen = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, gen.generationId, gen.targetId, gen.generationId, gen.targetId);
  const ticket = await f.repository.beginReadPreferenceSnapshotFetch(alice, gen, () => {});
  let checks = 0;
  await assert.rejects(f.repository.saveReadPreferenceSnapshot(alice, gen, ticket, { enabled: true, revision: '7' }, () => {
    if (++checks >= 2) throw Error('retired');
  }), /retired/);
  assert.equal(await f.repository.getReadPreferenceObservationToken(alice, gen, () => {}), null);
});

test('v17 preference migration preserves prior observations as unknown', async (t) => {
  const f = fixture(t);
  f.database.exec(`drop table chat_read_preference_snapshots;
    alter table chat_qualified_read_observations drop column observed_preference_revision;
    insert or replace into local_schema_meta values ('chat_schema_version', '17', 'legacy');`);
  f.database.prepare(`insert into chat_qualified_read_observations
    (owner_user_id, generation_id, target_id, peer_user_id, message_id, qualified_at)
    values (?, ?, ?, ?, ?, ?)`).run(alice, 'generation', 'target', peer, ids[0], at);
  await f.runMigrations();
  assert.equal(f.database.prepare('select observed_preference_revision as revision from chat_qualified_read_observations').get().revision, null);
  assert.equal(f.database.prepare('select count(*) as n from chat_read_preference_snapshots').get().n, 0);
});

test('qualified read storage rejects wrong peers and rolls back on retired account scope', async (t) => {
  const f = fixture(t);
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`).run(ids[0], peer, alice, peer, alice, at, at);
  assert.equal(await f.repository.recordQualifiedReadObservation(alice, bob, ids[0], generation, () => {}), false);
  let checks = 0;
  await assert.rejects(f.repository.recordQualifiedReadObservation(alice, peer, ids[0], generation, () => {
    checks += 1;
    if (checks >= 2) throw new Error('retired');
  }), /retired/);
  assert.equal(f.database.prepare('select count(*) as n from chat_qualified_read_observations').get().n, 0);
});

test('hidden and deleted messages cannot be newly queued or replayed', async (t) => {
  const f = fixture(t);
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  const insert = f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`);
  insert.run(ids[0], peer, alice, peer, alice, at, at);
  insert.run(ids[1], peer, alice, peer, alice, at, at);
  assert.equal(await f.repository.recordQualifiedReadObservation(alice, peer, ids[0], generation, () => {}), true);
  f.database.prepare('insert into chat_mutation_hidden values (?, ?, ?)').run(alice, peer, ids[0]);
  f.database.prepare("update chat_messages set status = 'deleted' where owner_user_id = ? and id = ?").run(alice, ids[1]);
  assert.equal(await f.repository.recordQualifiedReadObservation(alice, peer, ids[1], generation, () => {}), false);
  assert.deepEqual(await f.repository.getQualifiedReadObservations(alice, generation), []);
  assert.equal(f.database.prepare('select count(*) as n from chat_qualified_read_observations').get().n, 0);
});

test('explicit message and thread clearing remove even orphaned observations only for their owner and peer', async (t) => {
  const f = fixture(t);
  const add = f.database.prepare(`insert into chat_qualified_read_observations
    (owner_user_id, generation_id, target_id, peer_user_id, message_id, qualified_at) values (?, 'g', 't', ?, ?, ?)`);
  add.run(alice, peer, ids[0], at);
  add.run(alice, peer, ids[1], at);
  add.run(bob, peer, ids[0], at);
  add.run(alice, bob, ids[0], at);
  await f.repository.deleteMessages(alice, peer, [ids[0]]);
  assert.equal(f.database.prepare('select count(*) as n from chat_qualified_read_observations where owner_user_id = ? and peer_user_id = ?').get(alice, peer).n, 1);
  await f.repository.clearThreadMessages(alice, peer);
  assert.equal(f.database.prepare('select count(*) as n from chat_qualified_read_observations where owner_user_id = ? and peer_user_id = ?').get(alice, peer).n, 0);
  assert.equal(f.database.prepare('select count(*) as n from chat_qualified_read_observations').get().n, 2);
  await f.repository.hideThreadForUser(alice, bob);
  assert.equal(f.database.prepare('select count(*) as n from chat_qualified_read_observations').get().n, 1);
});

test('private seen progress is durable and pending rows can be paged fairly', async (t) => {
  const f = fixture(t, { onDisk: true });
  const generation = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, generation.generationId, generation.targetId, generation.generationId, generation.targetId);
  const insertMessage = f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`);
  const insertObservation = f.database.prepare(`insert into chat_qualified_read_observations
    (owner_user_id, generation_id, target_id, peer_user_id, message_id, qualified_at) values (?, ?, ?, ?, ?, ?)`);
  for (let i = 0; i < 101; i++) {
    const id = `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`;
    insertMessage.run(id, peer, alice, peer, alice, at, at);
    insertObservation.run(alice, generation.generationId, generation.targetId, peer, id, at);
  }
  const first = await f.repository.getQualifiedReadObservations(alice, generation, undefined, 100);
  assert.equal(first.length, 100);
  const last = await f.repository.getQualifiedReadObservations(alice, generation, first[99]);
  assert.equal(last.length, 1);
  assert.notEqual(last[0].messageId, first[99].messageId);
  assert.equal(await f.repository.confirmQualifiedReadPrivateSeen(alice, peer, first[0].messageId, generation, () => {}), true);
  assert.equal(await f.repository.confirmQualifiedReadPrivateSeen(alice, peer, first[0].messageId, generation, () => {}), false);
  const reopened = f.restart();
  assert.equal((await reopened.getQualifiedReadObservations(alice, generation, undefined, 100)).length, 100);
  assert.equal(f.database.prepare("select state from chat_qualified_read_observations where owner_user_id = ? and message_id = ?").get(alice, first[0].messageId).state, 'private_confirmed');
  f.database.prepare("update chat_mutation_generation set phase = 'GENERATION_MISMATCH', observed_generation_id = ? where owner_user_id = ?")
    .run('cccccccc-cccc-4ccc-8ccc-cccccccccccc', alice);
  await assert.rejects(reopened.confirmQualifiedReadPrivateSeen(alice, peer, first[1].messageId, generation, () => {}), /scope_invalid/);
});

async function seedCollidingOutboxMessages(repository, {
  localId = 'temp-image-legacy-collision', pending = {}, incoming = {},
} = {}) {
  await repository.enqueueMessageWithOutbox(alice, peer, message(localId, {
    local_id: localId,
    sender_user_id: alice,
    receiver_user_id: peer,
    body: 'Pending photo',
    message_type: 'image',
    direction: 'outgoing',
    status: 'pending',
    local_only: 1,
    server_created_at: null,
    ...pending,
  }), {
    id: 'legacy-collision-outbox',
    local_message_id: localId,
    owner_user_id: alice,
    thread_id: peer,
    payload_json: JSON.stringify({ senderId: alice, receiverId: peer, clientMessageId: localId }),
    attempt_count: 0,
    max_attempts: 3,
    next_retry_at: null,
    status: 'queued',
    error_code: null,
    error_message: null,
    created_at: at,
    updated_at: at,
  });
  await repository.upsertMessages(alice, peer, [message(ids[0], { local_id: localId, ...incoming })]);
  await repository.upsertMessages(alice, bob, [
    message(ids[1], { sender_user_id: bob, thread_id: bob, local_id: localId }),
  ]);
  return localId;
}

async function assertPeerRowsUnchanged(repository) {
  const currentThread = await repository.getMessages(alice, peer);
  const otherThread = await repository.getMessages(alice, bob);
  for (const [row, id, author] of [
    [currentThread.find((entry) => entry.id === ids[0]), ids[0], peer],
    [otherThread.find((entry) => entry.id === ids[1]), ids[1], bob],
  ]) {
    assert.deepEqual(
      { id: row?.id, sender: row?.sender_user_id, status: row?.status, localOnly: row?.local_only, metadata: row?.metadata_json },
      { id, sender: author, status: 'delivered', localOnly: 0, metadata: null },
    );
  }
}

test('a colliding legacy client ID cannot change another author during outbox dispatch, failure, restart, or settlement', async (t) => {
  const { repository, restart } = fixture(t, { onDisk: true });
  const localId = await seedCollidingOutboxMessages(repository);
  const item = await repository.getOutboxItem(alice, localId);
  assert.equal(await repository.markOutboxItemAttempting(item), true);
  await assertPeerRowsUnchanged(repository);

  await repository.markOutboxItemStatus(alice, localId, 'failed', { code: 'MESSAGING_BLOCKED' });
  const reopened = restart();
  assert.equal((await reopened.getOutboxItem(alice, localId)).status, 'failed');
  const failed = (await reopened.getMessages(alice, peer)).find((row) => row.id === localId);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.body, 'Pending photo');
  await assertPeerRowsUnchanged(reopened);

  assert.equal(await reopened.requeueOutboxItem(alice, localId), true);
  await reopened.settleOutboxMessage(alice, peer, localId, message(ids[2], {
    local_id: localId,
    sender_user_id: alice,
    receiver_user_id: peer,
    status: 'sent',
    direction: 'outgoing',
  }));
  const settled = await reopened.getMessages(alice, peer);
  assert.deepEqual(settled.map((row) => row.id), [ids[0], ids[2]]);
  assert.equal((await reopened.getOutboxItem(alice, localId)).status, 'sent');
  await assertPeerRowsUnchanged(reopened);
});

test('discarding a rejected draft only removes the originating pending message', async (t) => {
  const { repository } = fixture(t);
  const localId = await seedCollidingOutboxMessages(repository);
  let notifications = 0;
  t.after(repository.observeMessages(alice, peer, () => { notifications++; }));
  assert.equal(await repository.discardRejectedOutboxMessage(alice, bob, localId), false);
  assert.equal(await repository.discardRejectedOutboxMessage(bob, peer, localId), false);
  assert.equal(notifications, 0);

  assert.equal(await repository.discardRejectedOutboxMessage(alice, peer, localId), true);
  assert.equal(await repository.discardRejectedOutboxMessage(alice, peer, localId), false);
  assert.equal(notifications, 1);
  const item = await repository.getOutboxItem(alice, localId);
  assert.deepEqual([item.status, item.error_code, item.next_retry_at], ['cancelled', 'MEDIA_POLICY_REJECTED', null]);
  assert.deepEqual((await repository.getMessages(alice, peer)).map((row) => row.id), [ids[0]]);
  await assertPeerRowsUnchanged(repository);
});

test('a SQLite moderation-discard fault rolls back the full transaction before notifying thread observers', async (t) => {
  const { repository, database } = fixture(t);
  const localId = await seedCollidingOutboxMessages(repository);
  const before = await repository.getOutboxItem(alice, localId);
  let notifications = 0;
  t.after(repository.observeMessages(alice, peer, () => { notifications++; }));
  database.exec(`
    create temp trigger fault_on_rejected_draft before delete on chat_messages
    when old.local_only = 1
    begin select raise(abort, 'fixture moderation discard failed'); end
  `);

  await assert.rejects(repository.discardRejectedOutboxMessage(alice, peer, localId), /fixture moderation discard failed/);
  assert.deepEqual(await repository.getOutboxItem(alice, localId), before);
  assert.equal((await repository.getMessages(alice, peer)).find((row) => row.id === localId)?.status, 'pending');
  assert.equal(notifications, 0);
  await assertPeerRowsUnchanged(repository);

  database.exec('drop trigger fault_on_rejected_draft');
  await repository.discardRejectedOutboxMessage(alice, peer, localId);
  assert.equal((await repository.getOutboxItem(alice, localId)).status, 'cancelled');
  assert.equal(notifications, 1);
  await assertPeerRowsUnchanged(repository);
});

test('retiring an account during the asynchronous moderation transaction rolls it back', async (t) => {
  let active = true;
  const { repository } = fixture(t, {
    afterAsyncWrite: (sql) => {
      if (sql.includes("set status = 'cancelled'")) active = false;
    },
  });
  const localId = await seedCollidingOutboxMessages(repository);
  const before = await repository.getOutboxItem(alice, localId);
  let notifications = 0;
  t.after(repository.observeMessages(alice, peer, () => { notifications++; }));
  const assertActive = () => { if (!active) throw new Error('fixture retired after moderation write'); };

  await assert.rejects(repository.discardRejectedOutboxMessage(alice, peer, localId, assertActive),
    /fixture retired after moderation write/);
  assert.deepEqual(await repository.getOutboxItem(alice, localId), before);
  assert.equal((await repository.getMessages(alice, peer)).find((row) => row.id === localId)?.status, 'pending');
  assert.equal(notifications, 0);
  await assertPeerRowsUnchanged(repository);
});

test('a terminal consent denial keeps the outgoing text draft and leaves a colliding peer photo unchanged after restart', async (t) => {
  const { repository, restart } = fixture(t, { onDisk: true });
  const localId = await seedCollidingOutboxMessages(repository, {
    localId: 'temp-text-legacy-collision',
    pending: { message_type: 'text', body: 'Unsent draft' },
    incoming: { message_type: 'image', body: 'Peer photo', metadata_json: '{"storagePath":"peer/photo.jpg"}' },
  });
  const beforePhoto = (await repository.getMessages(alice, peer)).find((row) => row.id === ids[0]);
  const failure = { code: 'MESSAGING_BLOCKED', message: 'Messaging is unavailable' };
  await repository.markOutboxItemStatus(alice, localId, 'failed', failure);

  const reopened = restart();
  const rows = await reopened.getMessages(alice, peer);
  const draft = rows.find((row) => row.id === localId);
  assert.deepEqual(rows.find((row) => row.id === ids[0]), beforePhoto);
  assert.deepEqual([draft.sender_user_id, draft.local_id, draft.status, draft.body, draft.error_code],
    [alice, localId, 'failed', 'Unsent draft', failure.code]);
  const outbox = await reopened.getOutboxItem(alice, localId);
  assert.deepEqual([outbox.status, outbox.error_code, outbox.error_message, outbox.next_retry_at],
    ['failed', failure.code, failure.message, null]);
  assert.deepEqual(await reopened.getPendingOutboxItems(alice, { recoverInterrupted: true }), []);
});

test('async SQLite album and media updates cannot reset a durable policy rejection', async (t) => {
  const { repository, restart } = fixture(t, { onDisk: true });
  const localId = await seedCollidingOutboxMessages(repository, {
    pending: { metadata_json: '{"mediaItems":[],"mediaExpectedCount":2}' },
  });
  await repository.markOutboxItemStatus(alice, localId, 'failed', { code: 'MEDIA_POLICY_REJECTED' });
  const reopened = restart();
  const terminal = await reopened.getOutboxItem(alice, localId);
  const thread = await reopened.getMessages(alice, peer);
  const updated = JSON.stringify({ ...JSON.parse(terminal.payload_json), compositionRevision: 1 });
  let notifications = 0;
  t.after(reopened.observeMessages(alice, peer, () => { notifications++; }));

  assert.equal(await reopened.updateOutboxPayloadAndMessageMetadata(alice, localId, updated, '{}'), false);
  assert.equal(await reopened.updateQueuedAlbumComposition(alice, peer, localId, updated, '[]', 0), false);
  assert.equal(await reopened.updateQueuedAlbumCaption(alice, peer, localId, updated, 'New caption'), false);
  assert.equal(await reopened.updateAlbumTransferSnapshot(alice, peer, localId, updated, '[]'), false);
  assert.equal(await reopened.requeueOutboxItem(alice, localId), false);
  assert.deepEqual(await reopened.getOutboxItem(alice, localId), terminal);
  assert.deepEqual(await reopened.getMessages(alice, peer), thread);
  assert.equal(notifications, 0);
  await assertPeerRowsUnchanged(reopened);
});

test('conversation history can continue through a tied timestamp', async (t) => {
  const { repository } = fixture(t);
  await repository.upsertMessages(alice, peer, ids.map((id) => message(id)));
  const latest = await repository.getMessages(alice, peer, { limit: 2 });
  assert.deepEqual(latest.map((row) => row.id), ids.slice(1));
  const older = await repository.getMessages(alice, peer, {
    before: { createdAt: latest[0].created_at, id: latest[0].id },
    limit: 2,
  });
  assert.deepEqual(older.map((row) => row.id), ids.slice(0, 1));
});

test('mixed UTC encodings retain microsecond order across tuple pages', async (t) => {
  const { repository } = fixture(t);
  const later = '2026-01-01T12:00:00.000600+00:00';
  await repository.upsertMessages(alice, peer, [
    message(ids[0], { server_created_at: later }),
    message(ids[1], { server_created_at: '2026-01-01T12:00:00.000+00:00' }),
    message(ids[2]),
  ]);
  const latest = await repository.getMessages(alice, peer, { limit: 1 });
  assert.equal(latest[0].id, ids[0]);
  const older = await repository.getMessages(alice, peer, {
    before: { id: ids[0], createdAt: later }, limit: 2,
  });
  assert.deepEqual(older.map((row) => row.id), [ids[1], ids[2]]);
});

const page = (fromCursor, nextCursor, upserts = [], removals = [], extra = {}) => ({
  ownerUserId: alice, fromCursor, nextCursor, upserts, removals, ...extra,
});
const firstGeneration = { generationId: ids[0], targetId: ids[1] };
const nextGeneration = { generationId: ids[2], targetId: ids[1] };
const normal = (identity) => ({ phase: 'NORMAL', active: identity, observed: identity });
const activeSession = () => {};

test('v11 generation negotiation atomically replaces only the unbound cursor', async (t) => {
  const { repository, database, restart, runMigrations } = fixture(t, { onDisk: true });
  const pendingId = await seedCollidingOutboxMessages(repository, {
    pending: { metadata_json: '{"offlineImageUri":"file://pending-draft.jpg"}' },
  });
  await repository.applyMutationPage(page('0:0', '13337:63'));
  await repository.markMutationBaselineComplete(alice);
  database.exec(`
    drop table chat_mutation_generation;
    insert or replace into local_schema_meta values ('chat_schema_version', '11', 'legacy');
  `);
  await runMigrations();
  const legacy = await repository.getMutationGenerationState(alice);
  assert.deepEqual(legacy, { phase: 'RECOVERY_BLOCKED', active: null, observed: null, cursor: '13337:63', persisted: false });
  assert.equal(await repository.recordMutationGenerationState(alice, legacy, normal(firstGeneration), activeSession), true);
  const reopened = restart();
  assert.deepEqual(await reopened.getMutationGenerationState(alice), { ...normal(firstGeneration), cursor: '0:0', persisted: true });
  assert.equal(await reopened.hasMutationBaseline(alice, firstGeneration), false);
  assert.equal((await reopened.getOutboxItem(alice, pendingId)).status, 'queued');
  const draft = (await reopened.getMessages(alice, peer)).find((row) => row.id === pendingId);
  assert.equal(JSON.parse(draft.metadata_json).offlineImageUri, 'file://pending-draft.jpg');
  assert.equal((await reopened.getMutationGenerationState(bob)).persisted, false);
});

test('a persisted generation mismatch survives restart and fences every v1 checkpoint write', async (t) => {
  const { repository, restart } = fixture(t, { onDisk: true });
  const snapshot = await repository.getMutationGenerationState(alice);
  await repository.recordMutationGenerationState(alice, snapshot, normal(firstGeneration), activeSession);
  await repository.applyMutationPage(page('0:0', '13337:63', [message(ids[0])]), firstGeneration);
  await repository.markMutationBaselineComplete(alice, activeSession, firstGeneration);
  const prior = await repository.getMutationGenerationState(alice);
  const mismatch = { phase: 'GENERATION_MISMATCH', active: firstGeneration, observed: nextGeneration };
  assert.equal(await repository.recordMutationGenerationState(alice, prior, mismatch, activeSession), true);
  const reopened = restart();
  const held = await reopened.getMutationGenerationState(alice);
  assert.deepEqual(held, { ...mismatch, cursor: '13337:63', persisted: true });
  await assert.rejects(() => reopened.getMutationCursor(alice, firstGeneration), /generation_scope_invalid/);
  await assert.rejects(() => reopened.markMutationBaselineComplete(alice, activeSession, firstGeneration), /generation_scope_invalid/);
  await assert.rejects(() => reopened.resetMutationBaseline(alice, '13337:63'), /generation_scope_invalid/);
  await assert.rejects(() => reopened.applyMutationPage(page('13337:63', '13338:64'), firstGeneration), /generation_scope_invalid/);
  await assert.rejects(() => reopened.recordMutationGenerationState(alice, held, normal(firstGeneration), activeSession), /generation_scope_invalid/);
  await assert.rejects(() => reopened.recordMutationGenerationState(alice, held, { ...mismatch, phase: 'RECOVERED' }, activeSession), /generation_scope_invalid/);
  assert.deepEqual(await reopened.getMutationGenerationState(alice), held);
});

test('generation adoption rolls back owner state and cursor when the session retires during commit', async (t) => {
  let active = true;
  const { repository, restart } = fixture(t, {
    onDisk: true,
    afterAsyncWrite: (sql) => {
      if (sql.includes('insert into chat_mutation_generation')) active = false;
    },
  });
  await repository.applyMutationPage(page('0:0', '13337:63'));
  await repository.markMutationBaselineComplete(alice);
  const original = await repository.getMutationGenerationState(alice);
  await assert.rejects(() => repository.recordMutationGenerationState(alice, original, normal(firstGeneration), () => {
    if (!active) throw new Error('retired account session');
  }), /retired account session/);
  const reopened = restart();
  assert.deepEqual(await reopened.getMutationGenerationState(alice), original);
  assert.equal(await reopened.hasMutationBaseline(alice), true);
  assert.equal((await reopened.getMutationGenerationState(bob)).cursor, '0:0');
});

test('same-generation pages advance a scoped cursor, rejecting stale compare-and-swap and another target', async (t) => {
  const { repository } = fixture(t);
  const initial = await repository.getMutationGenerationState(alice);
  assert.equal(await repository.recordMutationGenerationState(alice, initial, normal(firstGeneration), activeSession), true);
  assert.equal(await repository.recordMutationGenerationState(alice, initial, normal(firstGeneration), activeSession), false);
  const row = message(ids[2], { body: 'Current generation payload' });
  const update = page('0:0', '748:64', [row]);
  await assert.rejects(() => repository.applyMutationPage(update, { ...firstGeneration, targetId: ids[2] }), /generation_scope_invalid/);
  assert.equal(await repository.applyMutationPage(update, firstGeneration), true);
  assert.equal(await repository.applyMutationPage(update, firstGeneration), false);
  assert.equal(await repository.getMutationCursor(alice, firstGeneration), '748:64');
  assert.equal((await repository.getMessages(alice, peer))[0].body, row.body);
});

test('a failed cursor commit rolls back messages, and a replay survives process restart', async (t) => {
  let fail = true;
  const { repository, restart } = fixture(t, {
    onDisk: true,
    afterAsyncWrite: (sql) => {
      if (fail && sql.includes('insert into chat_sync_state')) throw new Error('simulated disk failure');
    },
  });
  const initial = message(ids[0], { body: 'First version' });
  await repository.upsertMessages(alice, peer, [initial]);
  const changed = message(ids[0], { body: 'Offline edit', metadata_json: '{"reactions":[{"emoji":"✨"}]}' });
  const mutation = page('0:0', '90071992547409929:9', [changed]);
  await assert.rejects(() => repository.applyMutationPage(mutation), /disk failure/);
  assert.equal(await repository.getMutationCursor(alice), '0:0');
  assert.equal((await repository.getMessages(alice, peer))[0].body, 'First version');
  fail = false;
  assert.equal(await repository.applyMutationPage(mutation), true);
  const reopened = restart();
  assert.equal(await reopened.getMutationCursor(alice), '90071992547409929:9');
  assert.equal(await reopened.applyMutationPage(mutation), false);
  await reopened.upsertMessages(alice, peer, [initial]);
  const [result] = await reopened.getMessages(alice, peer);
  assert.equal(result.body, 'Offline edit');
  assert.deepEqual(JSON.parse(result.metadata_json).reactions, [{ emoji: '✨' }]);
  assert.equal(result.mutation_cursor, mutation.nextCursor);
});

test('owner-scoped hiding removes cached content and fences delayed hydration', async (t) => {
  const { repository } = fixture(t);
  const original = message(ids[0]);
  const senderCopy = message(ids[0], {
    owner_user_id: peer, thread_id: alice, direction: 'outgoing', status: 'sent',
  });
  await repository.upsertMessages(alice, peer, [original]);
  await repository.upsertMessages(peer, alice, [senderCopy]);
  assert.equal(await repository.applyMutationPage(page('0:0', '1:1', [], [{ messageId: ids[0], threadId: peer }])), true);
  await repository.upsertMessages(alice, peer, [original]);
  assert.deepEqual(await repository.getMessages(alice, peer), []);
  assert.deepEqual(await repository.getMutationHiddenMessageIds(alice, peer), [ids[0]]);
  assert.equal((await repository.getMessages(peer, alice))[0].id, ids[0]);
  assert.deepEqual(await repository.getMutationHiddenMessageIds(peer, alice), []);
  assert.equal(await repository.getMutationCursor(peer), '0:0');
});

test('a canonical tombstone redacts payload and cannot regress receipt evidence', async (t) => {
  const { repository } = fixture(t);
  const original = message(ids[0], {
    owner_user_id: alice, sender_user_id: alice, receiver_user_id: peer,
    direction: 'outgoing', status: 'read', recipient_delivered_at: at, recipient_read_at: at,
    metadata_json: '{"offlineImageUri":"file://synthetic.jpg","text":"cached body"}',
  });
  await repository.applyMutationPage(page('0:0', '1:1', [original]));
  const olderProof = { ...original, status: 'sent', recipient_delivered_at: null, recipient_read_at: null };
  await repository.applyMutationPage(page('1:1', '1:2', [olderProof]));
  assert.equal((await repository.getMessages(alice, peer))[0].recipient_read_at, at);
  const tombstone = { ...olderProof, status: 'deleted', deleted_at: at };
  await repository.applyMutationPage(page('1:2', '2:3', [tombstone]));
  await repository.upsertMessages(alice, peer, [original]);
  const [stored] = await repository.getMessages(alice, peer);
  assert.equal(stored.status, 'deleted');
  assert.equal(stored.body, null);
  assert.equal(stored.metadata_json, null);
  assert.equal(stored.recipient_read_at, at);
});

test('retired session rolls back an active mutation transaction and never moves another owner cursor', async (t) => {
  let active = true;
  const { repository } = fixture(t, {
    afterAsyncWrite: (sql) => { if (sql.includes('insert into chat_messages')) active = false; },
  });
  const assertActive = () => { if (!active) throw new Error('retired generation'); };
  await assert.rejects(() => repository.applyMutationPage(page('0:0', '1:1', [message(ids[0])], [], { assertActive })), /retired generation/);
  assert.equal(await repository.getMutationCursor(alice), '0:0');
  assert.equal(await repository.getMutationCursor(bob), '0:0');
  assert.deepEqual(await repository.getMessages(alice, peer), []);
  await assert.rejects(() => repository.applyMutationPage(page('0:0', '1:1', [message(ids[0], { owner_user_id: bob })])), /scope_invalid/);
});

test('a stale-cursor reset clears baseline markers and preserves pending and hidden rows', async (t) => {
  const { repository } = fixture(t);
  const pending = message('temp-text-legacy', {
    local_id: 'temp-text-legacy', sender_user_id: alice, receiver_user_id: peer,
    direction: 'outgoing', status: 'failed', server_created_at: null, local_only: 1,
  });
  await repository.upsertMessages(alice, peer, [pending, message(ids[0])]);
  await repository.applyMutationPage(page('0:0', '1:1', [], [{ messageId: ids[0], threadId: peer }]));
  await repository.markMutationBaselineComplete(alice);
  assert.equal(await repository.hasMutationBaseline(alice), true);
  assert.equal(await repository.resetMutationBaseline(alice, '0:0'), false);
  assert.equal(await repository.resetMutationBaseline(alice, '1:1'), true);
  assert.equal(await repository.getMutationCursor(alice), '0:0');
  assert.equal(await repository.hasMutationBaseline(alice), false);
  assert.deepEqual((await repository.getMessages(alice, peer)).map((row) => row.id), [pending.id]);
  assert.deepEqual(await repository.getMutationHiddenMessageIds(alice, peer), [ids[0]]);
  assert.deepEqual(await repository.getCachedCanonicalKeys(alice), []);
});

test('the baseline enumerates distinct canonical messages and only preserves matching local media paths', async (t) => {
  const { repository } = fixture(t);
  const prior = message(ids[0], {
    message_type: 'image',
    metadata_json: JSON.stringify({
      storagePath: 'canonical/photo.jpg',
      offlineImageUri: 'file://synthetic.jpg',
      mediaItems: [{ attachmentId: 'first', storagePath: 'canonical/photo.jpg', localUri: 'file://first.jpg', signedUrl: 'https://expired.invalid' }],
    }),
  });
  await repository.upsertMessages(alice, peer, [prior, message(ids[1])]);
  const first = await repository.getCachedCanonicalKeys(alice, { limit: 1 });
  const next = await repository.getCachedCanonicalKeys(alice, { limit: 1, afterId: first[0].messageId });
  assert.deepEqual([...first, ...next].map((row) => ({ ...row })), ids.slice(0, 2)
    .map((messageId) => ({ threadId: peer, messageId })));
  const update = { ...prior, metadata_json: '{"storagePath":"canonical/photo.jpg","mediaItems":[{"attachmentId":"first","storagePath":"canonical/photo.jpg"}]}' };
  await repository.applyMutationPage(page('0:0', '0:0', [update]));
  const stored = (await repository.getMessages(alice, peer)).find((row) => row.id === prior.id);
  const media = JSON.parse(stored.metadata_json);
  assert.equal(media.offlineImageUri, 'file://synthetic.jpg');
  assert.equal(media.mediaItems[0].localUri, 'file://first.jpg');
  assert.equal(media.mediaItems[0].signedUrl, undefined);
});

test('R06: v16 cache migrates its pending rows into stable per-owner sequence order', async (t) => {
  const { repository, database, runMigrations, schemaVersion } = fixture(t);
  database.exec(`drop trigger chat_outbox_sequence_on_insert;
    drop trigger chat_outbox_sequence_on_delete;
    drop trigger chat_unread_epoch_seen_update;
    drop table chat_outbox_sequence;
    alter table chat_qualified_read_observations drop column state;
    alter table chat_qualified_read_observations drop column observed_online;
    insert or replace into local_schema_meta values ('chat_schema_version', '16', 'legacy');`);
  const insert = database.prepare(`insert into chat_pending_outbox
    (id, local_message_id, thread_id, owner_user_id, payload_json, created_at, updated_at)
    values (?, ?, ?, ?, '{}', ?, ?)`);
  insert.run('z-existing', 'z-existing', peer, alice, at, at);
  insert.run('a-existing', 'a-existing', peer, alice, at, at);
  insert.run('other-owner', 'other-owner', peer, bob, at, at);
  await runMigrations();
  assert.equal(database.prepare("select value from local_schema_meta where key = 'chat_schema_version'").get().value, String(schemaVersion));
  assert.ok(database.prepare('pragma table_info(chat_qualified_read_observations)').all().some((column) => column.name === 'state'));
  assert.ok(database.prepare('pragma table_info(chat_qualified_read_observations)').all().some((column) => column.name === 'observed_online'));
  const rows = await repository.getPendingOutboxItems(alice);
  assert.deepEqual(rows.map((row) => row.id), ['a-existing', 'z-existing']);
  insert.run('zero-new', 'zero-new', peer, alice, '2000-01-01T00:00:00.000Z', at);
  assert.deepEqual((await repository.getPendingOutboxItems(alice)).map((row) => row.id),
    ['a-existing', 'z-existing', 'zero-new']);
  assert.equal((await repository.getPendingOutboxItems(bob))[0].id, 'other-owner');
});

test('SQLite migrates a v10 cache without changing canonical IDs, pending items or receipts', async (t) => {
  const { repository, database, runMigrations, schemaVersion } = fixture(t);
  await repository.upsertMessages(alice, peer, [message(ids[0], {
    sender_user_id: alice, receiver_user_id: peer, direction: 'outgoing', status: 'read', recipient_read_at: at,
  })]);
  database.exec(`
    drop trigger ignore_hidden_chat_message_insert;
    drop index idx_chat_messages_history_tuple;
    drop table chat_mutation_hidden;
    drop table chat_historical_recovery_projection;
    drop table chat_recovery_live;
    drop table chat_historical_recovery;
    drop trigger if exists chat_read_observation_message_redacted;
    drop trigger if exists chat_read_observation_message_hidden;
    drop table chat_qualified_read_observations;
    alter table chat_messages drop column mutation_cursor;
    insert or replace into local_schema_meta values ('chat_schema_version', '10', 'legacy');
  `);
  database.prepare(`
    insert into chat_pending_outbox (id, local_message_id, thread_id, owner_user_id, payload_json, created_at, updated_at)
    values (?, ?, ?, ?, '{}', ?, ?)
  `).run('temp-existing', 'temp-existing', peer, alice, at, at);
  await runMigrations();
  const [stored] = await repository.getMessages(alice, peer);
  assert.equal(stored.id, ids[0]);
  assert.equal(stored.recipient_read_at, at);
  assert.equal(stored.mutation_cursor, null);
  assert.equal((await repository.getOutboxItem(alice, 'temp-existing')).status, 'queued');
  assert.equal(database.prepare("select value from local_schema_meta where key = 'chat_schema_version'").get().value, String(schemaVersion));
  assert.equal(database.prepare('select count(*) as count from chat_historical_recovery').get().count, 0);
  assert.equal(database.prepare('select count(*) as count from chat_qualified_read_observations').get().count, 0);
});

test('an unrelated thread cannot move a canonical row or consume the cursor', async (t) => {
  const { repository } = fixture(t);
  await repository.upsertMessages(alice, peer, [message(ids[0])]);
  const wrongPeer = message(ids[0], { thread_id: bob, sender_user_id: bob });
  await assert.rejects(() => repository.applyMutationPage(page('0:0', '1:1', [wrongPeer])), /existing_scope_invalid/);
  await assert.rejects(() => repository.applyMutationPage(page('0:0', '1:1', [message(ids[0]), message(ids[0])])), /message_key_invalid/);
  await assert.rejects(() => repository.applyMutationPage(page('0:0', '1:1', [message(ids[0]), wrongPeer])), /message_key_invalid/);
  assert.equal(await repository.getMutationCursor(alice), '0:0');
  assert.equal((await repository.getMessages(alice, peer))[0].sender_user_id, peer);
  assert.deepEqual(await repository.getMessages(alice, bob), []);
});

test('paired recovery moves a canonical message without carrying the old conversation receipt or device copy', async (t) => {
  const { repository } = fixture(t);
  const original = message(ids[0], {
    sender_user_id: alice, receiver_user_id: peer, direction: 'outgoing', status: 'read', recipient_read_at: at,
    message_type: 'image',
    metadata_json: '{"storagePath":"shared-path","offlineImageUri":"file://retired-peer.jpg"}',
  });
  const recovered = {
    ...original, thread_id: bob, receiver_user_id: bob, status: 'sent', recipient_read_at: null,
    metadata_json: '{"storagePath":"shared-path"}',
  };
  await repository.applyMutationPage(page('0:0', '1:1', [original]));
  const oldKey = { messageId: original.id, threadId: peer };
  assert.equal(await repository.applyMutationPage(page('1:1', '2:3', [recovered], [oldKey])), true);
  assert.equal(await repository.getMutationCursor(alice), '2:3');
  await repository.upsertMessages(alice, peer, [original]);
  assert.deepEqual(await repository.getMessages(alice, peer), []);
  assert.deepEqual(await repository.getMutationHiddenMessageIds(alice, peer), [original.id]);
  const [current] = await repository.getMessages(alice, bob);
  assert.equal(current.receiver_user_id, bob);
  assert.equal(current.status, 'sent');
  assert.equal(current.recipient_read_at, null);
  assert.equal(JSON.parse(current.metadata_json).offlineImageUri, undefined);
  assert.deepEqual(await repository.getMutationHiddenMessageIds(alice, bob), []);

  const olderThread = '22222222-2222-4222-8222-000000000001';
  const olderKey = { messageId: original.id, threadId: olderThread };
  assert.equal(await repository.applyMutationPage(page('2:3', '3:5', [], [oldKey, olderKey])), true);
  assert.equal((await repository.getMessages(alice, bob))[0].id, original.id);
  assert.deepEqual(await repository.getMutationHiddenMessageIds(alice, olderThread), [original.id]);
  assert.deepEqual(await repository.getMutationHiddenMessageIds(alice, bob), []);
});

const priorRecoveryGeneration = {
  generationId: '55555555-5555-4555-8555-000000000001',
  targetId: '55555555-5555-4555-8555-000000000002',
};
const currentRecoveryGeneration = {
  generationId: '55555555-5555-4555-8555-000000000003',
  targetId: '55555555-5555-4555-8555-000000000004',
};
const recoveryId = '55555555-5555-4555-8555-000000000005';
const recoveryProof = '55555555-5555-4555-8555-000000000006';
const recoveryAck = (index) => '66666666-6666-4666-8666-00000000000' + index;
const recoveryPage = (pageIndex, stage, entries = [], events = []) => ({
  ...currentRecoveryGeneration, recoveryId, pageIndex, stage, pageAck: recoveryAck(pageIndex), entries, events,
});
const recoveryEvent = (messageId, segment, txid, eventId, kind = 'invalidate') => ({
  messageId, segment, txid, eventId, kind, peerId: kind === 'invalidate' ? peer : null,
});
const recoveryUpsert = (messageId, fields = {}) => ({
  messageId, kind: 'upsert', message: {
    id: messageId, senderId: peer, receiverId: alice, body: 'canonical recovered text', messageType: 'text',
    createdAt: at, editedAt: at, deliveredAt: at, readAt: at, privateSeen: true,
    reactions: [{ userId: alice, emoji: '👍' }], mediaRequiresReauthorization: false,
    ...fields,
  },
});

const dr1SqlWire = process.env.CHAT_DR1_SQL_WIRE;
if (dr1SqlWire) test('DR-1 authenticated PostgreSQL pages promote and continue in a durable SQLite projection', async (t) => {
  const wire = JSON.parse(fs.readFileSync(dr1SqlWire, 'utf8'));
  const history = wire.historicalPages;
  const live = wire.livePages;
  const { generationId, targetId } = wire.ready;
  const identity = { generationId, targetId };
  const owner = 'e0110000-0000-4000-8000-000000000002'; // Synthetic SQL fixture owner.
  assert.equal(history.at(-1).stage, 'complete');
  assert.equal(live.at(-1).checkpointCursor, wire.ready.checkpointCursor);
  const f = fixture(t, { onDisk: true });
  await latchHistoricalRecovery(f.repository, owner, identity);
  let h = 0;
  let l = 0;
  let s = 0;
  let ordinaryIndex = 0;
  let provenReady = false;
  const dispatch = { ownerUserId: owner, client: { rpc(name, args) {
    assert.equal(args.p_generation_id, generationId);
    assert.equal(args.p_target_id, targetId);
    return { abortSignal: async () => {
      let data;
      if (name === 'rpc_chat_recovery_step') {
        assert.equal(args.p_ack, history[h - 1]?.pageAck ?? null);
        data = history[h++];
      } else if (name === 'rpc_chat_recovery_live_step') {
        assert.equal(args.p_proof, wire.ready.proof);
        data = live[l++];
      } else if (name === 'rpc_chat_recovery_snapshot_page') {
        assert.equal(args.p_proof, wire.ready.proof);
        assert.equal(args.p_ack, wire.snapshotPages[s - 1]?.pageAck ?? null);
        assert.deepEqual(await f.repository.getRecoveredMessages(owner, peer), []);
        data = wire.snapshotPages[s++] ?? wire.ready;
      } else {
        assert.equal(name, 'rpc_chat_mutation_page_v2');
        assert.equal(args.p_permit, wire.ready.permit);
        data = wire.ordinaryPages[ordinaryIndex];
        assert.equal(args.p_cursor, wire.ordinaryPages[ordinaryIndex - 1]?.nextCursor ?? wire.ready.cursor);
        if (provenReady) ordinaryIndex++;
      }
      assert.ok(data, 'only authenticated SQL wire fixtures may be consumed');
      return { data, error: null };
    } };
  } } };
  let transport = f.historicalRecovery();
  for (let run = 0; h < history.length && run < history.length; run++) {
    await transport.stageChatHistoricalRecovery(dispatch, identity, () => {}, () => {});
  }
  assert.equal(h, history.length);
  for (let run = 0; l < live.length && run < live.length; run++) {
    await transport.stageChatRecoveryLive(dispatch, identity, () => {});
  }
  assert.equal(l, live.length);
  assert.deepEqual(await f.repository.getRecoveredConversations(owner), []);
  assert.equal(await transport.promoteStagedChatRecovery(dispatch, identity, () => {}, () => {}), true);
  const restarted = f.restart();
  transport = f.reopenHistoricalRecovery();
  assert.equal((await restarted.getRecoveredFeed(owner)).cursor, wire.ready.cursor);
  assert.equal((await restarted.getRecoveredConversations(owner)).length,
    wire.snapshotPages.flatMap((page) => page.conversations).length);
  assert.equal(await restarted.getRecoveredFeed(alice), null);
  assert.equal(await restarted.getHistoricalRecoveryCheckpoint(owner, identity), null);
  provenReady = true;
  for (let run = 0; ordinaryIndex < wire.ordinaryPages.length && run < wire.ordinaryPages.length; run++) {
    await transport.drainRecoveredChatFeed(dispatch, identity, () => {});
  }
  assert.equal(ordinaryIndex, wire.ordinaryPages.length);
  assert.equal((await restarted.getRecoveredFeed(owner)).cursor, wire.ordinaryPages.at(-1).nextCursor);
});

const restoredChatConversation = (overrides = {}) => ({
  peerId: peer, latestMessageId: ids[0], latestAt: at, unreadCount: 0, peerName: 'Allowed peer',
  canSend: true, muted: false, pinned: false, archived: false, blockedByMe: false, blockedMe: false,
  ...overrides,
});

async function stageProjectionForPromotion(f) {
  const { repository } = f;
  const assertActive = () => {};
  await latchHistoricalRecovery(repository);
  const transport = f.historicalRecovery();
  let previous = null;
  for (const page of [
    recoveryPage(0, 'manifest', [
      recoveryUpsert(ids[0]), recoveryUpsert(ids[1], { body: 'will be tombstoned' }),
      recoveryUpsert(ids[2], { senderId: bob, body: 'will be absent' }),
    ]),
    recoveryPage(1, 'archive'),
    recoveryPage(2, 'catchup', [{ messageId: ids[1], kind: 'remove' }], [
      recoveryEvent(ids[1], '2', '748', '64', 'remove'),
    ]),
    { ...currentRecoveryGeneration, recoveryId, pageIndex: 3, stage: 'complete', proof: recoveryProof,
      resumeCursor: 'exact-E-cut' },
  ]) {
    const { checkpoint, entries } = transport.parseChatHistoricalRecoveryPage(
      page, alice, currentRecoveryGeneration, previous,
    );
    assert.equal(await repository.stageHistoricalRecoveryPage(alice, previous, checkpoint, entries, assertActive), true);
    previous = checkpoint;
  }
  assert.equal(await repository.recordChatRecoveryLiveIdle(alice, previous, null, 'exact-E-cut', assertActive), true);
  return { ...currentRecoveryGeneration, recoveryId, proof: recoveryProof, checkpointCursor: 'exact-E-cut' };
}

test('DR-1 durable snapshot resumes after restart and publishes only scoped reconstructed history', async (t) => {
  const f = fixture(t, { onDisk: true });
  const scope = await stageProjectionForPromotion(f);
  const allowed = restoredChatConversation();
  const snapshot = { ...scope, stage: 'snapshot', pageIndex: 0, pageAck: recoveryAck(1), conversations: [allowed] };
  const permit = recoveryAck(2);
  const ready = { ...scope, stage: 'promotion_ready', pageIndex: 1, permit, cursor: 'signed-v2-start',
    shareReadReceipts: false };
  const priorItem = { id: 'synthetic-recovery-draft', local_message_id: 'synthetic-recovery-draft',
    thread_id: peer, owner_user_id: alice, payload_json: JSON.stringify({ senderId: alice, receiverId: peer }),
    attempt_count: 0, max_attempts: 5, next_retry_at: null, status: 'queued', error_code: null, error_message: null,
    created_at: at, updated_at: at };
  const priorDraft = message(priorItem.id, { local_id: priorItem.id, sender_user_id: alice, receiver_user_id: peer,
    direction: 'outgoing', local_only: 1, status: 'pending', body: 'Preserved draft body' });
  await f.repository.upsertMessages(alice, peer, [message(ids[0], { body: 'Retired cached body' })]);
  await f.repository.enqueueMessageWithOutbox(alice, peer, priorDraft, priorItem);
  const rpc = (respond, repository) => ({
    ownerUserId: alice, client: { rpc(name, args) {
      if (name === 'rpc_chat_mutation_page_v2') return { abortSignal: async () => ({
        data: { ...scope, hasMore: false, events: [], entries: [], conversations: [], nextCursor: ready.cursor },
        error: null,
      }) };
      assert.equal(name, 'rpc_chat_recovery_snapshot_page');
      return { abortSignal: async () => respond(args.p_ack, repository) };
    } },
  });
  const first = f.historicalRecovery();
  await assert.rejects(first.promoteStagedChatRecovery(rpc(async (ack) => {
    if (!ack) return { data: snapshot, error: null };
    assert.equal(ack, (await f.repository.getChatRecoverySnapshotCheckpoint(alice)).pageAck);
    return { data: null, error: { code: 'synthetic_disconnect' } };
  }), currentRecoveryGeneration, () => {}, () => {}), /request_failed/);
  assert.deepEqual(await f.repository.getRecoveredMessages(alice, peer), []);
  assert.equal((await f.repository.getMutationGenerationState(alice)).cursor, '13337:63');
  const restarted = f.restart();
  const next = f.reopenHistoricalRecovery();
  assert.equal(await next.promoteStagedChatRecovery(rpc((ack) => {
    assert.equal(ack, snapshot.pageAck);
    return { data: ready, error: null };
  }), currentRecoveryGeneration, () => {}, () => {}), true);
  assert.deepEqual(await restarted.getRecoveredConversations(alice), [allowed]);
  assert.deepEqual(await restarted.getRecoveredMessages(alice, bob), []);
  assert.deepEqual((await restarted.getRecoveredMessages(alice, peer)).map((x) => [x.id, x.body]),
    [[ids[0], 'canonical recovered text']]);
  assert.equal((await restarted.getRecoveredFeed(alice)).cursor, ready.cursor);
  assert.equal((await restarted.getMutationGenerationState(alice)).phase, 'RECOVERED');
  assert.equal((await restarted.getOutboxItem(alice, priorItem.id)).recovery_quarantined, 1);
  assert.equal(await restarted.getRecoveredPendingCount(alice, peer), 1);
  assert.equal((await restarted.getMessages(alice, peer))[0].body, priorDraft.body);
  await assert.rejects(restarted.upsertMessages(alice, peer, [message(ids[1])], { legacyProjection: true }),
    /chat_mutation_generation_scope_invalid/);

  const laterItem = { ...priorItem, id: 'late-legacy-envelope', local_message_id: 'late-legacy-envelope' };
  await restarted.enqueueMessageWithOutbox(alice, peer, { ...priorDraft, id: laterItem.id, local_id: laterItem.id },
    laterItem, { legacyEnvelope: true });
  assert.equal((await restarted.getOutboxItem(alice, laterItem.id)).recovery_quarantined, 1);
  assert.equal(await restarted.getRecoveredPendingCount(alice, peer), 2);
  const update = {
    ...currentRecoveryGeneration, hasMore: false, nextCursor: 'signed-v2-next',
    events: [recoveryEvent(ids[0], '3', '820', '65', 'remove')],
    entries: [{ kind: 'remove', messageId: ids[0] }],
    conversations: [{ peerId: peer, removed: true }],
  };
  const drained = await next.drainRecoveredChatFeed({ ownerUserId: alice, client: { rpc(name, args) {
    assert.equal(name, 'rpc_chat_mutation_page_v2');
    assert.equal(args.p_permit, permit);
    assert.equal(args.p_cursor, ready.cursor);
    return { abortSignal: () => ({ data: update, error: null }) };
  } } }, currentRecoveryGeneration, () => {});
  assert.equal(drained.feed.cursor, update.nextCursor);
  assert.equal((await restarted.getRecoveredFeed(alice)).cursor, update.nextCursor);
  assert.deepEqual(await restarted.getRecoveredConversations(alice), []);
  assert.deepEqual(await restarted.getRecoveredMessages(alice, peer), []);
  assert.equal(await restarted.getRecoveredPendingCount(alice, peer), 0);
  assert.equal(await restarted.getRecoveredPendingCount(alice), 2);
  const exactFeed = await restarted.getRecoveredFeed(alice);
  assert.equal(await restarted.beginRecoveredFeedRenewal(alice, { ...exactFeed, cursor: 'superseded' }, () => {}), false);
  await assert.rejects(restarted.beginRecoveredFeedRenewal(alice, exactFeed, () => {
    throw new Error('retired renewal scope');
  }), /retired renewal scope/);
  assert.equal((await restarted.getRecoveredFeed(alice)).cursor, update.nextCursor);
  assert.equal(await restarted.beginRecoveredFeedRenewal(alice, exactFeed, () => {}), true);
  const reheld = f.restart();
  assert.equal((await reheld.getMutationGenerationState(alice)).phase, 'RECOVERY_BLOCKED');
  assert.equal(await reheld.getRecoveredFeed(alice), null);
  assert.deepEqual(await reheld.getRecoveredConversations(alice), []);
  assert.equal(await reheld.getChatRecoverySnapshotCheckpoint(alice), null);
  assert.equal((await reheld.getOutboxItem(alice, priorItem.id)).recovery_quarantined, 1);
  assert.equal((await reheld.getOutboxItem(alice, laterItem.id)).recovery_quarantined, 1);
  assert.ok((await reheld.getMessages(alice, peer)).some(row => row.body === priorDraft.body));
});

test('DR-1 promotion and cursor do not commit on quota failure, retired scope, or incomplete reconstruction', async (t) => {
  let failCommit = false;
  const f = fixture(t, { beforeCommit() { if (failCommit) throw new Error('synthetic SQLite quota'); } });
  const scope = await stageProjectionForPromotion(f);
  const checkpoint = { ...scope, pageIndex: 0, pageAck: recoveryAck(1) };
  const ready = { ...scope, pageIndex: 1, permit: recoveryAck(2), cursor: 'signed-v2-start', shareReadReceipts: false };
  const assertActive = () => {};
  assert.equal(await f.repository.stageChatRecoverySnapshot(alice, null, checkpoint, [
    restoredChatConversation({ latestMessageId: ids[1] }),
  ], 'restart', assertActive), true);
  await assert.rejects(f.repository.promoteChatRecoverySnapshot(alice, checkpoint, ready, assertActive),
    /chat_recovered_projection_incomplete/);
  assert.equal(await f.repository.getRecoveredFeed(alice), null);
  assert.equal(await f.repository.stageChatRecoverySnapshot(alice, checkpoint, checkpoint, [
    restoredChatConversation(),
  ], 'replace', assertActive), true);
  await assert.rejects(f.repository.promoteChatRecoverySnapshot(alice, checkpoint, ready, () => {
    throw new Error('retired lease');
  }), /retired lease/);
  failCommit = true;
  await assert.rejects(f.repository.promoteChatRecoverySnapshot(alice, checkpoint, ready, assertActive),
    /synthetic SQLite quota/);
  assert.equal(await f.repository.getRecoveredFeed(alice), null);
  assert.deepEqual(await f.repository.getRecoveredConversations(alice), []);
  assert.equal((await f.repository.getMutationGenerationState(alice)).cursor, '13337:63');
  failCommit = false;
  assert.equal(await f.repository.promoteChatRecoverySnapshot(alice, checkpoint, ready, assertActive), true);
  assert.equal((await f.repository.getRecoveredFeed(alice)).cursor, ready.cursor);
});

async function latchHistoricalRecovery(repository, ownerUserId = alice, identity = currentRecoveryGeneration) {
  const active = await repository.getMutationGenerationState(ownerUserId);
  assert.equal(await repository.recordMutationGenerationState(ownerUserId, active, {
    phase: 'NORMAL', active: priorRecoveryGeneration, observed: priorRecoveryGeneration,
  }, () => {}), true);
  assert.equal(await repository.applyMutationPage({
    ...page('0:0', '13337:63', []), ownerUserId,
  }, priorRecoveryGeneration), true);
  const old = await repository.getMutationGenerationState(ownerUserId);
  assert.equal(await repository.recordMutationGenerationState(ownerUserId, old, {
    phase: 'RECOVERY_BLOCKED', active: priorRecoveryGeneration, observed: identity,
  }, () => {}), true);
}

function recoveryDispatch(handlePage, ownerUserId = alice, identity = currentRecoveryGeneration) {
  return {
    ownerUserId,
    client: {
      rpc(name, args) {
        assert.equal(name, 'rpc_chat_recovery_step');
        assert.deepEqual({
          generationId: args.p_generation_id, targetId: args.p_target_id,
        }, identity);
        return { abortSignal: () => handlePage(args) };
      },
    },
  };
}

test('historical snapshot staging atomically resumes the last ACK and retains queued media and ordinary checkpoint', async (t) => {
  const f = fixture(t, { onDisk: true });
  await latchHistoricalRecovery(f.repository);
  await f.repository.upsertMessages(alice, peer, [message(ids[0], { body: 'quarantined before restore' })]);
  const pending = '{"file":"file:///synthetic-queued-attachment.jpg"}';
  f.database.prepare(`
    insert into chat_pending_outbox (id, local_message_id, thread_id, owner_user_id, payload_json, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?, ?)
  `).run('temp-recovery', 'temp-recovery', peer, alice, pending, at, at);

  const first = recoveryPage(0, 'manifest', [recoveryUpsert(ids[0])]);
  const firstTransport = recoveryDispatch((args) => {
    if (args.p_ack === null) {
      assert.equal(args.p_recovery_id, null);
      return { data: first, error: null };
    }
    assert.equal(args.p_ack, first.pageAck);
    assert.equal(args.p_recovery_id, recoveryId);
    // The wire sees this receipt only after the page and projection committed.
    assert.equal(f.database.prepare('select page_ack from chat_historical_recovery').get().page_ack, first.pageAck);
    assert.equal(f.database.prepare('select count(*) as count from chat_historical_recovery_projection').get().count, 1);
    return { data: null, error: { code: 'synthetic-network-disconnection' } };
  });
  const phase = f.historicalRecovery();
  await assert.rejects(phase.stageChatHistoricalRecovery(firstTransport, currentRecoveryGeneration, () => {}, () => {}),
    /request_failed/);

  const restarted = f.restart();
  const resume = f.reopenHistoricalRecovery();
  const oldAck = await restarted.getHistoricalRecoveryCheckpoint(alice, currentRecoveryGeneration);
  assert.equal(oldAck.pageAck, first.pageAck);
  assert.equal(await restarted.getHistoricalRecoveryCheckpoint(bob, currentRecoveryGeneration), null);
  const photo = recoveryUpsert(ids[1], {
    messageType: 'image', body: null, mediaRequiresReauthorization: true,
    storagePath: 'must-not-enter-staged-projection', signedUrl: 'https://synthetic.invalid/forbidden',
  });
  const pages = [
    recoveryPage(1, 'archive', [{ messageId: ids[0], kind: 'remove' }], [
      recoveryEvent(ids[0], '1', '13337', '63', 'remove'),
    ]),
    recoveryPage(2, 'archive', [photo], [recoveryEvent(ids[1], '2', '748', '64')]),
    recoveryPage(3, 'catchup', [photo, recoveryUpsert(ids[2])], [
      recoveryEvent(ids[1], '3', '890', '70'), recoveryEvent(ids[2], '3', '890', '71'),
    ]),
    { ...currentRecoveryGeneration, recoveryId, pageIndex: 4, stage: 'complete',
      proof: recoveryProof, resumeCursor: 'opaque-resume-cursor' },
  ];
  const acknowledgements = [];
  const resumedTransport = recoveryDispatch((args) => {
    assert.equal(args.p_recovery_id, recoveryId);
    assert.equal(args.p_ack, f.database.prepare('select page_ack from chat_historical_recovery').get().page_ack);
    const index = acknowledgements.length;
    assert.equal(args.p_ack, recoveryAck(index));
    acknowledgements.push(args.p_ack);
    return { data: pages[index], error: null };
  });
  assert.equal(await resume.stageChatHistoricalRecovery(resumedTransport, currentRecoveryGeneration, () => {}, () => {}), true);
  assert.equal(acknowledgements.length, 4);
  const completed = await restarted.getHistoricalRecoveryCheckpoint(alice, currentRecoveryGeneration);
  assert.equal(completed.proof, recoveryProof);
  assert.equal(completed.resumeCursor, 'opaque-resume-cursor');
  const projection = f.database.prepare(`
    select message_id, message_json from chat_historical_recovery_projection staged where owner_user_id = ?
      and not exists (select 1 from chat_historical_recovery_projection later
        where later.owner_user_id = staged.owner_user_id and later.message_id = staged.message_id
          and later.page_index > staged.page_index) order by message_id
  `).all(alice);
  assert.equal(projection.length, 3);
  assert.equal(projection[0].message_json, null);
  const storedPhoto = JSON.parse(projection[1].message_json);
  assert.equal(storedPhoto.mediaRequiresReauthorization, true);
  assert.equal(storedPhoto.storagePath, undefined);
  assert.equal(storedPhoto.signedUrl, undefined);
  const storedText = JSON.parse(projection[2].message_json);
  assert.equal(storedText.readAt, at);
  assert.equal(storedText.privateSeen, true);
  assert.deepEqual(storedText.reactions, [{ userId: alice, emoji: '👍' }]);
  const ordinary = await restarted.getMutationGenerationState(alice);
  assert.equal(ordinary.phase, 'RECOVERY_BLOCKED');
  assert.equal(ordinary.cursor, '13337:63');
  assert.deepEqual(ordinary.active, priorRecoveryGeneration);
  assert.equal((await restarted.getMessages(alice, peer))[0].body, 'quarantined before restore');
  assert.equal((await restarted.getOutboxItem(alice, 'temp-recovery')).payload_json, pending);
});

test('historical recovery refuses malformed participants or completion and rolls back a switched-owner page', async (t) => {
  let active = true;
  const f = fixture(t, {
    afterAsyncWrite: async (sql) => {
      if (sql.includes('insert into chat_historical_recovery_projection')) active = false;
    },
  });
  await latchHistoricalRecovery(f.repository);
  const { parseChatHistoricalRecoveryPage } = f.historicalRecovery();
  const ownPage = recoveryPage(0, 'manifest', [recoveryUpsert(ids[0])]);
  const pageForOutsider = recoveryPage(0, 'manifest', [recoveryUpsert(ids[0], { receiverId: bob })]);
  assert.throws(() => parseChatHistoricalRecoveryPage(pageForOutsider, alice, currentRecoveryGeneration, null),
    /page_invalid/);
  assert.throws(() => parseChatHistoricalRecoveryPage({
    ...currentRecoveryGeneration, recoveryId, pageIndex: 0, stage: 'complete',
    proof: recoveryProof, resumeCursor: 'malformed-early-completion',
  }, alice, currentRecoveryGeneration, null), /page_invalid/);
  const parsed = parseChatHistoricalRecoveryPage(ownPage, alice, currentRecoveryGeneration, null);
  assert.equal(await f.repository.stageHistoricalRecoveryPage(bob, null, parsed.checkpoint, parsed.entries, () => {}), false);
  await assert.rejects(f.repository.stageHistoricalRecoveryPage(alice, null, parsed.checkpoint, parsed.entries, () => {
    if (!active) throw new Error('synthetic owner switched');
  }), /owner switched/);
  assert.equal(await f.repository.getHistoricalRecoveryCheckpoint(alice, currentRecoveryGeneration), null);
  assert.equal(f.database.prepare('select count(*) as count from chat_historical_recovery_projection').get().count, 0);
});

test('a changed unacknowledged historical page replaces its entire contribution after a lost refresh response', async (t) => {
  const f = fixture(t, { onDisk: true });
  await latchHistoricalRecovery(f.repository);
  const original = recoveryPage(0, 'manifest', [recoveryUpsert(ids[0]), recoveryUpsert(ids[1])]);
  const changed = {
    ...recoveryPage(0, 'manifest', [recoveryUpsert(ids[1], { body: 'authorized replacement only' })]),
    pageAck: '77777777-7777-4777-8777-000000000001',
  };
  let refetch = false;
  const firstTransport = recoveryDispatch((args) => {
    if (args.p_recovery_id === null) return { data: original, error: null };
    if (args.p_ack === original.pageAck) {
      return { data: null, error: { code: '40001', message: 'CHAT_RECOVERY_PAGE_CHANGED' } };
    }
    assert.equal(args.p_ack, null);
    refetch = true;
    return { data: null, error: { code: 'synthetic-refresh-response-lost' } };
  });
  await assert.rejects(f.historicalRecovery().stageChatHistoricalRecovery(
    firstTransport, currentRecoveryGeneration, () => {}, () => {},
  ), /request_failed/);
  assert.equal(refetch, true);
  assert.equal((await f.repository.getHistoricalRecoveryCheckpoint(alice, currentRecoveryGeneration)).pageAck, original.pageAck);
  assert.equal(f.database.prepare('select count(*) as count from chat_historical_recovery_projection').get().count, 2);

  const restarted = f.restart();
  const requests = [];
  const resumed = recoveryDispatch((args) => {
    assert.equal(args.p_recovery_id, recoveryId);
    requests.push(args.p_ack);
    if (args.p_ack === original.pageAck) {
      return { data: null, error: { code: '22023', message: 'CHAT_RECOVERY_INVALID_ACK' } };
    }
    if (args.p_ack === null) return { data: changed, error: null };
    assert.equal(args.p_ack, changed.pageAck);
    const staged = f.database.prepare('select message_id, message_json from chat_historical_recovery_projection').all();
    assert.deepEqual(staged.map((row) => row.message_id), [ids[1]]);
    assert.equal(JSON.parse(staged[0].message_json).body, 'authorized replacement only');
    assert.equal(f.database.prepare('select page_ack from chat_historical_recovery').get().page_ack, changed.pageAck);
    return { data: null, error: { code: 'synthetic-ack-response-lost' } };
  });
  await assert.rejects(f.reopenHistoricalRecovery().stageChatHistoricalRecovery(
    resumed, currentRecoveryGeneration, () => {}, () => {},
  ), /request_failed/);
  assert.deepEqual(requests, [original.pageAck, null, changed.pageAck]);
  const saved = await restarted.getHistoricalRecoveryCheckpoint(alice, currentRecoveryGeneration);
  assert.equal(saved.pageIndex, 0);
  assert.equal(saved.pageAck, changed.pageAck);
  assert.equal((await restarted.getMutationGenerationState(alice)).cursor, '13337:63');
});

const actualWireArtifact = process.env.CHAT_HISTORICAL_RECOVERY_SQL_FIXTURE;
if (actualWireArtifact) test('authenticated PostgreSQL owner pages stage unchanged in real SQLite', async (t) => {
  const f = fixture(t, { onDisk: true });
  const ownerUserId = 'e0110000-0000-4000-8000-000000000002';
  const wire = JSON.parse(fs.readFileSync(actualWireArtifact, 'utf8'));
  assert.ok(Array.isArray(wire) && wire.length >= 4);
  const { generationId, targetId } = wire[0];
  const identity = { generationId, targetId };
  await latchHistoricalRecovery(f.repository, ownerUserId, identity);
  let requested = 0;
  const transport = recoveryDispatch((args) => {
    const previous = wire[requested - 1];
    assert.equal(args.p_ack, previous?.pageAck ?? null);
    assert.equal(args.p_recovery_id, previous?.recoveryId ?? null);
    const data = wire[requested++];
    assert.ok(data, 'only retained SQL wire pages may be consumed');
    return { data, error: null };
  }, ownerUserId, identity);
  let completed = false;
  const historical = f.historicalRecovery();
  for (let run = 0; run < wire.length && !completed; run += 1) {
    completed = await historical.stageChatHistoricalRecovery(transport, identity, () => {}, () => {});
  }
  assert.equal(completed, true);
  assert.equal(requested, wire.length);
  const proof = await f.repository.getHistoricalRecoveryCheckpoint(ownerUserId, identity);
  assert.equal(proof.proof, wire.at(-1).proof);
  assert.equal(proof.resumeCursor, wire.at(-1).resumeCursor);
  const state = await f.repository.getMutationGenerationState(ownerUserId);
  assert.equal(state.phase, 'RECOVERY_BLOCKED');
  assert.equal(state.cursor, '13337:63');
  const entries = f.database.prepare('select count(*) as count from chat_historical_recovery_projection').get().count;
  assert.equal(entries, wire.reduce((sum, page) => sum + (page.entries?.length ?? 0), 0));
});

async function completeRecoveryHistory(repository) {
  await latchHistoricalRecovery(repository);
  let previous = null;
  for (const [pageIndex, stage] of ['manifest', 'archive', 'catchup'].entries()) {
    const checkpoint = { ...currentRecoveryGeneration, recoveryId, pageIndex, stage,
      pageAck: recoveryAck(pageIndex), proof: null, resumeCursor: null };
    assert.equal(await repository.stageHistoricalRecoveryPage(alice, previous, checkpoint, [], activeSession), true);
    previous = checkpoint;
  }
  const history = {
    ...currentRecoveryGeneration, recoveryId, pageIndex: 3, stage: 'complete', pageAck: null,
    proof: recoveryProof, resumeCursor: 'synthetic-historical-live-boundary',
  };
  assert.equal(await repository.stageHistoricalRecoveryPage(alice, previous, history, [], activeSession), true);
  return history;
}

const livePage = (history, pageIndex, eventKeys, overrides = {}) => ({
  generationId: history.generationId, targetId: history.targetId, recoveryId: history.recoveryId,
  proof: history.proof, pageIndex, pageAck: recoveryAck(pageIndex), eventKeys, ...overrides,
});
const liveEntry = (id, body = null) => ({
  messageId: id, kind: body === null ? 'remove' : 'upsert', messageJson: body,
});

test('SQLite v14 resumes staged live work and preserves quarantined canonical state and the old checkpoint', async (t) => {
  const f = fixture(t, { onDisk: true });
  const history = await completeRecoveryHistory(f.repository);
  const path = 'file:///synthetic-local-outbox-photo.jpg';
  f.database.prepare(`
    insert into chat_pending_outbox (id, local_message_id, thread_id, owner_user_id, payload_json, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?, ?)
  `).run('queued-live-recovery', 'queued-live-recovery', peer, alice, JSON.stringify({ path }), at, at);
  await f.repository.upsertMessages(alice, peer, [message(ids[0])]);
  f.database.exec(`
    drop table chat_recovery_live;
    drop trigger chat_outbox_quarantine_on_generation_insert;
    drop trigger chat_outbox_quarantine_on_generation_change;
    drop trigger chat_outbox_quarantine_on_enqueue;
    drop trigger chat_outbox_quarantine_prevents_write;
    drop table chat_outbox_recovery_quarantine;
    insert or replace into local_schema_meta values ('chat_schema_version', '13', 'legacy');
  `);
  await f.runMigrations();
  assert.deepEqual({ ...await f.repository.getHistoricalRecoveryCheckpoint(alice, currentRecoveryGeneration) }, history);
  assert.equal(await f.repository.getChatRecoveryLiveCheckpoint(alice, history), null);
  assert.equal(await f.repository.recordChatRecoveryLiveIdle(alice, history, null, 'synthetic-idle-boundary', activeSession), true);
  const beforePage = await f.repository.getChatRecoveryLiveCheckpoint(alice, history);
  assert.equal(beforePage.pageIndex, history.pageIndex);
  assert.equal(beforePage.pageAck, null);
  assert.equal(beforePage.eventKeys, null);
  const next = livePage(history, 4, '3:901:11');
  assert.equal(await f.repository.stageChatRecoveryLivePage(alice, history, beforePage, next,
    [liveEntry(ids[0])], activeSession), true);
  const restarted = f.restart();
  const durable = await restarted.getChatRecoveryLiveCheckpoint(alice, history);
  assert.deepEqual({ ...durable }, { ...next, idleCursor: null });
  assert.equal(f.database.prepare('select message_json from chat_historical_recovery_projection where page_index = 4')
    .get().message_json, null);
  assert.equal(await restarted.getChatRecoveryLiveCheckpoint(bob, history), null);
  assert.equal(await restarted.recordChatRecoveryLiveIdle(alice, history, beforePage, 'stale-idle-cursor', activeSession), false);
  assert.equal(await restarted.recordChatRecoveryLiveIdle(alice, history, durable, 'authorized-next-idle', activeSession), true);
  assert.deepEqual({ ...await restarted.getChatRecoveryLiveCheckpoint(alice, history) }, { ...next, idleCursor: 'authorized-next-idle' });
  assert.equal((await restarted.getMutationGenerationState(alice)).phase, 'RECOVERY_BLOCKED');
  assert.equal((await restarted.getMutationGenerationState(alice)).cursor, '13337:63');
  assert.equal((await restarted.getMessages(alice, peer))[0].body, 'Synthetic message');
  const queued = await restarted.getOutboxItem(alice, 'queued-live-recovery');
  assert.equal(JSON.parse(queued.payload_json).path, path);
  assert.equal(queued.recovery_quarantined, 1);
});

test('live page refresh replaces a whole unacknowledged contribution and fences stale proofs and event ranges', async (t) => {
  const f = fixture(t);
  const history = await completeRecoveryHistory(f.repository);
  const staleHistory = { ...history, proof: recoveryAck(9) };
  const stalePage = livePage(staleHistory, 4, '3:901:11');
  assert.equal(await f.repository.stageChatRecoveryLivePage(alice, staleHistory, null, stalePage,
    [liveEntry(ids[0])], activeSession), false);
  const first = livePage(history, 4, '3:901:11,3:901:12');
  assert.equal(await f.repository.stageChatRecoveryLivePage(bob, history, null, first,
    [liveEntry(ids[0])], activeSession), false);
  assert.equal(await f.repository.stageChatRecoveryLivePage(alice, history, null, first,
    [liveEntry(ids[0], '{"body":"old preview"}'), liveEntry(ids[1])], activeSession), true);
  const expected = await f.repository.getChatRecoveryLiveCheckpoint(alice, history);
  assert.equal(await f.repository.stageChatRecoveryLivePage(alice, history, null, first,
    [liveEntry(ids[0])], activeSession), false);
  await assert.rejects(f.repository.stageChatRecoveryLivePage(alice, history, expected,
    livePage(history, 4, '3:901:12'), [liveEntry(ids[1])], activeSession, true), /checkpoint_invalid/);
  const refreshed = { ...first, pageAck: recoveryAck(8) };
  assert.equal(await f.repository.stageChatRecoveryLivePage(alice, history, expected, refreshed,
    [liveEntry(ids[1])], activeSession, true), true);
  assert.deepEqual(f.database.prepare('select message_id from chat_historical_recovery_projection where page_index = 4')
    .all().map((row) => row.message_id), [ids[1]]);
  const afterRefresh = await f.repository.getChatRecoveryLiveCheckpoint(alice, history);
  assert.equal(await f.repository.recordChatRecoveryLiveIdle(alice, history, afterRefresh, 'accepted-boundary', activeSession), true);
  const idle = await f.repository.getChatRecoveryLiveCheckpoint(alice, history);
  await assert.rejects(f.repository.stageChatRecoveryLivePage(alice, history, idle, refreshed,
    [liveEntry(ids[1])], activeSession, true), /checkpoint_invalid/);
});

test('live staging and final idle SQLite failures roll back across account changes and restart', async (t) => {
  let retired = false;
  let failCommit = false;
  let retireOnWrite = true;
  const f = fixture(t, {
    onDisk: true,
    afterAsyncWrite: async (sql) => {
      if (retireOnWrite && sql.includes('insert into chat_recovery_live')) retired = true;
    },
    beforeCommit: () => {
      if (failCommit) throw new Error('synthetic live SQLite commit failed');
    },
  });
  const history = await completeRecoveryHistory(f.repository);
  const next = livePage(history, 4, '3:901:12');
  const currentOwner = () => {
    if (retired) throw new Error('synthetic recovery owner retired');
  };
  await assert.rejects(f.repository.stageChatRecoveryLivePage(alice, history, null, next,
    [liveEntry(ids[0])], currentOwner), /owner retired/);
  assert.equal(f.database.prepare('select count(*) as count from chat_historical_recovery_projection where page_index = 4')
    .get().count, 0);
  assert.equal(await f.repository.getChatRecoveryLiveCheckpoint(alice, history), null);
  retired = false;
  retireOnWrite = false;
  assert.equal(await f.repository.stageChatRecoveryLivePage(alice, history, null, next,
    [liveEntry(ids[0])], currentOwner), true);
  const staged = await f.repository.getChatRecoveryLiveCheckpoint(alice, history);
  failCommit = true;
  await assert.rejects(f.repository.recordChatRecoveryLiveIdle(alice, history, staged, 'candidate-boundary', currentOwner),
    /commit failed/);
  failCommit = false;
  const reopened = f.restart();
  assert.deepEqual(await reopened.getChatRecoveryLiveCheckpoint(alice, history), staged);
  assert.equal((await reopened.getMutationGenerationState(alice)).cursor, '13337:63');
  assert.equal((await reopened.getMutationGenerationState(alice)).phase, 'RECOVERY_BLOCKED');
});

const liveWireDirectory = process.env.CHAT_RECOVERY_LIVE_SQL_FIXTURE;
if (liveWireDirectory) test('authenticated PostgreSQL historical and live pages stage durably while ordinary Chat stays held', async (t) => {
  const f = fixture(t, { onDisk: true });
  const ownerUserId = 'e0110000-0000-4000-8000-000000000002';
  const historyWire = JSON.parse(fs.readFileSync(path.join(liveWireDirectory, 'owner-recovery-pages.json'), 'utf8'));
  const liveWire = JSON.parse(fs.readFileSync(path.join(liveWireDirectory, 'owner-live-pages.json'), 'utf8'));
  const { generationId, targetId } = historyWire[0];
  const identity = { generationId, targetId };
  await latchHistoricalRecovery(f.repository, ownerUserId, identity);
  let historicalIndex = 0;
  const transport = recoveryDispatch((args) => {
    const previous = historyWire[historicalIndex - 1];
    assert.equal(args.p_ack, previous?.pageAck ?? null);
    assert.equal(args.p_recovery_id, previous?.recoveryId ?? null);
    const data = historyWire[historicalIndex++];
    assert.ok(data, 'only the retained historical SQL response may be consumed');
    return { data, error: null };
  }, ownerUserId, identity);
  for (let run = 0; historicalIndex < historyWire.length && run < historyWire.length; run += 1) {
    await f.historicalRecovery().stageChatHistoricalRecovery(transport, identity, activeSession, activeSession);
  }
  assert.equal(historicalIndex, historyWire.length);
  const completed = await f.repository.getHistoricalRecoveryCheckpoint(ownerUserId, identity);
  assert.equal(completed.proof, historyWire.at(-1).proof);
  let liveIndex = 0;
  let droppedResponse = false;
  let lastDurableAck = null;
  const liveTransport = {
    ownerUserId,
    client: {
      rpc(name, args) {
        assert.equal(name, 'rpc_chat_recovery_live_step');
        assert.deepEqual(args, {
          p_generation_id: generationId, p_target_id: targetId,
          p_recovery_id: completed.recoveryId, p_proof: completed.proof, p_ack: lastDurableAck,
        });
        const persisted = f.database.prepare('select page_ack from chat_recovery_live where owner_user_id = ?').get(ownerUserId);
        assert.equal(persisted?.page_ack ?? null, lastDurableAck);
        return { abortSignal() {
          if (liveIndex === 1 && !droppedResponse) {
            droppedResponse = true;
            return { data: null, error: { code: 'synthetic-offline' } };
          }
          const data = liveWire[liveIndex++];
          assert.ok(data, 'only the retained live SQL response may be consumed');
          if (data.stage === 'live') lastDurableAck = data.pageAck;
          return { data, error: null };
        } };
      },
    },
  };
  await assert.rejects(
    f.historicalRecovery().stageChatRecoveryLive(liveTransport, identity, activeSession),
    /request_failed/,
  );
  assert.equal(droppedResponse, true);
  const reopened = f.restart();
  const afterFailure = await reopened.getChatRecoveryLiveCheckpoint(ownerUserId, completed);
  assert.equal(afterFailure.pageIndex, liveWire[0].pageIndex);
  assert.equal(afterFailure.pageAck, liveWire[0].pageAck);
  for (let run = 0; liveIndex < liveWire.length && run < liveWire.length; run += 1) {
    await f.reopenHistoricalRecovery().stageChatRecoveryLive(liveTransport, identity, activeSession);
  }
  assert.equal(liveIndex, liveWire.length);
  const idle = liveWire.at(-1);
  const last = await reopened.getChatRecoveryLiveCheckpoint(ownerUserId, completed);
  assert.equal(last.idleCursor, idle.checkpointCursor);
  assert.equal(last.pageIndex, idle.pageIndex - 1);
  assert.equal(last.pageAck, lastDurableAck);
  const state = await reopened.getMutationGenerationState(ownerUserId);
  assert.equal(state.phase, 'RECOVERY_BLOCKED');
  assert.equal(state.cursor, '13337:63');
  assert.deepEqual(state.active, priorRecoveryGeneration);
  assert.equal(f.database.prepare('select count(*) as count from chat_messages where owner_user_id = ?').get(ownerUserId).count, 0);
  assert.equal(f.database.prepare('select count(*) as count from chat_historical_recovery_projection where owner_user_id = ?')
    .get(ownerUserId).count, [...historyWire, ...liveWire].reduce((sum, page) => sum + (page.entries?.length ?? 0), 0));
});

test('v19 public replay stores retries across restart and fences privacy, scope and revision drift', async (t) => {
  const f = fixture(t, { onDisk: true });
  const gen = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const active = () => {};
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, gen.generationId, gen.targetId, gen.generationId, gen.targetId);
  f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`).run(ids[0], peer, alice, peer, alice, at, at);
  const ticket = await f.repository.beginReadPreferenceSnapshotFetch(alice, gen, active);
  await f.repository.saveReadPreferenceSnapshot(alice, gen, ticket, { enabled: true, revision: '7' }, active);
  const token = await f.repository.getReadPreferenceObservationToken(alice, gen, active);
  await f.repository.recordQualifiedReadObservation(alice, peer, ids[0], gen, active, false, token);
  assert.equal(await f.repository.getNextPublicReadObservation(alice, gen), null, 'private seen must be confirmed first');
  await f.repository.confirmQualifiedReadPrivateSeen(alice, peer, ids[0], gen, active);
  const first = await f.repository.getNextPublicReadObservation(alice, gen);
  assert.equal(first.messageId, ids[0]);
  assert.equal(await f.repository.settlePublicReadObservation(alice, peer, ids[0], gen, 0, 'retry', 123456, active), true);
  const repo = f.restart();
  const afterRestart = await repo.getNextPublicReadObservation(alice, gen);
  assert.equal(afterRestart.attempts, 1);
  assert.equal(afterRestart.nextAttemptAt, 123456);
  assert.equal(await repo.getNextPublicReadObservation(bob, gen), null);
  assert.equal(await repo.settlePublicReadObservation(alice, peer, ids[0], gen, 0, 'submitted', 0, active), false, 'stale attempt cannot settle');
  assert.equal(await repo.settlePublicReadObservation(alice, peer, ids[0], gen, 1, 'blocked', 0, active), true);
  assert.equal(await repo.getNextPublicReadObservation(alice, gen), null);
  await repo.reconsiderBlockedPublicReadObservations(alice, gen, active);
  assert.equal((await repo.getNextPublicReadObservation(alice, gen)).attempts, 2);
  assert.equal(await repo.settlePublicReadObservation(alice, peer, ids[0], gen, 1, 'submitted', 0, active), false,
    'an older blocked response cannot settle a reconsidered attempt');
  f.database.prepare('update chat_qualified_read_observations set public_attempts = 32 where owner_user_id = ?').run(alice);
  assert.equal(await repo.settlePublicReadObservation(alice, peer, ids[0], gen, 32, 'retry', 123456, active), true);
  assert.equal((await repo.getNextPublicReadObservation(alice, gen)).attempts, 33);
  assert.equal(await repo.settlePublicReadObservation(alice, peer, ids[0], gen, 32, 'submitted', 0, active), false,
    'attempt identity does not saturate at the backoff cap');
  f.database.prepare('update chat_qualified_read_observations set public_attempts = ? where owner_user_id = ?')
    .run(Number.MAX_SAFE_INTEGER - 1, alice);
  assert.equal(await repo.settlePublicReadObservation(alice, peer, ids[0], gen, Number.MAX_SAFE_INTEGER - 1,
    'retry', 123456, active), true);
  await repo.reconsiderBlockedPublicReadObservations(alice, gen, active);
  assert.equal(await repo.getNextPublicReadObservation(alice, gen), null,
    'exhausted CAS identity cannot be automatically reset or sent again');
  const change = await repo.beginLocalReadPreferenceChange(alice, gen, active);
  assert.equal(await repo.getNextPublicReadObservation(alice, gen), null, 'pending opt-out blocks replay');
  await repo.finishLocalReadPreferenceChange(alice, gen, change, active);
  const fresh = await repo.beginReadPreferenceSnapshotFetch(alice, gen, active);
  await repo.saveReadPreferenceSnapshot(alice, gen, fresh, { enabled: false, revision: '8' }, active);
  await repo.reconsiderBlockedPublicReadObservations(alice, gen, active);
  assert.equal(await repo.getNextPublicReadObservation(alice, gen), null);
  assert.equal(f.database.prepare('select public_state as state from chat_qualified_read_observations').get().state, 'withheld');
  f.database.prepare("update chat_mutation_generation set phase = 'GENERATION_MISMATCH', observed_generation_id = ? where owner_user_id = ?").run('cccccccc-cccc-4ccc-8ccc-cccccccccccc', alice);
  await assert.rejects(repo.reconsiderBlockedPublicReadObservations(alice, gen, active));
});

test('v18 to v19 migration preserves observations and treats legacy public status as pending', async (t) => {
  const f = fixture(t);
  f.database.exec(`drop index if exists idx_chat_public_read_due;
    alter table chat_qualified_read_observations drop column public_state;
    alter table chat_qualified_read_observations drop column public_attempts;
    alter table chat_qualified_read_observations drop column public_next_attempt_at;
    insert or replace into local_schema_meta values ('chat_schema_version', '18', 'legacy');`);
  f.database.prepare(`insert into chat_qualified_read_observations
    (owner_user_id, generation_id, target_id, peer_user_id, message_id, qualified_at)
    values (?, ?, ?, ?, ?, ?)`).run(alice, 'generation', 'target', peer, ids[0], at);
  await f.runMigrations();
  const row = f.database.prepare('select public_state as state, public_attempts as attempts from chat_qualified_read_observations').get();
  assert.equal(row.state, 'pending');
  assert.equal(row.attempts, 0);
});

test('public replay integrates durable SQLite, guarded transport, restart and privacy fences', { timeout: 20000 }, async (t) => {
  const f = fixture(t, { onDisk: true });
  let repo = f.repository;
  const gen = { generationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const { createPublicReadReplay, CHAT_PUBLIC_READ_REPLAY_ENABLED } = f.loadModule('lib/chat/read-state/public-read-replay');
  const { submitGuardedOfflineRead } = f.loadModule('lib/chat/read-state/guarded-offline-read');
  assert.equal(CHAT_PUBLIC_READ_REPLAY_ENABLED, false, 'the runtime gate stays disabled');
  f.database.prepare(`insert into chat_mutation_generation
    (owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id)
    values (?, 'NORMAL', ?, ?, ?, ?)`).run(alice, gen.generationId, gen.targetId, gen.generationId, gen.targetId);
  const addMessage = (id) => f.database.prepare(`insert into chat_messages
    (id, thread_id, owner_user_id, sender_user_id, receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, ?, ?, ?, 'text', 'delivered', 'incoming', ?, ?)`).run(id, peer, alice, peer, alice, at, at);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (predicate) => {
    for (let index = 0; index < 250 && !predicate(); index++) await sleep(20);
    assert.ok(predicate(), 'worker did not reach the expected durable state');
  };
  let current = true;
  let sessionOwner = alice;
  let mode = 'retry';
  let releaseTransport;
  const calls = [];
  const dispatch = {
    ownerUserId: alice, recovered: null, isCurrent: () => current && sessionOwner === alice,
    client: { rpc: async (name, args) => {
      assert.equal(name, 'rpc_ack_chat_read_if_preference_unchanged');
      assert.equal(args.p_peer_user_id, peer);
      assert.equal(args.p_expected_generation, gen.generationId);
      assert.equal(args.p_expected_target, gen.targetId);
      calls.push({ ...args });
      if (mode === 'retry') return { data: null, error: { code: '08006' }, status: 503 };
      if (mode === 'hold') await new Promise((resolve) => { releaseTransport = resolve; });
      return { data: { kind: 'submitted', changed: 1 }, error: null };
    } },
  };
  const active = () => { if (!current) throw new Error('retired'); };
  const row = (id) => f.database.prepare(`select public_state, public_attempts, public_next_attempt_at
    from chat_qualified_read_observations where owner_user_id = ? and message_id = ?`).get(alice, id);
  const makeObservation = async (id, revision) => {
    addMessage(id);
    const token = await repo.getReadPreferenceObservationToken(alice, gen, active);
    assert.equal(token.revision, revision);
    assert.equal(await repo.recordQualifiedReadObservation(alice, peer, id, gen, active, false, token), true);
    assert.equal(await repo.confirmQualifiedReadPrivateSeen(alice, peer, id, gen, active), true);
  };
  const worker = () => createPublicReadReplay({
    owner: alice, isActive: () => current, begin: () => dispatch,
    generation: (owner) => repo.getMutationGenerationState(owner),
    next: (owner, generation) => repo.getNextPublicReadObservation(owner, generation),
    submit: (api, generation, other, id) => submitGuardedOfflineRead(api, generation, other, id, repo),
    settle: (...args) => repo.settlePublicReadObservation(...args),
    reconsider: (...args) => repo.reconsiderBlockedPublicReadObservations(...args),
  }, true);
  let running;
  t.after(() => running?.stop());
  const ticket = await repo.beginReadPreferenceSnapshotFetch(alice, gen, active);
  assert.equal(await repo.saveReadPreferenceSnapshot(alice, gen, ticket, { enabled: true, revision: '7' }, active), true);
  await makeObservation(ids[0], '7');
  running = worker(); running.wake();
  await until(() => row(ids[0])?.public_attempts === 1);
  assert.equal(row(ids[0]).public_state, 'pending');
  assert.ok(row(ids[0]).public_next_attempt_at > Date.now());
  running.stop();
  repo = f.restart();
  assert.equal(row(ids[0]).public_attempts, 1, 'retry survives a real SQLite reopen');
  f.database.prepare('update chat_qualified_read_observations set public_next_attempt_at = 0 where message_id = ?').run(ids[0]);
  mode = 'success';
  running = worker(); running.wake();
  await until(() => row(ids[0])?.public_state === 'submitted');
  assert.equal(calls.length, 2);
  assert.equal(f.database.prepare('select status from chat_messages where id = ?').get(ids[0]).status, 'delivered',
    'submission alone must not create read evidence');
  running.stop();

  await makeObservation(ids[1], '7');
  const change = await repo.beginLocalReadPreferenceChange(alice, gen, active);
  running = worker(); running.wake();
  await sleep(350);
  assert.equal(calls.length, 2, 'a pending opt-out prevents transport');
  running.stop();
  assert.equal(await repo.finishLocalReadPreferenceChange(alice, gen, change, active), true);
  const disabledTicket = await repo.beginReadPreferenceSnapshotFetch(alice, gen, active);
  assert.equal(await repo.saveReadPreferenceSnapshot(alice, gen, disabledTicket, { enabled: false, revision: '8' }, active), true);
  await repo.reconsiderBlockedPublicReadObservations(alice, gen, active);
  assert.equal(row(ids[1]).public_state, 'withheld');

  const enabledTicket = await repo.beginReadPreferenceSnapshotFetch(alice, gen, active);
  assert.equal(await repo.saveReadPreferenceSnapshot(alice, gen, enabledTicket, { enabled: true, revision: '9' }, active), true);
  await makeObservation(ids[2], '9');
  mode = 'hold'; running = worker(); running.wake();
  await until(() => typeof releaseTransport === 'function');
  sessionOwner = bob;
  releaseTransport();
  await sleep(100);
  running.stop();
  assert.equal(row(ids[2]).public_state, 'pending', 'retired session cannot settle');
  assert.equal(f.database.prepare('select status from chat_messages where id = ?').get(ids[2]).status, 'delivered');
  sessionOwner = alice;
  f.database.prepare("update chat_mutation_generation set phase = 'GENERATION_MISMATCH', observed_generation_id = ? where owner_user_id = ?")
    .run('cccccccc-cccc-4ccc-8ccc-cccccccccccc', alice);
  running = worker(); running.wake();
  await sleep(350);
  assert.equal(calls.length, 3, 'generation mismatch cannot submit again');
  assert.equal(row(ids[2]).public_state, 'pending');
  running.stop();
});
