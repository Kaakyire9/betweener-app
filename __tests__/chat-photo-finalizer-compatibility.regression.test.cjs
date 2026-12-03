const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { webcrypto } = require('node:crypto');
const { randomBytes } = require('node:crypto');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync } = require('node:fs');
const Module = require('node:module');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const immutable = require('../supabase/functions/_shared/immutable-media-publication.ts');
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

const candidatePath = 'supabase/functions/chat-attachment-finalize/index.ts';
const retainedV35Path = '.tmp/chat-production-audit-20261119/deployed-production/functions/chat-attachment-finalize/index.ts';
const retainedV35Sha256 = 'f4341e87d4aaff67f5ee473c30f2a40a8110c80db8b2bb4b7072f0de93428536';
const sender = 'e1000000-0000-4000-8000-000000000001';
const receiver = 'e1000000-0000-4000-8000-000000000002';
const canonicalMessageId = 'e1000000-0000-4000-8000-000000000003';
const mediaGroupId = 'e1000000-0000-4000-8000-000000000004';
const generationId = 'e1000000-0000-4000-8000-000000000005';
const targetId = 'e1000000-0000-4000-8000-000000000006';
const clientMessageId = 'media-compatibility-fixture';
const stagingBucket = 'chat-attachment-staging-v1-2';
const allowed = { decision: 'ALLOW', categories: [], riskScore: 0, provider: 'fixture', model: 'fixture' };
const compiled = new Map();

function photo(bucketId, index = 0) {
  const attachmentId = `e1000000-0000-4000-8000-00000000001${index}`;
  const pathPrefix = `${sender}/${receiver}/${clientMessageId}/${attachmentId}`;
  return {
    attachmentType: 'image', attachmentId, attachmentIndex: index, bucketId,
    storagePath: `${pathPrefix}-attachment.jpg`,
    previewStoragePath: `${pathPrefix}-preview.jpg`,
    mimeType: 'image/jpeg', originalName: 'fixture.jpg', previewMimeType: 'image/jpeg',
    byteSize: 16, width: 12, height: 9, previewWidth: 12, previewHeight: 9,
  };
}

const batch = (attachments, versioned = true) => ({
  receiverId: receiver, clientMessageId, attachmentType: attachments[0].attachmentType,
  mode: 'finalize_batch', expectedCount: attachments.length, attachments,
  ...(attachments.length > 1 ? { mediaGroupId } : {}),
  ...(versioned ? { contractVersion: '1.2.0' } : {}),
});

const preflight = (attachments) => ({
  receiverId: receiver, clientMessageId, attachments,
  contractVersion: '1.2.0', mode: 'moderate_image_batch',
});

