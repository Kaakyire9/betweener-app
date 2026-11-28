/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { execFileSync } = require('node:child_process');
const { compileFunction } = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { FILES, makeDispatchOverlay } = require('../scripts/lib/bmre-receipt-dispatch-overlay.cjs');

const source = path.resolve(__dirname, '../.tmp/bmre-receipt-observation-1795697937642/source');
const originals = Object.fromEntries(Object.values(FILES).map((name) =>
  [name, fs.readFileSync(path.join(source, name), 'utf8').replace(/\r\n/g, '\n')]));
const overlay = makeDispatchOverlay(originals);
const at = '2026-01-01T00:00:00.000Z';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bmre-claim-'));
  const file = path.join(directory, 'chat.sqlite');
  const connection = new DatabaseSync(file);
  const other = new DatabaseSync(file);
  t.after(() => { other.close(); connection.close(); fs.rmSync(directory, { recursive: true }); });
  const db = {
    runSync: (sql, ...args) => connection.prepare(sql).run(...args),
    getFirstSync: (sql, ...args) => connection.prepare(sql).get(...args) ?? null,
    getAllSync: (sql, ...args) => connection.prepare(sql).all(...args),
    async runAsync(sql, ...args) { return this.runSync(sql, ...args); },
    async getFirstAsync(sql, ...args) { return this.getFirstSync(sql, ...args); },
    async getAllAsync(sql, ...args) { return this.getAllSync(sql, ...args); },
    withTransactionSync(task) {
      connection.exec('begin');
      try { task(); connection.exec('commit'); }
      catch (error) { connection.exec('rollback'); throw error; }
    },
    async withTransactionAsync(task) {
      connection.exec('begin');
      try { await task(); connection.exec('commit'); }
      catch (error) { connection.exec('rollback'); throw error; }
    },
  };
  let schedule = Promise.resolve();
  const mocks = {
    'react-native': { Platform: { OS: 'android' } },
    '@/lib/telemetry/sentry': { captureException() {}, captureMessage() {} },
    '@/lib/storage/sqlite': {
      getChatDb: async () => db,
      isChatDatabaseLockedError: () => false,
      runSerializedChatDbOperation(task) {
        const operation = schedule.then(task); schedule = operation.catch(() => {}); return operation;
      },
      async withSerializedChatDbTransaction(task) {
        const operation = schedule.then(async () => {
          connection.exec('begin');
          try { const value = await task(db); connection.exec('commit'); return value; }
          catch (error) { connection.exec('rollback'); throw error; }
        });
        schedule = operation.catch(() => {}); return operation;
      },
    },
  };
  const modules = new Map();
  function load(name, from = source) {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    const fileName = name.startsWith('@/') ? path.join(source, `${name.slice(2)}.ts`)
      : path.resolve(from, name.endsWith('.ts') ? name : `${name}.ts`);
    if (modules.has(fileName)) return modules.get(fileName).exports;
    const relative = path.relative(source, fileName).replace(/\\/g, '/');
    const contents = overlay[relative] ?? fs.readFileSync(fileName, 'utf8');
    const compiled = ts.transpileModule(contents, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const module = { exports: {} }; modules.set(fileName, module);
    compileFunction(compiled, ['require', 'module', 'exports', '__DEV__'], { filename: fileName })(
      (dependency) => load(dependency, path.dirname(fileName)), module, module.exports, true);
    return module.exports;
  }
  connection.exec(load('@/lib/chat/local/chat-schema').CHAT_SCHEMA_SQL);
  return { connection, other, repo: load('@/lib/chat/local/chat-repository').ChatRepository };
}

function seed(db, id, status = 'queued') {
  const payload = JSON.stringify({ kind: 'chat_text_send', senderId: 'owner', receiverId: 'peer',
    clientMessageId: id, guardedDeliveryState: 'never_claimed', messageType: 'text', text: 'fixture' });
  db.prepare(`insert into chat_messages (id, local_id, owner_user_id, thread_id, sender_user_id,
    receiver_user_id, message_type, status, direction, created_at, local_updated_at)
    values (?, ?, 'owner', 'peer', 'owner', 'peer', 'text', 'pending', 'outgoing', ?, ?)`).run(id, id, at, at);
  db.prepare(`insert into chat_pending_outbox (id, local_message_id, owner_user_id, thread_id,
    payload_json, status, attempt_count, max_attempts, created_at, updated_at)
    values (?, ?, 'owner', 'peer', ?, ?, 0, 5, ?, ?)`).run(id, id, payload, status, at, at);
}

test('a second SQLite connection inserting older unresolved work before claim blocks the atomic update', async (t) => {
  const f = fixture(t); seed(f.connection, 'fresh');
  const row = await f.repo.getOutboxItem('owner', 'fresh');
  seed(f.other, 'older');
  assert.equal(await f.repo.markOutboxItemAttempting(row, () => {}, true), false);
  assert.equal(f.connection.prepare("select status from chat_pending_outbox where id = 'fresh'").get().status, 'queued');
});

test('a committed identity cannot be reused as a fresh diagnostic enqueue', async (t) => {
  const f = fixture(t); seed(f.connection, 'fresh');
  const message = f.connection.prepare("select * from chat_messages where id = 'fresh'").get();
  const item = f.connection.prepare("select * from chat_pending_outbox where id = 'fresh'").get();
  await assert.rejects(f.repo.enqueueMessageWithOutbox('owner', 'peer', message, item, { requireNew: true }),
    /diagnostic_identity_already_exists/);
  assert.equal(f.connection.prepare('select count(*) as n from chat_pending_outbox').get().n, 1);
});

