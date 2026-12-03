/* global __dirname */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const root = path.join(__dirname, '..', 'supabase', 'functions');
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
const recoveredSigner = require('../supabase/functions/_shared/chat-recovered-media-handler.ts');
const owner = 'da200000-0000-4000-8000-000000000001';
const peer = 'da200000-0000-4000-8000-000000000002';
const messageId = 'da200000-0000-4000-8000-000000000003';
const attachmentId = 'da200000-0000-4000-8000-000000000004';
const generationId = 'da200000-0000-4000-8000-000000000005';
const targetId = 'da200000-0000-4000-8000-000000000006';
const permit = 'da200000-0000-4000-8000-000000000007';
const viewOnceAttemptId = 'da200000-0000-4000-8000-000000000008';
const locator = `${owner}/${peer}/synthetic-image.jpeg`;
const projectUrl = 'https://xsgzxadwuxuziubglvps.supabase.co';
const trustedUrl = `${projectUrl}/storage/v1/object/sign/chat-media/${locator}?token=synthetic-bearer`;
const routeRpc = 'rpc_service_chat_dr2_route_state';
const maintenanceRpc = 'rpc_chat_maintenance_state';
const canonicalMediaRpc = 'rpc_chat_recovered_media';
const evidenceRpc = 'rpc_service_chat_dr2a_moderation_evidence';
const syntheticWorkerSecret = 'fixture-worker-secret-not-a-real-credential';
const request = { mode: 'recovered-media', generationId, targetId, permit, messageId, attachmentId, maxLeaseSeconds: 30 };
const grant = {
  generationId, targetId, messageId,
  attachments: [{ id: attachmentId, kind: 'image', index: 0, bucket: 'chat-media', path: locator, leaseSeconds: 30 }],
};
const compilerCache = new Map();

