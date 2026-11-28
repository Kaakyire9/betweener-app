// Exercises the recorded 1.1.1 reference source, not an attested store binary.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const ts = require('typescript');
const { DatabaseSync } = require('node:sqlite');

const references = [
  ['previously recorded reference', 'ac672bd796c5e42f174e5be5a736af5eee85c66f'],
  ['EAS iOS 1.1.1 build 46 commit metadata', 'c1d9c79d68eb25db2870bbc52e8b76d13619d577'],
  ['EAS Android 1.1.1 build 12 commit metadata', 'b2955749a444628752198417051b6bd2cfae6d73'],
];
const readReference = (reference, path) => execFileSync('git', ['show', `${reference}:${path}`], { encoding: 'utf8' });

function extractDeclarations(source, names) {
  const ast = ts.createSourceFile('legacy.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found = new Map();
  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && names.includes(node.name.text)) {
      found.set(node.name.text, node.initializer.getText(ast));
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  for (const name of names) assert.ok(found.has(name), `missing reference declaration: ${name}`);
  return names.map((name) => `const ${name} = ${found.get(name)};`).join('\n');
}

for (const [label, reference] of references) test(`${label} treats a preparing reservation as an invalid text send`, async () => {
  const querySource = readReference(reference, 'lib/chat/local/chat-outbox-query.ts');
  const queryMatch = querySource.match(/CHAT_PENDING_OUTBOX_DUE_QUERY\s*=\s*`([\s\S]*?)`/);
  assert.ok(queryMatch, 'legacy query must be read from the reference source');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`create table chat_pending_outbox (
      id text, owner_user_id text, local_message_id text, thread_id text,
      status text, next_retry_at text, updated_at text, created_at text,
      error_code text, payload_json text
    )`);
    db.prepare('insert into chat_pending_outbox values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'media-id', 'owner', 'media-id', 'peer', 'queued', null,
      '2026-01-01', '2026-01-01', 'MEDIA_PREPARING', JSON.stringify({
        kind: 'chat_media_preparing', senderId: 'owner', receiverId: 'peer', clientMessageId: 'media-id',
      }),
    );
    const rows = db.prepare(queryMatch[1]).all('owner', '2026-01-02', 'owner', '2026-01-02', '2026-01-02', 25);
    assert.equal(rows.length, 1, 'legacy query does not exclude the preparation marker');

    const source = readReference(reference, 'lib/chat/outbox/chat-outbox-service.ts');
    const declarations = extractDeclarations(source, ['parseTextPayload', 'parseOutboxPayload', 'sendTextOutboxItem', 'sendOutboxItem']);
    const js = ts.transpileModule(`${declarations}\nmodule.exports = sendOutboxItem;`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const updates = [];
    const sandbox = { module: { exports: {} }, ChatRepository: {
      markOutboxItemStatus: async (...args) => updates.push(args),
    } };
    vm.runInNewContext(js, sandbox, { timeout: 1000 });
    const result = await sandbox.module.exports(rows[0]);
    assert.equal(result.sent, false);
    assert.equal(updates.length, 1);
    assert.deepEqual(Array.from(updates[0].slice(0, 3)), ['owner', 'media-id', 'failed']);
    assert.equal(updates[0][3].code, 'invalid_payload');
  } finally {
    db.close();
  }
});

for (const [label, reference] of references) test(`${label} skips a distinct preparing status but can overtake it after rollback`, () => {
  const querySource = readReference(reference, 'lib/chat/local/chat-outbox-query.ts');
  const queryMatch = querySource.match(/CHAT_PENDING_OUTBOX_DUE_QUERY\s*=\s*`([\s\S]*?)`/);
  assert.ok(queryMatch);
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`create table chat_pending_outbox (
      id text, owner_user_id text, local_message_id text, thread_id text,
      status text, next_retry_at text, updated_at text, created_at text,
      error_code text, payload_json text
    )`);
    const insert = db.prepare('insert into chat_pending_outbox values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    insert.run('media-id', 'owner', 'media-id', 'peer', 'preparing', null,
      '2026-01-01', '2026-01-01', 'MEDIA_PREPARING', '{"kind":"chat_media_preparing"}');
    insert.run('later-text', 'owner', 'later-text', 'peer', 'queued', null,
      '2026-01-02', '2026-01-02', null, '{"kind":"chat_text_send"}');
    const rows = db.prepare(queryMatch[1]).all('owner', '2026-01-03', 'owner', '2026-01-03', '2026-01-03', 25);
    assert.deepEqual(rows.map((row) => row.id), ['later-text'],
      'the earlier reservation survives but is invisible to the old scheduler');

  } finally {
    db.close();
  }
});