function fixture({
  sourcePath = candidatePath,
  moderationDecision = allowed,
  loseFirstResponse = false,
  approvalExpired = false,
  pendingViewOnceReceipt = null,
  recoveryNow = () => Date.now(),
  outcomeTableFailure = null,
  holdRoute = () => false,
  failQuarantineUpload = false,
  maintenanceDecision = { held: false, revision: '0' },
} = {}) {
  if (!compiled.has(sourcePath)) {
    const source = readFileSync(sourcePath, 'utf8');
    if (sourcePath === retainedV35Path) {
      assert.equal(createHash('sha256').update(source).digest('hex'), retainedV35Sha256, 'retained v35 fixture changed');
    }
    compiled.set(sourcePath, ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText);
  }
  let handler;
  let eligiblePair = true;
  let moderationCalls = 0;
  let message;
  let publicationCount = 0;
  const receipts = [];
  const boundAttachments = [];
  const rpcCalls = [];
  const objectOperations = [];
  const objects = new Map();
  const signed = new Map();
  const runtimeErrors = [];
  const runtimeWarnings = [];
  const cancellations = new Set();
  const rows = {
    approved_chat_media_objects: [],
    chat_image_moderation_receipts: receipts,
    chat_attachment_finalization_keys: [],
    content_safety_actor_state: [],
    content_moderation_events: [],
    content_guard_media_policies: [
      { attachment_type: 'audio', enabled: true, enforcement_mode: 'REPORT_ONLY', inspection_strategy: 'signature_only' },
    ],
    message_attachments: boundAttachments,
    messages: [],
    view_once_moderation_receipts: pendingViewOnceReceipt ? [pendingViewOnceReceipt] : [],
  };

  const storage = {
    from(bucket) {
      return {
        async download(path) {
          objectOperations.push({ kind: 'download', bucket, path });
          const bytes = objects.get(`${bucket}/${path}`);
          return bytes ? { data: new Blob([bytes]) } : { error: { message: 'fixture_object_missing' } };
        },
        async upload(path, bytes, { upsert }) {
          const key = `${bucket}/${path}`;
          if (failQuarantineUpload && bucket === 'moderation-quarantine') {
            return { error: { message: 'sensitive_fixture_storage_error' } };
          }
          if (!upsert && objects.has(key)) return { error: { message: 'fixture_object_exists' } };
          objects.set(key, Uint8Array.from(bytes));
          objectOperations.push({ kind: 'upload', bucket, path });
          return { data: {} };
        },
        async createSignedUrl(path, ttl) {
          const key = `${bucket}/${path}`;
          if (!objects.has(key)) return { error: { message: 'fixture_object_missing' } };
          const url = `https://storage.fixture.invalid/${signed.size}`;
          signed.set(url, key);
          objectOperations.push({ kind: 'sign', bucket, path, ttl });
          return { data: { signedUrl: url } };
        },
        async remove(paths) {
          for (const path of paths) {
            objects.delete(`${bucket}/${path}`);
            objectOperations.push({ kind: 'remove', bucket, path });
          }
          return { data: [] };
        },
      };
    },
  };

  const service = {
    storage,
    from(table) {
      assert.ok(Object.hasOwn(rows, table), `Unexpected fixture table ${table}`);
      let selected = rows[table];
      const query = {
        select: () => query,
        eq(column, value) {
          selected = selected.filter((row) => row[column] === value);
          return query;
        },
        in(column, values) {
          selected = selected.filter((row) => values.includes(row[column]));
          return query;
        },
        gt(column, value) {
          selected = selected.filter((row) => row[column] > value);
          return query;
        },
        order: () => query,
        limit: () => query,
        maybeSingle: async () => ({ data: selected[0] ?? null }),
        then: (resolve, reject) => Promise.resolve({ data: selected }).then(resolve, reject),
        async upsert(row) {
          assert.equal(table, 'chat_image_moderation_receipts');
          rows[table].push(structuredClone(row));
          return { error: null };
        },
      };
      return query;
    },
    async rpc(name, args) {
      if (name === 'rpc_service_chat_dr2_route_state') {
        const state = holdRoute({ objectOperations, publicationCount }) ? 'hold' : 'normal';
        return { data: { state, generationId, targetId } };
      }
      if (name === 'rpc_chat_maintenance_state') return { data: maintenanceDecision };
      if (name === 'rpc_service_get_chat_image_recovery_state') {
        if (outcomeTableFailure === 'content_moderation_events') {
          return { error: { code: 'FIXTURE_SQL_UNAVAILABLE' } };
        }
        const exact = rows.content_moderation_events.filter((event) =>
          event.actor_user_id === args.p_actor_user_id && event.target_user_id === args.p_target_user_id &&
          event.content_type === 'chat_image' && event.failure_reason == null &&
          args.p_client_content_ids.includes(event.client_content_id));
        const now = recoveryNow();
        const cutoff = now - 168 * 60 * 60 * 1000;
        const rejected = exact.some((event) => {
          const automatic = event.status === 'AUTO_CLOSED' && event.decision === 'BLOCK';
          const reviewed = event.status === 'REJECTED' && event.decision === 'REVIEW';
          const latched = Object.hasOwn(event, 'terminal_decided_at');
          if (!automatic && !reviewed && !latched) return false;
          if (args.p_include_expired) return true;
          const createdAt = Date.parse(event.created_at);
          const reviewedAt = Date.parse(event.reviewed_at);
          const legacy = automatic ? createdAt
            : event.review_outcome === 'REJECT' && reviewedAt >= createdAt ? reviewedAt : NaN;
          const decidedAt = latched ? Date.parse(event.terminal_decided_at) : legacy;
          return decidedAt > cutoff && decidedAt <= now;
        });
        if (rejected) return { data: 'TERMINALLY_REJECTED' };
        return { data: exact.some((event) => event.status === 'PENDING_REVIEW' && event.decision === 'REVIEW' &&
          Date.parse(event.created_at) > cutoff)
          ? 'PENDING' : 'UNKNOWN' };
      }
      rpcCalls.push({ name, args: structuredClone(args) });
      if (name === 'can_users_chat') return { data: eligiblePair };
      if (name === 'rpc_service_consume_content_guard_rate_limit') return { data: { allowed: true } };
      if (name === 'rpc_service_match_unsafe_media_hash') return { data: { authorized: true, matched: false } };
      if (name === 'rpc_service_record_content_moderation_event') return { error: null };
      if (name === 'rpc_service_register_approved_chat_media') {
        assert.equal(args.p_sender_id, sender);
        assert.equal(args.p_receiver_id, receiver);
        assert.ok(objects.has(`chat-media/${args.p_object_path}`));
        if (approvalExpired) return { error: { code: '22023', message: 'attachment_upload_expired' } };
        rows.approved_chat_media_objects.push(structuredClone(args));
        return { data: true };
      }
      if (name === 'rpc_cancel_chat_attachment_batch' || name === 'rpc_cancel_chat_media_album_item') {
        if (message) return { error: { code: '23505', message: 'attachment_already_finalized' } };
        for (const part of args.p_attachments ?? [{ attachmentId: args.p_attachment_id }]) {
          cancellations.add(part.attachmentId);
        }
        return { data: name === 'rpc_cancel_chat_attachment_batch'
          ? true
          : { cancelled: true, attachmentId: args.p_attachment_id } };
      }
      assert.ok([
        'rpc_finalize_chat_attachment_v3', 'rpc_finalize_chat_attachment_batch_v3',
        'rpc_finalize_chat_media_album_v4',
      ].includes(name), `Unexpected fixture RPC ${name}`);
      const parts = args.p_attachments ?? [{
        attachmentId: args.p_attachment_id, bucketId: args.p_bucket_id, storagePath: args.p_storage_path,
      }];
      if (!eligiblePair || args.p_sender_id !== sender || args.p_receiver_id !== receiver) {
        return { error: { code: '42501', message: 'messaging_unavailable' } };
      }
      if (parts.some((part) => cancellations.has(part.attachmentId))) {
        return { error: { code: '23514', message: 'attachment_item_cancelled' } };
      }
      if (message) return { data: [message] };
      const kind = args.p_attachment_type ?? 'image';
      message = {
        id: canonicalMessageId, sender_id: sender, receiver_id: receiver, client_message_id: clientMessageId,
        message_type: kind === 'audio' ? 'voice' : kind, attachment_state: 'ready',
        storage_path: parts[0].storagePath, media_group_id: args.p_media_group_id ?? null,
        media_items: parts, media_expected_count: parts.length, is_read: false,
        recipient_delivered_at: null, recipient_read_at: null,
        is_view_once: args.p_is_view_once ?? false, encrypted_media: args.p_is_view_once ?? false,
        text: args.p_caption ?? '',
        reply_to_message_id: args.p_reply_to_message_id ?? null,
      };
      rows.messages.push(message);
      rows.chat_attachment_finalization_keys.push({
        sender_id: sender,
        client_message_id: clientMessageId,
        status: 'completed',
        canonical_message_id: canonicalMessageId,
        request_payload: structuredClone(args.p_request_payload),
      });
      boundAttachments.push(...parts.map((part, attachmentIndex) => ({
        id: part.attachmentId,
        message_id: message.id,
        owner_user_id: sender,
        sender_user_id: sender,
        receiver_user_id: receiver,
        sender_id: sender,
        receiver_id: receiver,
        client_message_id: clientMessageId,
        attachment_index: attachmentIndex,
        attachment_type: part.attachmentType ?? kind,
        bucket_id: part.bucketId,
        storage_path: part.storagePath,
        preview_storage_path: part.previewStoragePath ?? null,
        mime_type: part.mimeType ?? args.p_mime_type,
        lifecycle_status: 'ready',
        validation_status: args.p_is_view_once ? 'not_applicable' : 'clean',
        validation_details: args.p_validation_details ?? {},
        is_view_once: args.p_is_view_once ?? false,
      })));
      publicationCount += 1;
      if (loseFirstResponse) return { error: { code: 'PGRST000', message: 'fixture_response_lost' } };
      return { data: [message] };
    },
  };
  const imports = {
    'https://deno.land/std@0.168.0/http/server.ts': { serve: (callback) => { handler = callback; } },
    'https://esm.sh/@supabase/supabase-js@2.110.7': {
      createClient: (_url, key) => key === 'fixture-service'
        ? service
        : { auth: { getUser: async () => ({ data: { user: { id: sender } } }) } },
    },
    'https://esm.sh/tweetnacl@1.0.3': { secretbox: { overheadLength: 16 } },
    'https://esm.sh/tweetnacl-util@0.15.1': {},
    '../_shared/cors.ts': { corsHeaders: {} },
    '../_shared/supabase-admin-key.ts': { getSupabaseAdminKey: () => 'fixture-service' },
    '../_shared/supabase-public-key.ts': { getSupabasePublicApiKey: () => 'fixture-anon' },
    '../_shared/chat-recovery-route-gate.ts': require('../supabase/functions/_shared/chat-recovery-route-gate.ts'),
    '../_shared/chat-maintenance-route-gate.ts': require('../supabase/functions/_shared/chat-maintenance-route-gate.ts'),
    '../_shared/chat-maintenance-storage.ts': maintenanceStorage,
    '../_shared/immutable-media-publication.ts': immutable,
    '../_shared/view-once-image-envelope.ts': require('../supabase/functions/_shared/view-once-image-envelope.ts'),
    '../_shared/content-safety-retry.ts': { runWithTransientContentSafetyRetry: async (run) => run() },
    '../_shared/content-safety.ts': {
      moderateWithOpenAI: async () => {
        moderationCalls += 1;
        return moderationDecision;
      },
      classifyImageSolicitation: async (_url, _surface, options) =>
        options?.reviewMode ? moderationDecision : allowed,
      mergeChatImageSafetyAssessments: (assessment) => assessment,
      resolveAutomatedImageReview: (primary, adjudication) => ({
        ...adjudication,
        decision: primary.decision === 'BLOCK' && adjudication.decision !== 'BLOCK'
          ? 'REVIEW'
          : adjudication.decision,
      }),
    },
    '../_shared/media-extracted-text-policy.ts': {
      assessMediaExtractedText: () => allowed,
      mergeExtractedTextPolicy: (assessment) => assessment,
    },
    '../_shared/qr-decoder.ts': { decodeQrPayloads: async () => ({ payloads: [] }) },
  };
  runInNewContext(compiled.get(sourcePath), {
    exports: {}, Response, AbortController, performance,
    Uint8Array, crypto: webcrypto,
    Deno: { env: { get: (key) => ({
      SUPABASE_URL: 'https://xsgzxadwuxuziubglvps.supabase.co',
      SUPABASE_ANON_KEY: 'fixture-anon',
      SUPABASE_SERVICE_ROLE_KEY: 'fixture-service',
    })[key] } },
    console: {
      log() {},
      warn: (...args) => runtimeWarnings.push(args),
      error: (...args) => runtimeErrors.push(args),
    },
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `Unexpected fixture import ${name}`);
      return imports[name];
    },
    async fetch(url) {
      assert.ok(signed.has(url), `Fixture blocked outbound request to ${url}`);
      const bytes = objects.get(signed.get(url));
      if (!bytes) return new Response(null, { status: 404 });
      return new Response(bytes, { headers: { 'Content-Length': String(bytes.byteLength) } });
    },
  });
  return {
    rpcCalls, objects, objectOperations, runtimeErrors, runtimeWarnings, receipts,
    get moderationCalls() { return moderationCalls; },
    get publicationCount() { return publicationCount; },
    setPairEligible(value) { eligiblePair = value; },
    async seedViewOnce(part) {
      await service.rpc('rpc_finalize_chat_attachment_v3', {
        p_sender_id: sender, p_receiver_id: receiver, p_client_message_id: clientMessageId,
        p_attachment_id: part.attachmentId, p_attachment_type: 'image',
        p_bucket_id: 'chat-media', p_storage_path: part.storagePath, p_mime_type: part.mimeType,
        p_is_view_once: true, p_validation_details: { ciphertext_verified: true },
        p_request_payload: { receiverId: receiver, clientMessageId, isViewOnce: true },
      });
    },
    stage(part, bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array(12).fill(1)])) {
      objects.set(`${part.bucketId}/${part.storagePath}`, bytes);
      if (part.previewStoragePath) objects.set(`${part.bucketId}/${part.previewStoragePath}`, bytes.slice());
    },
    async invoke(body) {
      const response = await handler(new Request('https://edge.fixture.invalid/finalize', {
        method: 'POST', headers: { Authorization: 'Bearer fixture-user' }, body: JSON.stringify(body),
      }));
      return { status: response.status, body: await response.json() };
    },
  };
}

