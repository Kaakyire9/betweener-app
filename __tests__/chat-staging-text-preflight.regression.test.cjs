const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = ts.transpileModule(readFileSync('lib/chat/chat-maintenance.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const staging = 'https://xsgzxadwuxuziubglvps.supabase.co';
const text = { kind: 'chat_text_send', messageType: 'text' };

function fixture({ dev = true, url = staging, optIn = 'true' } = {}) {
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module, exports: module.exports, __DEV__: dev, AbortController, setTimeout, clearTimeout,
    process: { env: { EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP: optIn } },
  });
  return module.exports;
}

test('only opted-in staging development plain text is eligible', () => {
  assert.equal(fixture().skipStagingTextMaintenancePreflight(text), true);
  assert.equal(fixture().skipStagingTextMaintenancePreflight({ kind: 'chat_text_send' }), true);
  for (const options of [{ dev: false }, { url: 'https://example.supabase.co' }, { optIn: 'false' }]) {
    assert.equal(fixture(options).skipStagingTextMaintenancePreflight(text), false);
  }
  for (const payload of [null, { kind: 'chat_media_send' }, { kind: 'chat_text_send', messageType: 'provider_expression' }]) {
    assert.equal(fixture().skipStagingTextMaintenancePreflight(payload), false);
  }
});

test('only a missing maintenance RPC is bypassed; holds and other failures remain held', async () => {
  const api = fixture();
  const dispatch = (result) => ({ client: { rpc: () => ({ abortSignal: async () => result }) } });
  const opts = { allowMissingForText: api.skipStagingTextMaintenancePreflight(text) };
  assert.equal(await api.isStagingChatWriteHeld(dispatch({ error: { code: 'PGRST202' } }), opts), false);
  assert.equal(await api.isStagingChatWriteHeld(dispatch({ error: { code: 'PGRST202' } })), true);
  assert.equal(await api.isStagingChatWriteHeld(dispatch({ error: { code: 'OTHER' } }), opts), true);
  assert.equal(await api.isStagingChatWriteHeld(dispatch({ data: { held: true, revision: '1' } }), opts), true);
  assert.equal(await api.isStagingChatWriteHeld(dispatch({ data: { held: false, revision: '1' } }), opts), false);
  assert.equal(await api.isStagingChatWriteHeld(dispatch({ data: null }), opts), true);
});
