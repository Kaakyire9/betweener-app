const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const gate = require('../supabase/functions/_shared/chat-recovery-route-gate.ts');
const maintenance = require('../supabase/functions/_shared/chat-maintenance-route-gate.ts');
const maintenanceStorage = {
  createChatMaintenanceStorage(_projectUrl, authority, assertScope) {
    const scoped = (operation) => async (...args) => { await assertScope(); return operation(...args); };
    return { from(bucket) {
      const objects = authority.storage.from(bucket);
      return {
        createSignedUrl: scoped((...args) => objects.createSignedUrl(...args)),
        download: scoped((...args) => objects.download(...args)),
        upload: scoped((...args) => objects.upload(...args)),
        remove: scoped((...args) => objects.remove(...args)),
      };
    } };
  },
};

const token = 'add20000-0000-4000-8000-000000000001';
const healthy = { state: 'normal', generationId: token, targetId: 'add20000-0000-4000-8000-000000000002' };
const filename = 'supabase/functions/chat-attachment-retention/index.ts';
const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture({ claims = [{ queue_id: 1, claim_token: token, bucket_id: 'chat-media', storage_path: 'private/photo' }],
  claimError = null, removeError = null, complete = true, completionError = null,
  failure = 'failed', failureError = null, current = true, currentError = null } = {}) {
  const operations = [];
  const record = (kind, ...args) => operations.push([kind, ...args]);
  const service = {
    async rpc(name, args) {
      if (name === 'rpc_service_chat_dr2_route_state') return { data: healthy };
      record('rpc', name, structuredClone(args));
      switch (name) {
        case 'rpc_abandon_stale_chat_attachment_finalizations':
        case 'rpc_schedule_orphaned_chat_attachments':
        case 'rpc_service_purge_expired_chat_image_moderation_receipts': return { data: 0 };
        case 'rpc_service_list_stale_view_once_moderation_objects': return { data: [] };
        case 'rpc_claim_chat_attachment_cleanup_fenced': return { data: claims, error: claimError };
        case 'rpc_chat_attachment_cleanup_claim_is_current_fenced': return { data: current, error: currentError };
        case 'rpc_complete_chat_attachment_cleanup_fenced': return { data: complete, error: completionError };
        case 'rpc_fail_chat_attachment_cleanup_fenced': return { data: failure, error: failureError };
        default: assert.fail(`Unexpected RPC: ${name}`);
      }
    },
    from(table) {
      assert.equal(table, 'chat_attachment_retention_runs', 'queue and attachment updates must use the fenced RPC');
      let change;
      const query = {
        insert() { return query; }, select() { return query; },
        async single() { return { data: { id: 'synthetic-run' } }; },
        update(value) { change = value; return query; },
        eq() { return query; },
        then(resolve) { record('run-update', structuredClone(change)); return Promise.resolve({}).then(resolve); },
      };
      return query;
    },
    storage: { from(bucket) { return { async remove(paths) {
      record('remove', bucket, ...paths);
      return { error: removeError };
    } }; } },
  };
  let handler;
  const imports = new Map([
    ['https://deno.land/std@0.168.0/http/server.ts', { serve: (value) => { handler = value; } }],
    ['https://esm.sh/@supabase/supabase-js@2.110.7', { createClient: () => service }],
    ['../_shared/supabase-admin-key.ts', { getSupabaseAdminKey: () => 'synthetic-admin' }],
    ['../_shared/chat-recovery-route-gate.ts', gate],
    ['../_shared/chat-maintenance-route-gate.ts', maintenance],
    ['../_shared/chat-maintenance-storage.ts', maintenanceStorage],
  ]);
  runInNewContext(source, {
    exports: {}, Response, Headers, TextEncoder, crypto: globalThis.crypto,
    Deno: { env: { get: (key) => ({ SUPABASE_URL: 'https://never-used.invalid', CHAT_ATTACHMENT_RETENTION_SECRET: 'synthetic-secret' })[key] } },
    require(name) { assert.ok(imports.has(name), name); return imports.get(name); },
    fetch: () => assert.fail('Unexpected network access'),
  }, { filename });
  return { operations, run: () => handler(new Request('https://never-used.invalid', {
    method: 'POST', headers: { 'x-cron-secret': 'synthetic-secret' },
  })) };
}