test('1.2 singleton requires preflight and publishes an exact-byte original and preview', async () => {
  const media = fixture();
  const part = photo(stagingBucket);
  media.stage(part);
  const beforePreflight = await media.invoke(batch([part]));
  assert.equal(beforePreflight.body.error, 'image_moderation_receipt_required');
  assert.equal(media.publicationCount, 0);
  const approved = await media.invoke(preflight([part]));
  assert.equal(approved.status, 200, JSON.stringify([approved, media.runtimeErrors]));
  assert.equal(approved.body.approved, true);
  assert.equal(approved.body.attachmentCount, 1);
  assert.equal(media.receipts.length, 2);
  assert.equal(media.publicationCount, 0);
  const published = await media.invoke(batch([part]));
  assert.equal(published.status, 200, JSON.stringify([published, media.runtimeErrors]));
  assert.equal(published.body.message.id, canonicalMessageId);
  assert.equal(published.body.message.recipient_delivered_at, null);
  assert.equal(media.publicationCount, 1);
  const final = published.body.message.media_items[0];
  assert.equal(final.bucketId, 'chat-media');
  assert.ok(media.objects.has(`chat-media/${final.storagePath}`));
  assert.ok(media.objects.has(`chat-media/${final.previewStoragePath}`));
  assert.equal(media.objects.has(`${stagingBucket}/${part.storagePath}`), false);
});

