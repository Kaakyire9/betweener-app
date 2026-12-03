const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const ts = require('typescript');

class ChatMaintenanceHeld extends Error {}

const storageSource = readFileSync('supabase/functions/_shared/chat-maintenance-storage.ts', 'utf8');
const compiled = ts.transpileModule(storageSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const moduleRecord = { exports: {} };
vm.runInNewContext(compiled, {
  module: moduleRecord,
  exports: moduleRecord.exports,
  require(specifier) {
    assert.equal(specifier, './chat-maintenance-route-gate.ts');
    return { ChatMaintenanceHeld };
  },
  crypto: webcrypto,
  TextEncoder,
  URL,
  Date,
  Uint8Array,
});
const { createChatMaintenanceStorage } = moduleRecord.exports;

const staging = 'https://xsgzxadwuxuziubglvps.supabase.co';

function fixture(storageResult = { data: { ok: true }, error: null }) {
  const calls = [];
  let storageCalls = 0;
  const authority = {
    async rpc(name, args) {
      calls.push({ name, args });
      return { data: true, error: null };
    },
    storage: { from(_bucket) {
      const invoke = () => typeof storageResult === 'function' ? storageResult() : storageResult;
      return {
        async createSignedUrl(_path, _expiresIn) {
          storageCalls += 1;
          return typeof storageResult === 'function' ? storageResult() : storageResult;
        },
        async download() { storageCalls += 1; return invoke(); },
        getPublicUrl(path) { return { data: { publicUrl: `https://example.test/${path}` }, error: null }; },
        async upload() { storageCalls += 1; return invoke(); },
        async remove() { storageCalls += 1; return invoke(); },
      };
    } },
  };
  const storage = createChatMaintenanceStorage(staging, authority, async () => '7', 'fixture-route');
  return { authority, calls, storage, get storageCalls() { return storageCalls; } };
}

test('successful Chat mutation is admitted and durably settled without recording paths', async () => {
  const state = fixture();
  const result = await state.storage.from('chat-media').upload('owner/private.jpg', new Uint8Array([1]));
  assert.equal(result.error, null);
  assert.equal(state.storageCalls, 1);
  assert.deepEqual(state.calls.map((call) => call.name), [
    'rpc_service_chat_storage_begin', 'rpc_service_chat_storage_finish',
  ]);
  assert.equal(state.calls[0].args.p_expected_revision, '7');
  assert.equal(state.calls[0].args.p_route, 'fixture-route');
  assert.equal(state.calls[0].args.p_operation_kind, 'upload');
  assert.match(state.calls[0].args.p_target_sha256, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(state.calls).includes('owner/private.jpg'), false);
  assert.equal(state.calls[1].args.p_outcome, 'succeeded');
});

test('ambiguous Storage mutation result remains a drain blocker', async () => {
  const state = fixture({ data: null, error: { message: 'transport failed' } });
  const result = await state.storage.from('chat-media').remove(['private.jpg']);
  assert.ok(result.error);
  assert.equal(state.calls.at(-1).args.p_outcome, 'uncertain');
});

test('an exact immutable upload replay closes its ledger operation as succeeded', async () => {
  let call = 0;
  const state = fixture(() => ++call === 1
    ? { data: null, error: { message: 'object already exists' } }
    : { data: { arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer }, error: null });
  const result = await state.storage.from('chat-media').uploadExact(
    'owner/exact.jpg', Uint8Array.from([1, 2, 3]), { upsert: false },
  );
  assert.equal(result.error, null);
  assert.equal(state.storageCalls, 2);
  assert.equal(state.calls.at(-1).args.p_outcome, 'succeeded');
});

test('an immutable upload replay mismatch remains uncertain', async () => {
  let call = 0;
  const original = { message: 'object already exists' };
  const state = fixture(() => ++call === 1
    ? { data: null, error: original }
    : { data: { arrayBuffer: async () => Uint8Array.from([9, 9, 9]).buffer }, error: null });
  const result = await state.storage.from('chat-media').uploadExact(
    'owner/mismatch.jpg', Uint8Array.from([1, 2, 3]), { upsert: false },
  );
  assert.equal(result.error, original);
  assert.equal(state.calls.at(-1).args.p_outcome, 'uncertain');
});

test('a thrown upload response can close only after an exact immutable readback', async () => {
  let call = 0;
  const state = fixture(() => {
    if (++call === 1) throw new Error('lost upload response');
    return { data: { arrayBuffer: async () => Uint8Array.from([4, 5, 6]).buffer }, error: null };
  });
  const result = await state.storage.from('chat-media').uploadExact(
    'owner/lost-response.jpg', Uint8Array.from([4, 5, 6]), { upsert: false },
  );
  assert.equal(result.error, null);
  assert.equal(state.calls.at(-1).args.p_outcome, 'succeeded');
});

test('thrown transport failure attempts uncertain settlement and rethrows', async () => {
  const failure = new Error('network boundary');
  const state = fixture(() => { throw failure; });
  await assert.rejects(state.storage.from('chat-media').upload('private.jpg', new Uint8Array()), failure);
  assert.equal(state.calls.at(-1).args.p_outcome, 'uncertain');
});

test('signed read records a capability lifetime that blocks early reopening', async () => {
  const state = fixture({ data: { signedUrl: 'https://example.invalid/signed' }, error: null });
  await state.storage.from('chat-media').createSignedUrl('private.jpg', 60);
  assert.equal(state.calls[0].args.p_operation_kind, 'signed_read');
  assert.equal(state.calls[1].args.p_outcome, 'grant_issued');
  const safeAfter = Date.parse(state.calls[1].args.p_safe_after);
  assert.ok(safeAfter > Date.now());
  assert.ok(safeAfter <= Date.now() + 61_000);
});

test('failed admission never reaches Storage', async () => {
  const state = fixture();
  state.authority.rpc = async () => ({ data: null, error: { code: 'PT503' } });
  await assert.rejects(state.storage.from('chat-media').remove(['private.jpg']), ChatMaintenanceHeld);
  assert.equal(state.storageCalls, 0);
});

test('public URL formatting stays local and does not create a ledger operation', () => {
  const state = fixture();
  const result = state.storage.from('moderated-profile-media').getPublicUrl('owner/avatar.jpg');
  assert.equal(result.data.publicUrl, 'https://example.test/owner/avatar.jpg');
  assert.equal(state.storageCalls, 0);
  assert.deepEqual(state.calls, []);
});

test('bootstrap uses supported Storage RLS and no managed Storage trigger', () => {
  const sql = readFileSync('supabase/operations/chat-maintenance-supported-bootstrap.sql', 'utf8');
  assert.match(sql, /create policy chat_maintenance_v2_storage_insert on storage\.objects/);
  assert.match(sql, /create policy chat_maintenance_v2_storage_update on storage\.objects/);
  assert.match(sql, /create policy chat_maintenance_v2_storage_delete on storage\.objects/);
  assert.doesNotMatch(sql, /create trigger[^;]+on storage\.(?:objects|buckets)/is);
  assert.doesNotMatch(sql, /alter table storage\.(?:objects|buckets)/i);
  assert.match(sql, /legacy_storage_ingress_until[\s\S]+interval '24 hours'/);
  assert.match(sql, /state in \('active','uncertain','grant_issued'\)/);
  assert.match(sql, /route text not null check \(route ~ '\^\[a-z0-9\]\[a-z0-9_-\]\{0,62\}\$'\)/);
  for (const signature of [
    'public.rpc_service_chat_storage_begin(uuid,uuid,bigint,text,text,text,text,integer)',
    'public.rpc_service_chat_storage_finish(uuid,uuid,text,timestamptz)',
  ]) {
    assert.match(sql, new RegExp(`revoke all on function ${signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+from public, anon, authenticated, service_role;`));
    assert.match(sql, new RegExp(`grant execute on function ${signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+to service_role;`));
  }
  const ledgerRpcSql = sql.slice(
    sql.indexOf('create function public.rpc_service_chat_storage_begin'),
    sql.indexOf('create function private.chat_maintenance_storage_drain_status'),
  );
  assert.doesNotMatch(ledgerRpcSql, /auth\.role\(\)/);
});

test('every selected privileged Chat Storage route uses the durable wrapper', () => {
  for (const route of [
    'chat-attachment-finalize', 'chat-attachment-consume', 'chat-attachment-retention',
    'mark_viewonce_viewed', 'get_signed_viewonce_url', 'moderation-evidence-retention',
    'content-moderation-evidence',
  ]) {
    const source = readFileSync(`supabase/functions/${route}/index.ts`, 'utf8');
    assert.match(source, /createChatMaintenanceStorage/);
    assert.match(source, new RegExp(`createChatMaintenanceStorage\\([^\\n]+['\"]${route}['\"]\\)`));
  }
});

test('attachment finalizer returns the admitted maintenance revision to its Storage ledger', () => {
  const source = readFileSync('supabase/functions/chat-attachment-finalize/index.ts', 'utf8');
  const scope = source.slice(
    source.indexOf('const assertScope = async () => {', source.indexOf('serve(async (req) =>')),
    source.indexOf('await assertScope()', source.indexOf('const assertScope = async () => {', source.indexOf('serve(async (req) =>'))),
  );
  assert.match(scope, /await assertRecovery\(\)/);
  assert.match(scope, /return assertMaintenance\(\)/);
  assert.doesNotMatch(scope, /await assertMaintenance\(\)\s*\n\s*}/);
});

test('shared moderation-quarantine writers bind the durable wrapper to every exact route', () => {
  for (const route of ['profile-media-guard-v1-2', 'profile-media-remediation-v1-2']) {
    const source = readFileSync(`supabase/functions/${route}/index.ts`, 'utf8');
    assert.match(source, /createChatMaintenanceStorage/);
    assert.match(source, new RegExp(`createChatMaintenanceStorage\\([\\s\\S]{0,400}['"]${route}['"]\\s*,?\\s*\\)`));
  }
  const handler = readFileSync('supabase/functions/_shared/profile-guard-handler.ts', 'utf8');
  assert.match(handler, /createChatMaintenanceStorage\([\s\S]{0,400}options\.maintenanceRoute/);
  for (const route of [
    'profile-guard-update', 'profile-onboarding-submit', 'profile-onboarding-submit-v2',
  ]) {
    const source = readFileSync(`supabase/functions/${route}/index.ts`, 'utf8');
    assert.match(source, new RegExp(`maintenanceRoute:\\s*['"]${route}['"]`));
  }
});