for (const [label, reference] of references.slice(0, 2)) test(`${label} has a generic payload writer that can mutate a preparing status`, () => {
  const repository = readReference(reference, 'lib/chat/local/chat-repository.ts');
  const sql = repository.match(/`(update chat_pending_outbox set payload_json = \?, updated_at = \?\s+where owner_user_id = \? and local_message_id = \?\s+and status not in \('sent', 'cancelled'\))`/);
  assert.ok(sql, 'expected actual SQL from this recorded client');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`create table chat_pending_outbox (owner_user_id text, local_message_id text,
      payload_json text, updated_at text, status text)`);
    db.prepare('insert into chat_pending_outbox values (?, ?, ?, ?, ?)')
      .run('owner', 'media-id', '{"kind":"chat_media_preparing"}', '2026-01-01', 'preparing');
    assert.equal(db.prepare(sql[1]).run('{"kind":"changed"}', '2026-01-03', 'owner', 'media-id').changes, 1);
    assert.equal(db.prepare('select payload_json from chat_pending_outbox').get().payload_json, '{"kind":"changed"}');
  } finally { db.close(); }
});

for (const [label, reference] of references) test(`${label} text sender can be held by a SQLite attempt trigger, but an identity-colliding upsert removes the hold`, async () => {
  const repository = readReference(reference, 'lib/chat/local/chat-repository.ts');
  const attempt = repository.match(/const updateOutboxQuery = `([^`]*?set status = 'sending',[^`]*?where owner_user_id = \?\s+and local_message_id = \?)\s*`/);
  assert.ok(attempt, 'the attempt update must come from the recorded repository');
  const upsert = repository.match(/const outboxQuery = `([^`]*?insert into chat_pending_outbox[^`]*?on conflict\(id\) do update set[^`]*?updated_at = excluded.updated_at)\s*`/);
  assert.ok(upsert, 'the upsert must come from the recorded repository');
  const sender = readReference(reference, 'lib/chat/outbox/chat-outbox-service.ts');
  const declarations = extractDeclarations(sender, ['parseTextPayload', 'sendTextOutboxItem']);
  const js = ts.transpileModule(`${declarations}\nmodule.exports = sendTextOutboxItem;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`create table chat_pending_outbox (
      id text primary key, owner_user_id text, local_message_id text, thread_id text,
      status text, attempt_count integer, next_retry_at text, error_code text,
      error_message text, updated_at text, enqueue_seq integer, payload_json text,
      max_attempts integer, created_at text
    );
    create trigger trial_block_attempt before update of status on chat_pending_outbox
    when new.status = 'sending' and exists (
      select 1 from chat_pending_outbox predecessor
      where predecessor.owner_user_id = old.owner_user_id and predecessor.thread_id = old.thread_id
        and predecessor.status = 'preparing' and predecessor.enqueue_seq < old.enqueue_seq
    ) begin select raise(abort, 'preparing_predecessor'); end;`);
    const payload = (peer) => JSON.stringify({ kind: 'chat_text_send', senderId: 'owner', receiverId: peer, text: 'example' });
    const insert = db.prepare(`insert into chat_pending_outbox
      (id, owner_user_id, local_message_id, thread_id, status, attempt_count, next_retry_at,
       error_code, error_message, updated_at, enqueue_seq, payload_json)
      values (?, ?, ?, ?, ?, 0, null, null, null, ?, ?, ?)`);
    insert.run('media-id', 'owner', 'media-id', 'peer', 'preparing', 'now', 1, '{}');
    insert.run('later', 'owner', 'later', 'peer', 'queued', 'now', 2, payload('peer'));
    insert.run('other', 'owner', 'other', 'other-peer', 'queued', 'now', 3, payload('other-peer'));
    let sends = 0;
    const sandbox = {
      module: { exports: {} }, REMOTE_MESSAGE_SELECT: '*',
      ChatRepository: {
        markOutboxItemAttempting: async (owner, id) => db.prepare(attempt[1]).run('now', owner, id),
        markOutboxItemStatus: async () => {},
        upsertMessages: async () => {},
      },
      supabase: { from: () => ({ insert: () => { sends += 1; return { select: () => ({ single: async () => ({ data: null, error: null }) }) }; } }) },
      fetchExistingClientMessage: async () => null,
    };
    vm.runInNewContext(js, sandbox, { timeout: 1000 });
    const send = sandbox.module.exports;
    const row = (id) => db.prepare('select * from chat_pending_outbox where id = ?').get(id);
    await assert.rejects(send(row('later')), /preparing_predecessor/);
    assert.equal(sends, 0, 'the trigger ran before the recorded sender reached the network');
    assert.equal((await send(row('other'))).sent, true);
    assert.equal(sends, 1, 'another thread remains runnable');

    // Exercise the recorded generic writer with a synthetic identity collision;
    // this does not establish that such a collision occurs in the running app.
    db.prepare(upsert[1]).run('media-id', 'media-id', 'peer', 'owner', '{}', 0, 5, null, 'failed', null, null, 'now', 'now');
    assert.equal((await send(row('later'))).sent, true);
    assert.equal(sends, 2, 'replacing the marker bypasses this experimental hold');
  } finally { db.close(); }
});