test('moderation hold failures log only safe stage codes and remain retryable', async () => {
  const media = fixture({ failQuarantineUpload: true });
  const part = photo(stagingBucket);
  media.stage(part);

  const response = await media.invoke(preflight([part]));

  assert.equal(response.status, 503);
  assert.equal(response.body.error, 'image_moderation_unavailable');
  assert.equal(response.body.retryable, true);
  assert.equal(media.runtimeWarnings.length, 1);
  assert.equal(media.runtimeWarnings[0][0], '[chat-attachment-finalize] image-hold-failed');
  assert.deepEqual(
    JSON.parse(JSON.stringify(media.runtimeWarnings[0][1])),
    { failures: [
      { stage: 'content_moderation', code: 'image_hold_upload_failed' },
      { stage: 'preview_moderation', code: 'image_hold_upload_failed' },
    ] },
  );
  const logged = JSON.stringify(media.runtimeWarnings);
  assert.doesNotMatch(logged, /sensitive_fixture_storage_error/);
  assert.doesNotMatch(logged, new RegExp(sender));
  assert.doesNotMatch(logged, new RegExp(clientMessageId));
});

test('unversioned single-photo request still receives a canonical message envelope', async () => {
  const media = fixture();
  const part = photo('chat-media');
  media.stage(part);
  const published = await media.invoke({ ...part, receiverId: receiver, clientMessageId });
  assert.equal(published.status, 200, JSON.stringify([published, media.runtimeErrors]));
  assert.equal(published.body.message.id, canonicalMessageId);
  assert.equal(media.publicationCount, 1);
  assert.ok(media.moderationCalls > 0);
  assert.ok(media.rpcCalls.some(({ name }) => name === 'rpc_finalize_chat_attachment_v3'));
});

test('the 1.1.1 singleton batch shape preserves original and preview publication', async () => {
  const media = fixture();
  const part = photo('chat-media');
  media.stage(part);
  const published = await media.invoke(batch([part], false));
  assert.equal(published.status, 200, JSON.stringify([published, media.runtimeErrors]));
  assert.equal(published.body.message.id, canonicalMessageId);
  assert.equal(published.body.message.media_items[0].attachmentId, part.attachmentId);
  assert.ok(published.body.message.media_items[0].previewStoragePath);
  assert.ok(media.rpcCalls.some(({ name }) => name === 'rpc_finalize_chat_attachment_batch_v3'));
});