function fixture(slug, options = {}) {
  const calls = [];
  let routeChecks = 0;
  let maintenanceChecks = 0;
  let mediaReads = 0;
  const unexpected = (operation) => assert.fail(`Unapproved fixture operation ${operation}`);
  const auth = {
    auth: { getUser: async () => ({ data: { user: options.unauthenticated ? null : { id: owner } } }) },
    async rpc(name, args) {
      calls.push(['auth-rpc', name, structuredClone(args)]);
      if (name === canonicalMediaRpc && options.grants) {
        assert.deepEqual(structuredClone(args), {
          p_generation_id: generationId, p_target_id: targetId, p_permit: permit,
          p_message_id: messageId, p_attachment_id: attachmentId,
        });
        return { data: options.grants[mediaReads++] };
      }
      if (name === 'rpc_claim_view_once_attachment_v2' && options.allowViewOnce) {
        assert.deepEqual(structuredClone(args), {
          p_message_id: messageId,
          p_attempt_id: viewOnceAttemptId,
        });
        if (options.claimError) return { error: options.claimError };
        return { data: [{ attachment_id: attachmentId, bucket_id: 'chat-media', storage_path: locator,
          resume_until: '2026-12-03T12:02:00Z' }] };
      }
      unexpected(name);
    },
  };
  const service = {
    from(table) {
      if (options.legacyMessage && table === 'messages') {
        calls.push(['message-read', messageId]);
        const query = { select: () => query, eq: () => query, single: async () => ({ data: options.legacyMessage }) };
        return query;
      }
      if (options.accountProfile && table === 'profiles') {
        calls.push(['profile-read', owner]);
        const query = { select: () => query, eq: () => query, limit: () => query, maybeSingle: async () => ({ data: options.accountProfile }) };
        return query;
      }
      if (options.evidence && table === 'internal_admins') {
        const query = {
          select: () => query,
          eq: () => query,
          maybeSingle: async () => ({ data: { user_id: owner } }),
        };
        return query;
      }
      unexpected(table);
    },
    async rpc(name, args) {
      calls.push(['service-rpc', name, structuredClone(args)]);
      if (name === routeRpc) {
        assert.equal(args, undefined);
        if (options.authorityError) throw new Error('synthetic database failed');
        const states = options.states ?? ['upgrade_required'];
        const decision = states[Math.min(routeChecks++, states.length - 1)];
        return { data: typeof decision === 'object' ? decision : { state: decision, generationId, targetId }, error: null };
      }
      if (name === maintenanceRpc) {
        assert.equal(args, undefined);
        const decisions = options.maintenanceDecisions ?? [{ held: false, revision: '0' }];
        const data = decisions[Math.min(maintenanceChecks++, decisions.length - 1)];
        return { data, error: null };
      }
      if (options.evidence && name === evidenceRpc) {
        assert.deepEqual(structuredClone(args), { p_event_id: attachmentId, p_reviewer_user_id: owner });
        return { data: options.evidence };
      }
      if (options.allowText && name === 'rpc_service_consume_content_guard_rate_limit') return { data: { allowed: true } };
      if (options.allowText && name === 'rpc_service_send_moderated_private_message') {
        assert.equal(args.p_sender_user_id, owner);
        assert.equal(args.p_receiver_user_id, peer);
        if (options.sendError) return { error: options.sendError };
        return { data: { id: messageId } };
      }
      unexpected(name);
    },
    storage: {
      from(bucket) {
        return {
          async createSignedUrl(objectPath, ttl) {
            calls.push(['sign', bucket, objectPath, ttl]);
            assert.equal(bucket, options.expectedBucket ?? 'chat-media');
            assert.equal(objectPath, locator);
            assert.ok(ttl > 0 && ttl <= (options.evidence ? 300 : options.legacyMessage ? 60 : 30));
            return { data: { signedUrl: options.signedUrl ?? `${projectUrl}/storage/v1/object/sign/${bucket}/${objectPath}?token=synthetic-bearer` } };
          },
        };
      },
    },
  };
  const assessment = { decision: 'ALLOW', categories: [], riskScore: 0, provider: 'fixture', model: 'fixture' };
  let handler;
  const imports = new Map([
    ['https://deno.land/std@0.168.0/http/server.ts', { serve: (callback) => { handler = callback; } }],
    ['https://esm.sh/@supabase/supabase-js@2.110.7', { createClient: (_url, key) => key === 'service-fixture' ? service : auth }],
    ['https://esm.sh/@supabase/supabase-js@2', { createClient: (_url, key) => key === 'service-fixture' ? service : auth }],
    ['https://esm.sh/tweetnacl@1.0.3', { secretbox: { overheadLength: 16 } }],
    ['https://esm.sh/tweetnacl-util@0.15.1', {}],
    ['../_shared/cors.ts', { corsHeaders: { 'Access-Control-Allow-Origin': '*' } }],
    ['../_shared/supabase-admin-key.ts', { getSupabaseAdminKey: () => 'service-fixture' }],
    ['../_shared/supabase-public-key.ts', { getSupabasePublicApiKey: () => 'public-fixture' }],
    ['../_shared/chat-recovery-route-gate.ts', gate],
    ['../_shared/chat-maintenance-route-gate.ts', maintenance],
    ['../_shared/chat-maintenance-storage.ts', maintenanceStorage],
    ['../_shared/chat-recovered-media-handler.ts', recoveredSigner],
    ['../_shared/content-safety.ts', {
      assessPrivateMessageRules: () => assessment, moderateWithOpenAI: async () => assessment,
      shouldClassifyPrivateMessageSolicitation: () => false, mergePrivateMessageSafetyAssessments: () => assessment,
    }],
    ['../_shared/media-extracted-text-policy.ts', {}],
    ['../_shared/qr-decoder.ts', {}],
    ['../_shared/immutable-media-publication.ts', {}],
    ['../_shared/view-once-image-envelope.ts', require('../supabase/functions/_shared/view-once-image-envelope.ts')],
    ['../_shared/content-safety-retry.ts', {}],
  ]);
  const file = path.join(root, slug, 'index.ts');
  if (!compilerCache.has(file)) {
    let source = readFileSync(file, 'utf8');
    if (slug === 'delete-account') {
      // Test-only bypass exercises the recovery fence underneath the local
      // erasure hold; it is not a qualified or deployed deletion path.
      const enabled = source.replace('const ACCOUNT_ERASURE_OWNERSHIP_QUALIFIED = false;', 'const ACCOUNT_ERASURE_OWNERSHIP_QUALIFIED = true;');
      assert.notEqual(enabled, source, 'local erasure hold must exist');
      source = enabled;
    }
    compilerCache.set(file, ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText);
  }
  runInNewContext(compilerCache.get(file), {
    exports: {}, Response, Headers, TextEncoder, performance, crypto: globalThis.crypto,
    Deno: { env: { get: (key) => ({
      SUPABASE_URL: options.projectUrl ?? projectUrl,
      CHAT_ATTACHMENT_RETENTION_SECRET: syntheticWorkerSecret,
      MODERATION_RETENTION_SECRET: syntheticWorkerSecret,
    })[key] } },
    console: { log() {}, info() {}, warn() {}, error() {} },
    fetch: () => unexpected('network'),
    require(name) { assert.ok(imports.has(name), name); return imports.get(name); },
  }, { filename: file });
  return { calls, invoke(body, headers = {}) {
    return handler(new Request(`https://never-used.invalid/${slug}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer synthetic-user', 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }));
  } };
}

const text = { receiverId: peer, clientMessageId: 'synthetic-message', text: 'Synthetic chat' };

test('installed legacy Edge contracts hold before moderation, lookup, mutation or signing', async () => {
  const cases = [
    ['private-message-guard-send', text],
    ['private-message-guard-send', { action: 'edit', messageId, text: 'Synthetic edit' }],
    ['chat-attachment-finalize', { mode: 'finalize_batch', receiverId: peer }],
    ['chat-attachment-finalize', { mode: 'moderate_image_batch', contractVersion: '1.2.0' }],
    ['chat-attachment-finalize', { mode: 'get_publication_outcome', contractVersion: '1.2.0' }],
    ['chat-attachment-finalize', { mode: 'cancel' }],
    ['chat-attachment-consume', { mode: 'consume', messageId, attemptId: viewOnceAttemptId }],
    ['get_signed_viewonce_url', { message_id: messageId }],
    ['mark_viewonce_viewed', { message_id: messageId, delete_object: true }],
    ['chat-attachment-retention', {}],
    ['moderation-evidence-retention', { execute: true }],
    ['delete-account', { reasonKeys: ['privacy_concerns'] }],
  ];
  for (const [slug, body] of cases) {
    const edge = fixture(slug);
    const held = await edge.invoke(body, { 'X-App-Version': '99.99.99', 'x-cron-secret': syntheticWorkerSecret });
    assert.equal(held.status, slug === 'delete-account' ? 503 : 426, slug);
    assert.equal((await held.json()).retryable, false, slug);
    assert.deepEqual(edge.calls, [['service-rpc', routeRpc, undefined]], slug);
  }
});

test('ordinary text keeps prior Auth, moderation and service publication only when healthy', async () => {
  const healthy = fixture('private-message-guard-send', { states: ['normal'], allowText: true });
  assert.equal((await healthy.invoke(text)).status, 200);
  assert.deepEqual(healthy.calls.map((entry) => entry[1]), [
    routeRpc, maintenanceRpc, 'rpc_service_consume_content_guard_rate_limit',
    routeRpc, maintenanceRpc, routeRpc, maintenanceRpc,
    'rpc_service_send_moderated_private_message', routeRpc, maintenanceRpc,
  ]);
  const unavailable = fixture('private-message-guard-send', { authorityError: true });
  const reject = await unavailable.invoke(text);
  assert.equal(reject.status, 503);
  assert.equal((await reject.json()).code, 'CHAT_RECOVERY_HOLD');
  const invalid = fixture('private-message-guard-send', { states: [true] });
  assert.equal((await invalid.invoke(text)).status, 503);
  const unauthenticated = fixture('private-message-guard-send', { unauthenticated: true });
  assert.equal((await unauthenticated.invoke(text)).status, 401);
  assert.deepEqual(unauthenticated.calls, []);
});

test('a guarded send stops before SQL publication if moderation returns to a different target', async () => {
  const edge = fixture('private-message-guard-send', {
    allowText: true,
    states: ['normal', 'normal', { state: 'normal', generationId, targetId: peer }],
  });
  assert.equal((await edge.invoke(text)).status, 503);
  assert.ok(!edge.calls.some((entry) => entry[1] === 'rpc_service_send_moderated_private_message'));
});

test('ordinary Chat maintenance blocks native mutations before provider or storage work', async () => {
  for (const [slug, body] of [
    ['private-message-guard-send', text],
    ['private-message-guard-send', { action: 'edit', messageId, text: 'Edit while held' }],
    ['chat-attachment-finalize', { mode: 'finalize_batch' }],
    ['chat-attachment-finalize', { mode: 'cancel_item' }],
    ['chat-attachment-consume', { mode: 'consume', messageId, attemptId: viewOnceAttemptId }],
  ]) {
    const edge = fixture(slug, { states: ['normal'], maintenanceDecisions: [{ held: true, revision: '1' }] });
    const response = await edge.invoke(body);
    assert.equal(response.status, 503, slug);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      code: 'CHAT_MAINTENANCE_HELD', error: 'CHAT_MAINTENANCE_HELD', retryable: true,
    });
    assert.deepEqual(edge.calls.map((entry) => entry[1]), [routeRpc, maintenanceRpc]);
  }
});

test('a maintenance revision change retires in-flight Chat work even after reopening', async () => {
  const open = { held: false, revision: '0' };
  const reopened = { held: false, revision: '2' };
  const edge = fixture('private-message-guard-send', {
    states: ['normal'], allowText: true, maintenanceDecisions: [open, open, reopened],
  });
  const response = await edge.invoke(text);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'CHAT_MAINTENANCE_HELD');
  assert.ok(!edge.calls.some((entry) => entry[1] === 'rpc_service_send_moderated_private_message'));

  for (const invalid of [null, [], { held: false, revision: 0 }, { held: null, revision: '0' }]) {
    const unavailable = fixture('private-message-guard-send', { states: ['normal'], maintenanceDecisions: [invalid] });
    assert.equal((await unavailable.invoke(text)).status, 503);
    assert.deepEqual(unavailable.calls.map((entry) => entry[1]), [routeRpc, maintenanceRpc]);
  }
});

test('nonstaging runtime is independent of the staging maintenance RPC', async () => {
  const edge = fixture('private-message-guard-send', {
    states: ['normal'], allowText: true,
    projectUrl: 'https://other-project.supabase.co',
    maintenanceDecisions: [null],
  });
  const response = await edge.invoke(text, { 'X-Project-Origin': projectUrl });
  assert.equal(response.status, 200);
  assert.ok(!edge.calls.some((entry) => entry[1] === maintenanceRpc));
});

test('SQL maintenance denial keeps the exact retry contract when the Edge check saw admission open', async () => {
  const heldAtCommit = { code: 'PT503', message: 'CHAT_MAINTENANCE_HELD' };
  const textEdge = fixture('private-message-guard-send', { states: ['normal'], allowText: true, sendError: heldAtCommit });
  const mediaEdge = fixture('chat-attachment-consume', { states: ['normal'], allowViewOnce: true, claimError: heldAtCommit });
  for (const [edge, body] of [[textEdge, text], [mediaEdge, {
    mode: 'consume', messageId, attemptId: viewOnceAttemptId,
  }]]) {
    const response = await edge.invoke(body);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'CHAT_MAINTENANCE_HELD');
    assert.ok(!edge.calls.some(([operation]) => operation === 'sign'));
  }
});

test('healthy atomic view-once keeps the previous claim-then-sign contract', async () => {
  const edge = fixture('chat-attachment-consume', { states: ['normal'], allowViewOnce: true });
  const response = await edge.invoke({ mode: 'consume', messageId, attemptId: viewOnceAttemptId });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).signedUrl, trustedUrl);
  assert.deepEqual(edge.calls.map(([operation, name]) => operation === 'service-rpc' ? name : operation), [
    routeRpc, maintenanceRpc, 'auth-rpc', routeRpc, maintenanceRpc, maintenanceRpc,
    'sign', routeRpc, maintenanceRpc,
  ]);
});

test('recovered signer binds both authority checks and signs only the database-returned object', async () => {
  const edge = fixture('chat-attachment-consume', { grants: [grant, grant] });
  const response = await edge.invoke({ ...request, path: 'client-controlled-locator', bucket: 'other-bucket' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json();
  assert.equal(result.signedUrl, trustedUrl);
  assert.equal(result.path, undefined);
  assert.equal(result.permit, undefined);
  assert.ok(result.expiresInSeconds > 0 && result.expiresInSeconds <= 30);
  assert.deepEqual(edge.calls.map(([operation, name]) => operation === 'service-rpc' ? name : operation), [
    maintenanceRpc, routeRpc, 'auth-rpc', routeRpc, maintenanceRpc, maintenanceRpc,
    'sign', 'auth-rpc', routeRpc, maintenanceRpc,
  ]);
  const revoked = fixture('chat-attachment-consume', { grants: [grant, { ...grant, attachments: [] }] });
  const reject = await revoked.invoke(request);
  assert.equal(reject.status, 403);
  assert.ok(!JSON.stringify(await reject.json()).includes(trustedUrl));
  const changed = fixture('chat-attachment-consume', { grants: [grant, grant], states: ['upgrade_required', 'upgrade_required', 'hold'] });
  assert.equal((await changed.invoke(request)).status, 503);
});

test('invalid, expired or unavailable recovered attachment stops before signing', async () => {
  for (const data of [
    { ...grant, targetId: peer }, { ...grant, attachments: [] },
    { ...grant, attachments: [{ ...grant.attachments[0], path: '../synthetic-image.jpeg' }] },
    { ...grant, attachments: [{ ...grant.attachments[0], leaseSeconds: 31 }] },
  ]) {
    const edge = fixture('chat-attachment-consume', { grants: [data] });
    assert.equal((await edge.invoke(request)).status, 403);
    assert.ok(!edge.calls.some((entry) => entry[0] === 'sign'));
  }
  const untested = fixture('chat-attachment-consume', { states: ['hold'], grants: [grant] });
  assert.equal((await untested.invoke(request)).status, 503);
  const badInput = fixture('chat-attachment-consume');
  assert.equal((await badInput.invoke({ ...request, maxLeaseSeconds: 3_600 })).status, 400);
  assert.deepEqual(badInput.calls.map((entry) => entry[1]), [maintenanceRpc, maintenanceRpc]);
});

test('a recovered voice grant can sign only the canonical voice bucket', async () => {
  const voice = { ...grant, attachments: [{ ...grant.attachments[0], kind: 'audio', bucket: 'voice-messages' }] };
  const edge = fixture('chat-attachment-consume', { grants: [voice, voice], expectedBucket: 'voice-messages' });
  assert.equal((await edge.invoke(request)).status, 200);
  assert.equal(edge.calls.find((entry) => entry[0] === 'sign')[1], 'voice-messages');
});

test('a same-state recovery target change withholds the already-computed bearer', async () => {
  const edge = fixture('chat-attachment-consume', {
    grants: [grant, grant],
    states: ['upgrade_required', 'upgrade_required', { state: 'upgrade_required', generationId, targetId: peer }],
  });
  const response = await edge.invoke(request);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).signedUrl, undefined);
  assert.equal(edge.calls.filter(([type]) => type === 'sign').length, 1);
});

test('recovered media accepts only a newly signed URL for the configured project and canonical object', async () => {
  for (const signedUrl of [
    trustedUrl.replace(projectUrl, 'https://different.invalid'),
    trustedUrl.replace('synthetic-image.jpeg', 'wrong.jpeg'),
    trustedUrl.replace('object/sign', 'object/public'),
    trustedUrl.split('?')[0], `${trustedUrl}&token=another`,
  ]) {
    const edge = fixture('chat-attachment-consume', { grants: [grant, grant], signedUrl });
    const response = await edge.invoke(request);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).signedUrl, undefined);
  }
  const held = fixture('chat-attachment-consume', { states: ['hold'] });
  const response = await held.invoke({ ...request, previousSignedUrl: trustedUrl });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).signedUrl, undefined);
  assert.equal(held.calls.filter(([type]) => type === 'sign').length, 0);
});

test('a shorter revalidated grant cannot be returned as an artificially shortened Storage bearer', async () => {
  let clock = 0;
  let reads = 0;
  const response = await recoveredSigner.serveRecoveredChatMedia(request, {
    projectUrl,
    now: () => clock,
    routeDecision: async () => ({ state: 'upgrade_required', generationId, targetId }),
    readGrant: async () => reads++ === 0 ? grant : {
      ...grant, attachments: [{ ...grant.attachments[0], leaseSeconds: 25 }],
    },
    sign: async () => { clock = 5_000; return trustedUrl; },
  }, {});
  assert.equal(response.status, 403);
  assert.equal((await response.json()).signedUrl, undefined);
});

test('view-once cannot release an earlier generation bearer after healthy status returns', async () => {
  const edge = fixture('chat-attachment-consume', {
    allowViewOnce: true,
    states: ['normal', 'normal', { state: 'normal', generationId: peer, targetId }],
  });
  const response = await edge.invoke({ mode: 'consume', messageId, attemptId: viewOnceAttemptId });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).signedUrl, undefined);
  assert.equal(edge.calls.filter(([type]) => type === 'sign').length, 1);
});

test('legacy view-once signing and marking stop if the target changes after the lookup', async () => {
  for (const slug of ['get_signed_viewonce_url', 'mark_viewonce_viewed']) {
    const edge = fixture(slug, {
      legacyMessage: { view_once: true, e2ee: true, message_type: 'view_once', receiver_id: owner, storage_path: locator },
      states: ['normal', { state: 'normal', generationId, targetId: peer }],
    });
    const response = await edge.invoke({ message_id: messageId, delete_object: true });
    assert.equal(response.status, 503, slug);
    assert.equal((await response.json()).signed_url, undefined);
    assert.deepEqual(edge.calls.map(([type]) => type), ['service-rpc', 'service-rpc', 'message-read', 'service-rpc']);
  }
});

test('old account erasure stops before mutation after the target changes', async () => {
  const edge = fixture('delete-account', {
    accountProfile: { id: owner }, states: ['normal', { state: 'normal', generationId: peer, targetId }],
  });
  const response = await edge.invoke({ reasonKeys: ['privacy_concerns'] });
  assert.equal(response.status, 503);
  assert.deepEqual(edge.calls.map(([type]) => type), ['service-rpc', 'service-rpc']);
});

test('a privileged Chat moderation evidence signing request still respects restored hold', async () => {
  const edge = fixture('content-moderation-evidence', { evidence: {
    id: attachmentId, content_type: 'chat_image', chat_evidence: true, status: 'PENDING_REVIEW',
    storage_bucket: 'moderation-quarantine', storage_path: locator,
  } });
  const response = await edge.invoke({ event_id: attachmentId });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).signed_url, undefined);
  assert.deepEqual(edge.calls.map((entry) => entry[1]), [routeRpc, evidenceRpc, routeRpc]);
});

test('the evidence signer keeps allowed unrelated moderation available without a mixed-table read', async () => {
  const edge = fixture('content-moderation-evidence', { expectedBucket: 'moderation-quarantine', evidence: {
    id: attachmentId, content_type: 'profile_image', chat_evidence: false, status: 'PENDING_REVIEW',
    storage_bucket: 'moderation-quarantine', storage_path: locator,
  } });
  const response = await edge.invoke({ event_id: attachmentId });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(edge.calls.filter((entry) => entry[1] === evidenceRpc).length, 2);
  assert.equal(edge.calls.filter(([type]) => type === 'sign').length, 1);
});
