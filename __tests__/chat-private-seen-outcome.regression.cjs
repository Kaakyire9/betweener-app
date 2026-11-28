const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const path = 'lib/chat/sync/chat-owner-mutation-sync.ts';
const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
function find(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'recordPrivateChatSeen') return node.initializer.getText(source);
  return ts.forEachChild(node, find);
}
const snippet = ts.transpileModule(`(${find(source)});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const mark = runInNewContext(snippet, { isMissingRpc: (error) => error?.code === 'PGRST202' });

function dispatch(write, readback) {
  const calls = [];
  let active = true;
  return { calls, retire: () => { active = false; }, value: {
    isCurrent: () => active,
    client: { rpc: async (name) => { calls.push(name); return name === 'rpc_chat_record_private_seen' ||
      name === 'rpc_chat_recovered_record_private_seen' ? write() : readback(); } },
  } };
}

test('new private seen record confirms local read without a readback', async () => {
  const item = dispatch(() => ({ data: 1, error: null }), () => { throw Error('unexpected'); });
  assert.equal(await mark(item.value, 'peer', 'message'), true);
  assert.equal(item.calls.length, 1);
});

test('recovered zero stays unconfirmed without an ordinary-session readback', async () => {
  const item = dispatch(() => ({ data: 0, error: null }), () => { throw Error('must not use ordinary readback'); });
  item.value.recovered = { generationId: 'generation', targetId: 'target', permit: 'permit' };
  assert.equal(await mark(item.value, 'peer', 'message'), false);
  assert.deepEqual(item.calls, ['rpc_chat_recovered_record_private_seen']);
});

test('transient private readback error remains retryable', async () => {
  const item = dispatch(() => ({ data: 0, error: null }), () => ({ data: null, error: { code: '503' } }));
  await assert.rejects(mark(item.value, 'peer', 'message'), (error) => error.code === '503');
});

test('zero private-seen result requires exact owner-scoped readback', async () => {
  for (const [rows, expected] of [
    [[], false],
    [[{ message_id: 'another', seen_at: '2026-01-01' }], false],
    [[{ message_id: 'message', seen_at: '2026-01-01' }], true],
  ]) {
    const item = dispatch(() => ({ data: 0, error: null }), () => ({ data: rows, error: null }));
    assert.equal(await mark(item.value, 'peer', 'message'), expected);
  }
});

test('missing private seen RPC and retired session never confirm local read', async () => {
  const missing = dispatch(() => ({ data: null, error: { code: 'PGRST202' } }), () => ({ data: [], error: null }));
  assert.equal(await mark(missing.value, 'peer', 'message'), false);
  const retired = dispatch(() => { retired.retire(); return { data: 1, error: null }; }, () => ({ data: [], error: null }));
  assert.equal(await mark(retired.value, 'peer', 'message'), false);
});