test('both wire versions publish one ordered album through the atomic album contract', async () => {
  for (const versioned of [false, true]) {
    const media = fixture();
    const parts = [photo(versioned ? stagingBucket : 'chat-media', 0), photo(versioned ? stagingBucket : 'chat-media', 1)];
    parts.forEach((part) => media.stage(part));
    if (versioned) assert.equal((await media.invoke(preflight(parts))).body.approved, true);
    const published = await media.invoke(batch(parts, versioned));
    assert.equal(published.status, 200, JSON.stringify([published, media.runtimeErrors]));
    assert.deepEqual(published.body.message.media_items.map((item) => item.attachmentId), parts.map((part) => part.attachmentId));
    assert.ok(media.rpcCalls.some(({ name }) => name === 'rpc_finalize_chat_media_album_v4'));
    assert.equal(media.publicationCount, 1);
  }
});

test('voice publishes through the existing batch contract with no photo preflight', async () => {
  const media = fixture();
  const part = {
    ...photo('voice-messages'), attachmentType: 'audio', mimeType: 'audio/mp4',
    originalName: 'fixture.m4a', previewStoragePath: null, durationMs: 700,
  };
  media.stage(part, new Uint8Array([0, 0, 0, 16, 102, 116, 121, 112, ...Array(8).fill(1)]));
  const published = await media.invoke(batch([part]));
  assert.equal(published.status, 200, JSON.stringify([published, media.runtimeErrors]));
  assert.equal(published.body.message.message_type, 'voice');
  assert.equal(media.moderationCalls, 0);
});

test('revoked pair cannot publish an image approved before its authorization changed', async () => {
  const media = fixture();
  const part = photo(stagingBucket);
  media.stage(part);
  assert.equal((await media.invoke(preflight([part]))).body.approved, true);
  media.setPairEligible(false);
  const revoked = await media.invoke(batch([part]));
  assert.equal(revoked.status, 403, JSON.stringify([revoked, media.runtimeErrors]));
  assert.equal(media.publicationCount, 0);
});

test('moderation rejection keeps the candidate message unpublished', async () => {
  const media = fixture({ moderationDecision: { ...allowed, decision: 'BLOCK', categories: ['synthetic_policy_result'] } });
  const part = photo(stagingBucket);
  media.stage(part);
  const response = await media.invoke(preflight([part]));
  assert.equal(response.status, 422, JSON.stringify([response, media.runtimeErrors]));
  assert.equal(response.body.error, 'image_content_not_allowed');
  assert.equal(media.publicationCount, 0);
  assert.equal(media.objects.has(`${stagingBucket}/${part.storagePath}`), false);
});

test('a retired publication request cannot forward a previously signed URL for moderation', async () => {
  const media = fixture({ holdRoute: ({ objectOperations }) => objectOperations.some(({ kind }) => kind === 'sign') });
  const part = photo('chat-media');
  media.stage(part);
  const response = await media.invoke({ ...part, receiverId: receiver, clientMessageId });
  assert.equal(response.status, 503);
  assert.equal(response.body.code, 'CHAT_RECOVERY_HOLD');
  assert.equal(media.moderationCalls, 0);
  assert.equal(media.publicationCount, 0);
  assert.ok(media.objects.has(`chat-media/${part.storagePath}`));
});

test('a retired publication cannot disclose a completed old-generation receipt or remove its staging bytes', async () => {
  const media = fixture({ holdRoute: ({ publicationCount }) => publicationCount > 0 });
  const part = photo(stagingBucket);
  media.stage(part);
  assert.equal((await media.invoke(preflight([part]))).status, 200);
  const response = await media.invoke(batch([part]));
  assert.equal(response.status, 503);
  assert.equal(response.body.code, 'CHAT_RECOVERY_HOLD');
  assert.equal(response.body.message, 'Chat is temporarily unavailable during recovery.');
  assert.equal(media.publicationCount, 1);
  assert.ok(media.objects.has(`${stagingBucket}/${part.storagePath}`));
  assert.equal((await media.invoke(batch([part]))).status, 503);
  assert.equal(media.publicationCount, 1);
});

test('maintenance keeps exact publication status readable while blocking writes and cleanup', async () => {
  const media = fixture({ maintenanceDecision: { held: true, revision: '1' } });
  const part = photo(stagingBucket);
  media.stage(part);
  const request = batch([part]);
  const denied = await media.invoke(request);
  assert.equal(denied.status, 503);
  assert.equal(denied.body.code, 'CHAT_MAINTENANCE_HELD');
  const status = await media.invoke({ ...request, mode: 'get_publication_outcome', isViewOnce: false });
  assert.equal(status.status, 200, JSON.stringify([status, media.runtimeErrors]));
  assert.equal(status.body.outcome, 'UNKNOWN');
  assert.equal(media.publicationCount, 0);
  assert.equal(media.moderationCalls, 0);
  assert.deepEqual(media.objectOperations, []);
  assert.ok(media.objects.has(`${stagingBucket}/${part.storagePath}`));
});

test('parallel preflight attempts use independent immutable inspection objects', async () => {
  const media = fixture();
  const part = photo(stagingBucket);
  media.stage(part);
  const responses = await Promise.all([media.invoke(preflight([part])), media.invoke(preflight([part]))]);
  assert.ok(responses.every((response) => response.status === 200 && response.body.approved === true));
  const holds = media.objectOperations.filter((operation) =>
    operation.kind === 'upload' && operation.bucket === 'moderation-quarantine');
  assert.equal(holds.length, 4);
  assert.equal(new Set(holds.map((hold) => hold.path)).size, holds.length);
  assert.equal(media.publicationCount, 0);
});

