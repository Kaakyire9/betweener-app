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

const healthy = {
  state: 'normal',
  generationId: 'add20000-0000-4000-8000-000000000001',
  targetId: 'add20000-0000-4000-8000-000000000002',
};
const routeRpc = 'rpc_service_chat_dr2_route_state';
const workerSecret = 'standalone-synthetic-worker-secret-value';
const compiled = new Map();

function retentionFixture(slug, { retireOn = () => false, rejectDelete = false, bypassModerationHold = false, dryRun = false, holdAfterClaim = false, noRedactionMatch = false, wrongRedactionId = false, includeProfile = false } = {}) {
  const operations = [];
  const deletesWhileHeld = [];
  let evidenceHeld = false;
  const record = (operation) => operations.push(operation);
  const queueRows = ['first', 'second'].map((id, index) => ({
    queue_id: index + 1, claim_token: `add20000-0000-4000-8000-00000000000${index + 1}`,
    attachment_id: id, bucket_id: 'chat-media', storage_path: `${id}.jpg`,
  }));
  const evidenceRows = ['first', 'second'].map((id) => ({
    id, storage_bucket: 'moderation-quarantine', storage_path: `${id}.jpg`,
  }));
  const responses = new Map([
    ['rpc_abandon_stale_chat_attachment_finalizations', 0],
    ['rpc_schedule_orphaned_chat_attachments', 2],
    ['rpc_claim_chat_attachment_cleanup_fenced', queueRows],
    ['rpc_chat_attachment_cleanup_claim_is_current_fenced', true],
    ['rpc_service_list_stale_view_once_moderation_objects', []],
    ['rpc_service_purge_expired_chat_image_moderation_receipts', 0],
    ['rpc_fail_chat_attachment_cleanup_fenced', 'failed'],
    ['rpc_service_claim_moderation_evidence_retention', { run_id: 'synthetic-run', content: evidenceRows, profiles: includeProfile ? [{ id: 'profile-first' }] : [] }],
  ]);
  const service = {
    async rpc(name) {
      if (name === routeRpc) {
        return { data: { ...healthy, generationId: retireOn(operations) ? healthy.targetId : healthy.generationId } };
      }
      assert.ok(responses.has(name), name);
      record(['rpc', name]);
      if (name === 'rpc_service_claim_moderation_evidence_retention' && holdAfterClaim) evidenceHeld = true;
      return { data: responses.get(name) };
    },
    from(table) {
      let write;
      let id;
      const query = {
        insert: () => query,
        select: () => query,
        single: async () => ({ data: { id: 'synthetic-run' } }),
        update(row) { write = row; return query; },
        eq(column, value) { if (column === 'id') id = value; return query; },
        neq: () => query,
        is: () => query,
        not: () => query,
        lt: () => query,
        order: () => query,
        limit: () => query,
        async maybeSingle() {
          assert.ok(write, 'expected a conditional update');
          record(['update', table, id, structuredClone(write)]);
          return { data: noRedactionMatch || evidenceHeld ? null : { id: wrongRedactionId ? 'different-event' : id }, error: null };
        },
        then(resolve) {
          if (!write) {
            record(['read', table]);
            return Promise.resolve({ data: [], error: null }).then(resolve);
          }
          record(['update', table, id, structuredClone(write)]);
          return Promise.resolve({}).then(resolve);
        },
      };
      return query;
    },
    storage: { from(bucket) { return {
      async remove(paths) {
        record(['remove', bucket, ...paths]);
        deletesWhileHeld.push(evidenceHeld);
        return rejectDelete ? { error: { message: 'synthetic_storage_unavailable' } } : {};
      },
    }; } },
  };
  let handler;
  const runtimeImports = new Map([
    ['https://deno.land/std@0.168.0/http/server.ts', { serve: (callback) => { handler = callback; } }],
    ['https://esm.sh/@supabase/supabase-js@2.110.7', { createClient: () => service }],
    ['../_shared/supabase-admin-key.ts', { getSupabaseAdminKey: () => 'synthetic-worker-admin' }],
    ['../_shared/chat-recovery-route-gate.ts', gate],
    ['../_shared/chat-maintenance-route-gate.ts', maintenance],
    ['../_shared/chat-maintenance-storage.ts', maintenanceStorage],
  ]);
  const env = {
    SUPABASE_URL: 'https://never-used.invalid',
    CHAT_ATTACHMENT_RETENTION_SECRET: workerSecret,
    MODERATION_RETENTION_SECRET: workerSecret,
  };
  const filename = `supabase/functions/${slug}/index.ts`;
  const cacheKey = `${filename}:${bypassModerationHold}`;
  let source = readFileSync(filename, 'utf8');
  if (bypassModerationHold) {
    // Test-only bypass: exercise the underlying recovery fence without
    // suggesting that moderation retention is safe to execute or deploy.
    const enabled = source.replace('const MODERATION_RETENTION_EXECUTION_QUALIFIED = false', 'const MODERATION_RETENTION_EXECUTION_QUALIFIED = true');
    assert.notEqual(enabled, source, 'local moderation execution hold must exist');
    source = enabled;
  }
  if (!compiled.has(cacheKey)) compiled.set(cacheKey, ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText);
  runInNewContext(compiled.get(cacheKey), {
    exports: {}, Response, Headers, TextEncoder, crypto: globalThis.crypto,
    Deno: { env: { get: (key) => env[key] } },
    require(name) { assert.ok(runtimeImports.has(name), name); return runtimeImports.get(name); },
    fetch: () => assert.fail('Unexpected network access'),
  }, { filename });
  return { operations, deletesWhileHeld, run: () => handler(new Request(`https://never-used.invalid/${slug}`, {
    method: 'POST', headers: { 'x-cron-secret': workerSecret }, body: JSON.stringify({ execute: !dryRun }),
  })) };
}