test('fresh enqueue reserves the single attempt transactionally across SQLite connections and restarts', async (t) => {
  const f = fixture(t); seed(f.connection, 'fresh'); seed(f.connection, 'second');
  const messageFor = (id) => f.connection.prepare('select * from chat_messages where id = ?').get(id);
  const itemFor = (id) => f.connection.prepare('select * from chat_pending_outbox where id = ?').get(id);
  const first = { message: messageFor('fresh'), item: itemFor('fresh') };
  const second = { message: messageFor('second'), item: itemFor('second') };
  f.connection.exec('delete from chat_pending_outbox; delete from chat_messages');
  await f.repo.enqueueMessageWithOutbox('owner', 'peer', first.message, first.item, { requireNew: true });
  assert.deepEqual({ ...f.other.prepare('select * from bmre_diagnostic_attempt').get() },
    { singleton: 1, owner_user_id: 'owner', local_message_id: 'fresh' });
  await assert.rejects(f.repo.enqueueMessageWithOutbox('owner', 'peer', second.message, second.item,
    { requireNew: true }), /UNIQUE constraint failed/);
  assert.deepEqual(f.other.prepare('select id from chat_pending_outbox').all().map((row) => row.id), ['fresh']);
});

test('failed enqueue rolls back the reservation and message along with the outbox insert', async (t) => {
  const f = fixture(t); seed(f.connection, 'fresh');
  const message = f.connection.prepare("select * from chat_messages where id = 'fresh'").get();
  const item = f.connection.prepare("select * from chat_pending_outbox where id = 'fresh'").get();
  f.connection.exec(`delete from chat_pending_outbox; delete from chat_messages;
    create trigger reject_diagnostic before insert on chat_pending_outbox
    begin select raise(abort, 'injected_enqueue_failure'); end;`);
  await assert.rejects(f.repo.enqueueMessageWithOutbox('owner', 'peer', message, item, { requireNew: true }),
    /injected_enqueue_failure/);
  assert.equal(f.other.prepare('select count(*) as n from chat_messages').get().n, 0);
  assert.equal(f.other.prepare("select count(*) as n from sqlite_master where type='table' and name='bmre_diagnostic_attempt'").get().n, 0);
  f.connection.exec('drop trigger reject_diagnostic');
  await f.repo.enqueueMessageWithOutbox('owner', 'peer', message, item, { requireNew: true });
  assert.equal(f.other.prepare('select count(*) as n from bmre_diagnostic_attempt').get().n, 1);
});

test('atomic claim does not lock out another SQLite writer after commit', async (t) => {
  const f = fixture(t); seed(f.connection, 'fresh');
  const row = await f.repo.getOutboxItem('owner', 'fresh');
  assert.equal(await f.repo.markOutboxItemAttempting(row, () => {}, true), true);
  seed(f.other, 'late');
  assert.equal(f.connection.prepare("select status from chat_pending_outbox where id = 'fresh'").get().status, 'sending');
  assert.equal(f.connection.prepare("select status from chat_pending_outbox where id = 'late'").get().status, 'queued');
});

test('a durable SQLite trigger blocks recorded old claim SQL across connections but cannot retract an earlier claim', async (t) => {
  const f = fixture(t); seed(f.connection, 'fresh'); seed(f.connection, 'old');
  const oldSource = execFileSync('git', ['show',
    'ac672bd796c5e42f174e5be5a736af5eee85c66f:lib/chat/local/chat-repository.ts'],
  { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const section = oldSource.slice(oldSource.indexOf('  async markOutboxItemAttempting('));
  const match = section.match(/const updateOutboxQuery = `([\s\S]*?)`;/);
  assert.ok(match, 'the recorded older source must still contain its expected claim SQL');
  const oldClaim = match[1];
  const statusSection = oldSource.slice(oldSource.indexOf('  async markOutboxItemStatus('));
  const oldStatus = statusSection.match(/const updateOutboxQuery = `([\s\S]*?)`;/)?.[1];
  assert.ok(oldStatus, 'the older retry status update must be available');

  // An attempt claimed before the experimental fence may already be on the network.
  assert.equal(f.other.prepare(oldClaim).run(at, 'owner', 'old').changes, 1);
  f.connection.exec(`create table diagnostic_fence(owner text primary key, allowed_id text not null);
    insert into diagnostic_fence values ('owner', 'fresh');
    create trigger diagnostic_claim_guard before update on chat_pending_outbox
    when new.status = 'sending' and exists (select 1 from diagnostic_fence f
      where f.owner = new.owner_user_id and f.allowed_id <> new.local_message_id)
    begin select raise(abort, 'diagnostic_queue_fenced'); end;`);
  assert.throws(() => f.other.prepare(oldClaim).run(at, 'owner', 'old'), /diagnostic_queue_fenced/);
  assert.equal(f.other.prepare(oldClaim).run(at, 'owner', 'fresh').changes, 1);
  assert.equal(f.connection.prepare("select status from chat_pending_outbox where id = 'old'").get().status, 'sending',
    'a database trigger cannot retract a claim already made');
  // The recorded old flush catches a blocked claim and can schedule a failed status.
  f.other.prepare(oldStatus).run('failed', null, 'flush_failed', 'fixture', at, 'owner', 'old');
  assert.equal(f.connection.prepare("select status from chat_pending_outbox where id = 'old'").get().status, 'failed',
    'a claim-only trigger does not preserve the old retry state');
  f.connection.exec('drop trigger diagnostic_claim_guard; drop table diagnostic_fence');
  assert.equal(f.other.prepare(oldClaim).run(at, 'owner', 'old').changes, 1,
    'a reviewed manual release restores the recorded claim operation');
});