test('a lost atomic publication response leaves the committed photo and preview intact for retry', async () => {
  const media = fixture({ loseFirstResponse: true });
  const part = photo(stagingBucket);
  media.stage(part);
  assert.equal((await media.invoke(preflight([part]))).body.approved, true);
  await media.invoke(batch([part]));
  assert.equal(media.publicationCount, 1);
  const [original, preview] = media.rpcCalls
    .filter(({ name }) => name === 'rpc_service_register_approved_chat_media')
    .map(({ args }) => args.p_object_path);
  assert.ok(media.objects.has(`chat-media/${original}`));
  assert.ok(media.objects.has(`chat-media/${preview}`));
  const retry = await media.invoke(batch([part]));
  assert.equal(retry.status, 200, JSON.stringify([retry, media.runtimeErrors]));
  assert.equal(retry.body.message.id, canonicalMessageId);
  const final = retry.body.message.media_items[0];
  assert.ok(media.objects.has(`chat-media/${final.storagePath}`));
  assert.ok(media.objects.has(`chat-media/${final.previewStoragePath}`));
  assert.equal(media.publicationCount, 1);
});

test('duplicate 1.2 preflight and finalization recover the same message after staging cleanup', async () => {
  const media = fixture();
  const part = photo(stagingBucket);
  media.stage(part);
  assert.equal((await media.invoke(preflight([part]))).body.approved, true);
  const first = await media.invoke(batch([part]));
  assert.equal(first.body.message.id, canonicalMessageId, JSON.stringify([first, media.runtimeErrors]));
  assert.equal(media.objects.has(`${stagingBucket}/${part.storagePath}`), false);
  const priorModeration = media.moderationCalls;
  const approved = await media.invoke(preflight([part]));
  assert.equal(approved.body.approved, true, JSON.stringify([approved, media.runtimeErrors]));
  const retry = await media.invoke(batch([part]));
  assert.equal(retry.body.message.id, canonicalMessageId, JSON.stringify([retry, media.runtimeErrors]));
  assert.equal(media.moderationCalls, priorModeration);
  assert.equal(media.publicationCount, 1);
});

test('reconciliation declines another attachment identity for an already published message', async () => {
  const media = fixture();
  const original = photo(stagingBucket);
  media.stage(original);
  assert.equal((await media.invoke(preflight([original]))).body.approved, true);
  assert.equal((await media.invoke(batch([original]))).status, 200);
  const replacement = { ...photo(stagingBucket, 1), attachmentIndex: 0 };
  const replay = await media.invoke(batch([replacement]));
  assert.equal(replay.status, 409, JSON.stringify([replay, media.runtimeErrors]));
  assert.equal(replay.body.error, 'attachment_idempotency_conflict');
  assert.equal(replay.body.message, undefined);
  assert.equal(media.publicationCount, 1);
});

test('a late upload completion does not revive a cancelled album item', async () => {
  const media = fixture();
  const parts = [photo(stagingBucket, 0), photo(stagingBucket, 1)];
  parts.forEach((part) => media.stage(part));
  assert.equal((await media.invoke(preflight(parts))).body.approved, true);
  const cancelled = await media.invoke({
    receiverId: receiver, clientMessageId, mode: 'cancel_item', attachment: parts[1],
  });
  assert.equal(cancelled.status, 200, JSON.stringify([cancelled, media.runtimeErrors]));
  assert.equal(media.objects.has(`${stagingBucket}/${parts[1].storagePath}`), false);
  media.stage(parts[1]);
  const late = await media.invoke(batch(parts));
  assert.ok(late.status >= 400, JSON.stringify(late));
  assert.equal(media.publicationCount, 0);
});

test('expired publication authorization gives an explicit terminal result without a message', async () => {
  const media = fixture({ approvalExpired: true });
  const part = photo(stagingBucket);
  media.stage(part);
  assert.equal((await media.invoke(preflight([part]))).body.approved, true);
  const expired = await media.invoke(batch([part]));
  assert.equal(expired.body.error, 'attachment_upload_expired', JSON.stringify([expired, media.runtimeErrors]));
  assert.equal(expired.body.retryable, false);
  assert.equal(media.publicationCount, 0);
});