test('successful removal is settled only through the token-fenced completion', async () => {
  const f = fixture();
  const response = await f.run();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).deleted, 1);
  const completion = f.operations.find((entry) => entry[1] === 'rpc_complete_chat_attachment_cleanup_fenced');
  assert.deepEqual(completion[2], { p_queue_id: 1, p_claim_token: token });
  const validation = f.operations.find((entry) => entry[1] === 'rpc_chat_attachment_cleanup_claim_is_current_fenced');
  assert.deepEqual(validation[2], { p_queue_id: 1, p_claim_token: token });
});

test('an already stale claim is skipped before touching Storage', async () => {
  const f = fixture({ current: false });
  const response = await f.run();
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.deleted, 0);
  assert.equal(body.failed, 1);
  assert.equal(body.unsettledClaims, 1);
  assert.ok(!f.operations.some(([kind]) => kind === 'remove'));
});

test('an unavailable or malformed claim validation fails before touching Storage', async () => {
  for (const options of [{ current: null }, { currentError: { message: 'function missing' } }]) {
    const f = fixture(options);
    assert.equal((await f.run()).status, 500);
    assert.ok(!f.operations.some(([kind]) => kind === 'remove'));
  }
});

test('a deletion with unsettled completion does not count as finalized', async () => {
  const f = fixture({ complete: false });
  const response = await f.run();
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.deleted, 0);
  assert.equal(body.failed, 1);
  assert.equal(body.unsettledClaims, 1);
});

test('failed removals report the claim token and recognize dead letters or stale claims', async () => {
  for (const status of ['failed', 'dead_letter', 'stale']) {
    const f = fixture({ removeError: { message: 'storage_unavailable' }, failure: status });
    const response = await f.run();
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.failed, 1);
    assert.equal(body.deadLetter, status === 'dead_letter' ? 1 : 0);
    assert.equal(body.unsettledClaims, status === 'stale' ? 1 : 0);
    const update = f.operations.find((entry) => entry[1] === 'rpc_fail_chat_attachment_cleanup_fenced');
    assert.deepEqual(update[2], { p_queue_id: 1, p_claim_token: token, p_error: 'storage_unavailable' });
    assert.ok(!f.operations.some((entry) => entry[1] === 'rpc_complete_chat_attachment_cleanup_fenced'));
  }
});

test('missing fenced RPC or malformed claims never trigger a storage deletion', async () => {
  for (const options of [
    { claimError: { message: 'function missing' } },
    { claims: null },
    { claims: [{ queue_id: 1, bucket_id: 'chat-media', storage_path: 'private/photo' }] },
    { claims: [{ queue_id: Number.MAX_SAFE_INTEGER + 1, claim_token: token, bucket_id: 'chat-media', storage_path: 'private/photo' }] },
    { claims: [{ queue_id: 1, claim_token: token, bucket_id: 'chat-media', storage_path: 'private/photo' }, { queue_id: 2 }] },
  ]) {
    const f = fixture(options);
    assert.equal((await f.run()).status, 500);
    assert.ok(!f.operations.some(([kind]) => kind === 'remove'));
  }
});

test('settlement errors and unexpected settlement results fail the worker', async () => {
  for (const options of [
    { completionError: { message: 'database unavailable' } },
    { complete: null },
    { removeError: { message: 'storage unavailable' }, failureError: { message: 'database unavailable' } },
    { removeError: { message: 'storage unavailable' }, failure: null },
  ]) {
    const f = fixture(options);
    assert.equal((await f.run()).status, 500);
    assert.equal(f.operations.at(-1)[1].status, 'failed');
  }
});