test('a superseded attachment remover does not settle its storage callback or delete another object', async () => {
  const fixture = retentionFixture('chat-attachment-retention', {
    retireOn: (operations) => operations.some(([kind]) => kind === 'remove'),
  });
  const response = await fixture.run();
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'CHAT_RECOVERY_HOLD');
  assert.deepEqual(fixture.operations.filter(([kind]) => kind !== 'rpc'), [['remove', 'chat-media', 'first.jpg']]);
});

test('a healthy attachment worker retains the existing retry contract for failed objects', async () => {
  const fixture = retentionFixture('chat-attachment-retention', { rejectDelete: true });
  const response = await fixture.run();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).failed, 2);
  assert.equal(fixture.operations.filter(([, operation]) => operation === 'rpc_fail_chat_attachment_cleanup_fenced').length, 2);
  assert.equal(fixture.operations.filter(([kind]) => kind === 'update').length, 1);
});

test('a closing moderation generation holds the remaining claimed evidence and profile work', async () => {
  const fixture = retentionFixture('moderation-evidence-retention', {
    bypassModerationHold: true,
    retireOn: (operations) => operations.some(([kind, table]) => kind === 'update' && table === 'content_moderation_events'),
  });
  const response = await fixture.run();
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'CHAT_RECOVERY_HOLD');
  assert.deepEqual(fixture.operations.filter(([kind]) => kind === 'remove'), [['remove', 'moderation-quarantine', 'first.jpg']]);
  const writes = fixture.operations.filter(([kind]) => kind === 'update');
  assert.equal(writes.length, 1);
  assert.equal(writes[0][2], 'first');
});

test('unqualified moderation retention cannot claim or delete evidence', async () => {
  const fixture = retentionFixture('moderation-evidence-retention');
  const response = await fixture.run();
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'retention_execution_not_qualified');
  assert.deepEqual(fixture.operations, []);
});

test('moderation dry runs remain read-only while execution is held', async () => {
  const fixture = retentionFixture('moderation-evidence-retention', { dryRun: true });
  const response = await fixture.run();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).dry_run, true);
  assert.deepEqual(fixture.operations, [
    ['read', 'content_moderation_events'],
    ['read', 'profile_moderation_events'],
  ]);
});

test('the disabled legacy moderation flow can remove evidence after a hold is added', async () => {
  const fixture = retentionFixture('moderation-evidence-retention', {
    bypassModerationHold: true,
    holdAfterClaim: true,
  });
  const response = await fixture.run();
  assert.deepEqual(fixture.deletesWhileHeld, [true, true]);
  assert.equal(response.status, 207);
  assert.equal((await response.json()).redacted, 0);
});

test('zero matching moderation updates do not count as successful redaction', async () => {
  const fixture = retentionFixture('moderation-evidence-retention', {
    bypassModerationHold: true,
    noRedactionMatch: true,
    includeProfile: true,
  });
  const response = await fixture.run();
  const body = await response.json();
  assert.equal(response.status, 207);
  assert.equal(body.redacted, 0);
  assert.equal(body.failed, 3);
});

test('matching moderation update receipts count as redacted', async () => {
  const fixture = retentionFixture('moderation-evidence-retention', { bypassModerationHold: true, includeProfile: true });
  const response = await fixture.run();
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.redacted, 3);
  assert.equal(body.failed, 0);
});

test('a mismatched moderation update receipt does not count as successful redaction', async () => {
  const fixture = retentionFixture('moderation-evidence-retention', {
    bypassModerationHold: true,
    wrongRedactionId: true,
  });
  const response = await fixture.run();
  const body = await response.json();
  assert.equal(response.status, 207);
  assert.equal(body.redacted, 0);
  assert.equal(body.failed, 2);
});

test('worker authority cannot revive after failure, target change or an unsupported manifest', async () => {
  for (const decision of [null, { state: 'normal' }, { ...healthy, targetId: healthy.generationId }]) {
    let state = healthy;
    let checks = 0;
    const fence = gate.createLegacyChatWorkerFence({ async rpc() { checks += 1; return { data: state }; } });
    await fence();
    state = decision;
    await assert.rejects(fence, gate.ChatWorkerRecoveryHold);
    state = healthy;
    await assert.rejects(fence, gate.ChatWorkerRecoveryHold);
    assert.equal(checks, 2);
  }
});

test('a late healthy authority response cannot revive concurrently retired work', async () => {
  const readbacks = [];
  let admitted = false;
  const fence = gate.createLegacyChatWorkerFence({
    rpc() {
      if (!admitted) return Promise.resolve({ data: healthy });
      return new Promise((resolve) => readbacks.push(resolve));
    },
  });
  await fence();
  admitted = true;
  const delayed = fence();
  const current = fence();
  const currentRejection = assert.rejects(current, gate.ChatWorkerRecoveryHold);
  readbacks[1]({ data: { state: 'hold' } });
  await currentRejection;
  const delayedRejection = assert.rejects(delayed, gate.ChatWorkerRecoveryHold);
  readbacks[0]({ data: healthy });
  await delayedRejection;
});