test('legacy and 1.2 view-once image envelopes publish ciphertext without plaintext moderation', async () => {
  const nacl = require('tweetnacl');
  const senderKeys = nacl.box.keyPair();
  const recipientKeys = nacl.box.keyPair();
  const mediaKey = nacl.randomBytes(nacl.secretbox.keyLength);
  const keyNonce = nacl.randomBytes(nacl.box.nonceLength);
  const mediaNonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const b64 = (bytes) => Buffer.from(bytes).toString('base64');
  const part = { ...photo('chat-media'), previewStoragePath: null };
  const request = {
    ...part, receiverId: receiver, clientMessageId, isViewOnce: true,
    encryptedKeySender: b64(nacl.box(mediaKey, keyNonce, senderKeys.publicKey, senderKeys.secretKey)),
    encryptedKeyReceiver: b64(nacl.box(mediaKey, keyNonce, recipientKeys.publicKey, senderKeys.secretKey)),
    encryptedKeyNonce: b64(keyNonce), encryptedMediaNonce: b64(mediaNonce),
    encryptedMediaAlg: 'nacl-secretbox', senderPublicKey: b64(senderKeys.publicKey),
    viewOncePolicyVersion: 'secure-view-once-v1', viewOnceSenderPolicyAttested: true,
  };
  const bytes = nacl.secretbox(new Uint8Array(64).fill(1), mediaNonce, mediaKey);
  for (const contractVersion of [undefined, '1.2.0']) {
    const media = fixture();
    media.stage(part, bytes);
    const response = await media.invoke({ ...request, mimeType: ' IMAGE/JPEG ', contractVersion });
    assert.equal(response.status, 200, JSON.stringify([response, media.runtimeErrors]));
    assert.equal(media.publicationCount, 1);
    assert.equal(media.moderationCalls, 0);
  }

  for (const invalid of [
    { encryptedKeySender: 'invalid' }, { encryptedKeyReceiver: '' },
    { encryptedKeyNonce: b64(new Uint8Array(23)) }, { encryptedMediaNonce: null },
    { encryptedMediaAlg: 'unknown' }, { senderPublicKey: b64(new Uint8Array(31)) },
    { mimeType: 'image/heic' },
  ]) {
    const media = fixture();
    media.stage(part, bytes);
    const response = await media.invoke({ ...request, ...invalid });
    assert.equal(response.status, 400, JSON.stringify([invalid, response, media.runtimeErrors]));
    assert.equal(response.body.error, 'invalid_view_once_image_envelope');
    assert.equal(media.publicationCount, 0);
    assert.equal(media.moderationCalls, 0);
    assert.ok(media.objectOperations.every(({ kind }) => kind !== 'sign' && kind !== 'upload'));
  }

  const unattested = fixture();
  unattested.stage(part, bytes);
  const policyResponse = await unattested.invoke({
    ...request,
    contractVersion: '1.2.0',
    viewOnceSenderPolicyAttested: false,
  });
  assert.equal(policyResponse.status, 422, JSON.stringify([policyResponse, unattested.runtimeErrors]));
  assert.equal(policyResponse.body.error, 'secure_view_once_policy_attestation_required');
  assert.equal(unattested.publicationCount, 0);
  assert.equal(unattested.moderationCalls, 0);
});

test('the app encryption implementation publishes ciphertext without exposing plaintext to the finalizer', async () => {
  const nacl = require('tweetnacl');
  const { encodeBase64 } = require('tweetnacl-util');
  const filename = require.resolve('../lib/e2ee.ts');
  const cryptoModule = new Module(filename, module);
  cryptoModule.filename = filename;
  cryptoModule.paths = module.paths;
  const standardRequire = cryptoModule.require.bind(cryptoModule);
  cryptoModule.require = (id) => id === 'expo-crypto'
    ? { getRandomBytes: (size) => new Uint8Array(randomBytes(size)) }
    : id === 'expo-secure-store' ? {} : standardRequire(id);
  cryptoModule._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename);
  const { encryptMediaBytes, decryptMediaBytes } = cryptoModule.exports;
  const { prepareDurableViewOnceAttachment } = require('../lib/chat/attachments/view-once-send-service.ts');
  const senderKeys = nacl.box.keyPair();
  const recipientKeys = nacl.box.keyPair();
  const original = new Uint8Array([255, 216, 255, ...Array(61).fill(1)]);
  const plaintext = original.slice();
  let staged;
  const prepared = await prepareDurableViewOnceAttachment({
    kind: 'image', uri: 'file://photo.jpg', fileName: 'photo.jpg', contentType: 'image/jpeg',
    receiverPublicKey: encodeBase64(recipientKeys.publicKey), imageLimitBytes: 100, videoLimitBytes: 100,
    getFileSize: async () => plaintext.length,
    readBytes: async () => plaintext,
    encrypt: ({ plainBytes, receiverPublicKey }) => encryptMediaBytes({
      plainBytes, senderKeypair: senderKeys, receiverPublicKeyB64: receiverPublicKey,
    }),
    persistCiphertext: async ({ bytes, fileName }) => {
      assert.equal(fileName, 'photo.jpg.enc');
      staged = new Uint8Array(bytes);
      return 'file://cipher/photo.jpg.enc';
    },
  });
  assert.deepEqual(plaintext, new Uint8Array(original.length));
  assert.notDeepEqual(staged.subarray(0, original.length), original);
  assert.deepEqual(await decryptMediaBytes({
    cipherBytes: staged, mediaNonceB64: prepared.mediaNonceB64, keyNonceB64: prepared.keyNonceB64,
    encryptedKeyB64: prepared.encryptedKeyReceiverB64,
    senderPublicKeyB64: encodeBase64(senderKeys.publicKey), receiverSecretKeyB64: encodeBase64(recipientKeys.secretKey),
  }), original);

  const part = { ...photo('chat-media'), previewStoragePath: null };
  const media = fixture();
  // Models the upload transport at its boundary; no network is available in this fixture.
  media.stage(part, staged);
  assert.deepEqual(media.objects.get(`chat-media/${part.storagePath}`), staged);
  const response = await media.invoke({
    ...part, receiverId: receiver, clientMessageId, isViewOnce: true, contractVersion: '1.2.0',
    encryptedKeySender: prepared.encryptedKeySenderB64, encryptedKeyReceiver: prepared.encryptedKeyReceiverB64,
    encryptedKeyNonce: prepared.keyNonceB64, encryptedMediaNonce: prepared.mediaNonceB64,
    encryptedMediaAlg: 'nacl-secretbox', senderPublicKey: encodeBase64(senderKeys.publicKey),
    viewOncePolicyVersion: 'secure-view-once-v1', viewOnceSenderPolicyAttested: true,
    byteSize: prepared.encryptedByteSize,
  });
  assert.equal(response.status, 200, JSON.stringify([response, media.runtimeErrors]));
  assert.equal(media.publicationCount, 1);
  assert.equal(media.moderationCalls, 0);
});

