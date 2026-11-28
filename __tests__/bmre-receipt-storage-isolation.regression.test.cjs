/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compileFunction } = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const ts = require('typescript');
const { SCHEMA_FILE, makeDiagnosticStorageIsolation } = require('../scripts/lib/bmre-receipt-storage-isolation.cjs');

const source = fs.readFileSync(path.join(__dirname,
  '../.tmp/bmre-receipt-observation-1795697937642/source', SCHEMA_FILE), 'utf8').replace(/\r\n/g, '\n');
const transformed = makeDiagnosticStorageIsolation(source);
const code = ts.transpileModule(transformed, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const baseEnv = {
  EXPO_PUBLIC_SUPABASE_URL: 'https://xsgzxadwuxuziubglvps.supabase.co',
  EXPO_PUBLIC_STAGING_RECEIPT_DIAGNOSTIC: 'true',
  EXPO_PUBLIC_STAGING_RECEIPT_ONE_TEXT_ONLY: 'true',
  EXPO_PUBLIC_BMRE_RECEIPT_RUN_ID: '0123456789abcdef0123456789abcdef',
};
function schema(env = baseEnv, dev = true) {
  const module = { exports: {} };
  compileFunction(code, ['require', 'module', 'exports', 'process', '__DEV__'])(
    () => ({ CHAT_OUTBOX_RECOVERY_SCHEMA_SQL: '' }), module, module.exports, { env }, dev);
  return module.exports;
}

test('source transform rejects absent and duplicated schema anchors', () => {
  assert.throws(() => makeDiagnosticStorageIsolation(''), /anchor/);
  assert.throws(() => makeDiagnosticStorageIsolation(source + '\n' + source), /anchor/);
});

test('configuration fails before opening any database outside exact staging development experiment', () => {
  for (const env of [
    {}, { ...baseEnv, EXPO_PUBLIC_SUPABASE_URL: 'https://jbyblhithbqwojhwlenv.supabase.co' },
    { ...baseEnv, EXPO_PUBLIC_SUPABASE_URL: 'https://xsgzxadwuxuziubglvps.supabase.co.attacker.invalid' },
    { ...baseEnv, EXPO_PUBLIC_STAGING_RECEIPT_DIAGNOSTIC: 'false' },
    { ...baseEnv, EXPO_PUBLIC_STAGING_RECEIPT_ONE_TEXT_ONLY: 'false' },
    { ...baseEnv, EXPO_PUBLIC_BMRE_RECEIPT_RUN_ID: '../betweener_chat.db' },
    { ...baseEnv, EXPO_PUBLIC_BMRE_RECEIPT_RUN_ID: 'f'.repeat(31) },
    { ...baseEnv, EXPO_PUBLIC_BMRE_RECEIPT_RUN_ID: 'F'.repeat(32) },
  ]) assert.throws(() => schema(env), /configuration invalid/);
  assert.throws(() => schema(baseEnv, false), /configuration invalid/);
});

test('actual diagnostic schema opens a unique per-run path and survives reopen without touching old outbox', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bmre-isolated-db-'));
  t.after(() => fs.rmSync(directory, { recursive: true }));
  const oldPath = path.join(directory, 'betweener_chat.db');
  const old = new DatabaseSync(oldPath);
  old.exec(schema().CHAT_SCHEMA_SQL);
  old.prepare(`insert into chat_pending_outbox (id, local_message_id, owner_user_id, thread_id,
    payload_json, status, attempt_count, max_attempts, created_at, updated_at)
    values ('old', 'old', 'owner-a', 'peer', '{}', 'queued', 0, 5, 'time', 'time')`).run();
  const before = old.prepare('select * from chat_pending_outbox').all();

  const first = schema();
  const freshPath = path.join(directory, first.CHAT_DB_NAME);
  assert.notEqual(freshPath, oldPath);
  const db = new DatabaseSync(freshPath);
  db.exec(first.CHAT_SCHEMA_SQL);
  const insert = db.prepare(`insert into chat_pending_outbox (id, local_message_id, owner_user_id, thread_id,
    payload_json, status, attempt_count, max_attempts, created_at, updated_at)
    values (?, ?, ?, 'peer', '{}', 'queued', 0, 5, 'time', 'time')`);
  insert.run('fresh-a', 'fresh-a', 'owner-a');
  insert.run('fresh-b', 'fresh-b', 'owner-b');
  db.close();
  const reopened = new DatabaseSync(freshPath);
  const rows = reopened.prepare('select id from chat_pending_outbox where owner_user_id = ?').all('owner-a');
  assert.deepEqual(rows.map((row) => row.id), ['fresh-a']);
  assert.deepEqual(old.prepare('select * from chat_pending_outbox').all(), before);
  reopened.close(); old.close();

  const another = schema({ ...baseEnv, EXPO_PUBLIC_BMRE_RECEIPT_RUN_ID: 'a'.repeat(32) });
  assert.notEqual(another.CHAT_DB_NAME, first.CHAT_DB_NAME);
  assert.equal(fs.existsSync(path.join(directory, another.CHAT_DB_NAME)), false);
});

test('separate storage cannot stop an older worker using its own database', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bmre-old-worker-'));
  t.after(() => fs.rmSync(directory, { recursive: true }));
  const old = new DatabaseSync(path.join(directory, 'betweener_chat.db'));
  old.exec(schema().CHAT_SCHEMA_SQL);
  old.prepare(`insert into chat_pending_outbox (id, local_message_id, owner_user_id, thread_id,
    payload_json, status, attempt_count, max_attempts, created_at, updated_at)
    values ('old', 'old', 'owner', 'peer', '{}', 'queued', 0, 5, 'time', 'time')`).run();
  const isolated = new DatabaseSync(path.join(directory, schema().CHAT_DB_NAME));
  isolated.exec(schema().CHAT_SCHEMA_SQL);
  old.prepare("update chat_pending_outbox set status = 'sending' where id = 'old'").run();
  assert.equal(old.prepare("select status from chat_pending_outbox where id = 'old'").get().status, 'sending');
  assert.equal(isolated.prepare('select count(*) as n from chat_pending_outbox').get().n, 0);
  isolated.close(); old.close();
});