test('view-once lost publication response only replays the exact completed message identity', async () => {
  const media = fixture({ loseFirstResponse: true });
  const part = { ...photo('chat-media'), previewStoragePath: null };
  // Seed a committed publication whose simulated database response was lost.
  // This does not claim the current moderation gate can create a new publication.
  await media.seedViewOnce(part);
  assert.equal(media.publicationCount, 1);
  const retry = await media.invoke({ ...part, receiverId: receiver, clientMessageId, isViewOnce: true });
  assert.equal(retry.status, 200, JSON.stringify([retry, media.runtimeErrors]));
  assert.equal(retry.body.message.id, canonicalMessageId);
  assert.equal(retry.body.idempotent, true);
  const different = await media.invoke({ ...photo('chat-media', 1), attachmentIndex: 0,
    receiverId: receiver, clientMessageId, isViewOnce: true });
  assert.equal(different.status, 409, JSON.stringify([different, media.runtimeErrors]));
  assert.equal(different.body.error, 'attachment_idempotency_conflict');
  assert.equal(media.publicationCount, 1);
  assert.equal(media.moderationCalls, 0);
  assert.deepEqual(media.objectOperations, []);
});

test('view-once replay returns existing encrypted message metadata without issuing a consume URL', async () => {
  const media = fixture();
  const part = photo('view-once-moderation');
  await media.seedViewOnce(part);
  const replay = await media.invoke({
    mode: 'finalize_view_once_plaintext', receiverId: receiver, clientMessageId,
    attachmentId: part.attachmentId, mimeType: part.mimeType,
    stagingBucket: part.bucketId, stagingPath: part.storagePath,
  });
  assert.equal(replay.status, 200, JSON.stringify([replay, media.runtimeErrors]));
  assert.equal(replay.body.message.id, canonicalMessageId);
  assert.equal(replay.body.message.is_view_once, true);
  assert.equal(replay.body.signedUrl, undefined);
  assert.equal(media.moderationCalls, 0);
  assert.equal(media.publicationCount, 1);
});

test('plaintext view-once requests never read staging bytes or publish pending receipts', async () => {
  const part = photo('view-once-moderation');
  for (const [expiry, encryptedPath] of [
    ['2000-01-01T00:00:00Z', `${part.storagePath.slice(0, -14)}${'a'.repeat(64)}.jpg`],
    ['2099-01-01T00:00:00Z', part.storagePath.replace(/\.jpg$/, '-fixture.enc')],
  ]) {
    const media = fixture({
      pendingViewOnceReceipt: {
        sender_user_id: sender, receiver_user_id: receiver, client_message_id: clientMessageId,
        attachment_id: part.attachmentId, mime_type: part.mimeType,
        expires_at: expiry, encrypted_storage_path: encryptedPath,
      },
    });
    const result = await media.invoke({
      mode: 'finalize_view_once_plaintext', receiverId: receiver, clientMessageId,
      attachmentId: part.attachmentId, mimeType: part.mimeType,
      stagingBucket: part.bucketId, stagingPath: part.storagePath,
    });
    assert.equal(result.status, 409, JSON.stringify([result, media.runtimeErrors]));
    assert.equal(result.body.error, 'view_once_plaintext_disabled');
    assert.equal(result.body.message, undefined);
    assert.equal(media.publicationCount, 0);
    assert.deepEqual(media.objectOperations, []);
  }
  const fresh = fixture();
  fresh.stage(part);
  const result = await fresh.invoke({
    mode: 'finalize_view_once_plaintext', receiverId: receiver, clientMessageId,
    attachmentId: part.attachmentId, mimeType: part.mimeType,
    stagingBucket: part.bucketId, stagingPath: part.storagePath,
  });
  assert.equal(result.status, 409);
  assert.equal(result.body.error, 'view_once_plaintext_disabled');
  assert.deepEqual(fresh.objectOperations, []);
  assert.equal(fresh.moderationCalls, 0);
  assert.equal(fresh.publicationCount, 0);
});

test('retained v35 accepts the legacy wire shape and rejects the newer preflight vocabulary',
  { skip: existsSync(retainedV35Path) ? false : 'retained production source is not part of the candidate snapshot' }, async () => {
    const media = fixture({ sourcePath: retainedV35Path });
    const part = photo('chat-media');
    media.stage(part);
    const legacy = await media.invoke({ ...part, receiverId: receiver, clientMessageId });
    assert.equal(legacy.status, 200, JSON.stringify([legacy, media.runtimeErrors]));
    assert.equal(legacy.body.message.id, canonicalMessageId);
    const modern = await media.invoke(preflight([photo(stagingBucket)]));
    assert.equal(modern.status, 400, JSON.stringify(modern));
    assert.equal(modern.body.error, 'invalid_attachment_request');
    const candidatePublication = await media.invoke(batch([photo(stagingBucket)]));
    assert.equal(candidatePublication.status, 400);
    assert.equal(candidatePublication.body.error, 'invalid_attachment_batch_item');
  });
