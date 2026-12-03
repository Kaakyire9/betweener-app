const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');

// Reuse the finalizer compatibility wire without changing the archived R2
// fixture's registrations or the production handler loaded by this wire.
const harness = resolve('__tests__/chat-photo-finalizer-compatibility.regression.test.cjs');
function replaceOne(source, expected, replacement) {
  assert.equal(source.split(expected).length, 2, `Missing unique fixture seam ${expected}`);
  return source.replace(expected, replacement);
}

let source = readFileSync(harness, 'utf8');
source = replaceOne(source, "const test = require('node:test');", 'const test = () => {};');
source = replaceOne(source, '  pendingViewOnceReceipt = null,',
  '  pendingViewOnceReceipt = null,\n  terminalPublicationDenied = false,');
source = replaceOne(source, '  let eligiblePair = true;', '  let eligiblePair = true;\n  let caller = sender;');
source = replaceOne(source, '        async download(path) {', `        async download(path) {
          objectOperations.push({ kind: 'download', bucket, path });`);
source = replaceOne(source, '      if (message) return { data: [message] };', `      if (message) return { data: [message] };
      if (terminalPublicationDenied) return { error: { code: '23514', message: 'chat_media_terminal_denial' } };`);
source = replaceOne(source, '      let selected = rows[table];', `      if (table === outcomeTableFailure) {
        const error = { code: 'FIXTURE_SQL_UNAVAILABLE' };
        const failed = { select: () => failed, eq: () => failed, gt: () => failed,
          in: () => failed, maybeSingle: async () => ({ error }),
          then: (resolve, reject) => Promise.resolve({ error }).then(resolve, reject) };
        return failed;
      }
      let selected = rows[table];`);
source = replaceOne(source,
  "      if (name === 'rpc_service_record_content_moderation_event') return { error: null };", `
      if (name === 'rpc_service_record_content_moderation_event') {
        const alreadyRecorded = rows.content_moderation_events.some((event) =>
          event.actor_user_id === args.p_actor_user_id && event.content_type === args.p_content_type
          && event.client_content_id === args.p_client_content_id);
        if (!alreadyRecorded) rows.content_moderation_events.push({
          actor_user_id: args.p_actor_user_id, target_user_id: args.p_target_user_id,
          content_type: args.p_content_type, client_content_id: args.p_client_content_id,
          decision: args.p_decision, status: args.p_decision === 'REVIEW' ? 'PENDING_REVIEW' : 'AUTO_CLOSED',
          failure_reason: args.p_failure_reason, created_at: new Date().toISOString(),
        });
        return { error: null };
      }`);
source = replaceOne(source, '{ data: { user: { id: sender } } }', '{ data: { user: caller ? { id: caller } : null } }');
source = replaceOne(source, '    rpcCalls, objects, objectOperations, runtimeErrors, runtimeWarnings, receipts,', `
    rpcCalls, objects, objectOperations, runtimeErrors, runtimeWarnings, receipts, rows,
    setCaller(next) { caller = next; },`);

const { fixture, allowed, batch, preflight, photo, sender, receiver, canonicalMessageId, clientMessageId,
  stagingBucket, retainedV35Path } = compileFunction(`${source}\nreturn {
    fixture, allowed, batch, preflight, photo, sender, receiver, canonicalMessageId, clientMessageId,
    stagingBucket, retainedV35Path,
  };`, ['require'], { filename: harness })(createRequire(harness));

const other = 'e1000000-0000-4000-8000-000000000099';
const unknown = { status: 200, body: { outcome: 'UNKNOWN' } };
const pending = { status: 200, body: { outcome: 'PENDING' } };
const rejected = { status: 200, body: { outcome: 'TERMINALLY_REJECTED', reason: 'image_content_not_allowed' } };
const hourMs = 60 * 60 * 1000;
const recoveryWindowMs = 168 * hourMs;
const fixedRecoveryTime = Date.parse('2026-11-08T04:00:00.000Z');
const identity = (part) => ({
  attachmentId: part.attachmentId,
  attachmentType: part.attachmentType,
  bucketId: part.bucketId,
  storagePath: part.storagePath,
  mimeType: part.mimeType,
  previewStoragePath: part.previewStoragePath ?? null,
});
const lookup = (parts, overrides = {}) => ({
  contractVersion: '1.2.0', mode: 'get_publication_outcome', receiverId: receiver, clientMessageId, isViewOnce: false,
  attachments: parts.map(identity), ...overrides,
});

function captureEffects(media) {
  return {
    storage: media.objectOperations.length, provider: media.moderationCalls,
    publications: media.publicationCount, rpc: media.rpcCalls.length,
  };
}

function eventFor(part, overrides = {}) {
  return {
    actor_user_id: sender, target_user_id: receiver, content_type: 'chat_image',
    client_content_id: `${clientMessageId}:${part.attachmentId}`,
    decision: 'BLOCK', status: 'AUTO_CLOSED', failure_reason: null, created_at: new Date().toISOString(),
    categories: ['must_never_return'], storage_path: 'must_never_return', ...overrides,
  };
}

test('automatic photo denial recovers repeatedly after staging deletion without any execution side effects', async () => {
  const media = fixture({ moderationDecision: { ...allowed, decision: 'BLOCK', categories: ['must_never_return'] } });
  const part = photo(stagingBucket);
  media.stage(part);
  const first = await media.invoke(preflight([part]));
  assert.deepEqual([first.status, first.body.error], [422, 'image_content_not_allowed']);
  assert.equal(media.objects.size, 0);
  assert.equal(media.rows.content_moderation_events[0].status, 'AUTO_CLOSED');

  const effects = captureEffects(media);
  media.setPairEligible(false);
  assert.deepEqual(await media.invoke(lookup([part])), rejected);
  assert.deepEqual(await media.invoke(lookup([part])), rejected);
  assert.deepEqual(captureEffects(media), effects);
  assert.equal(media.rows.content_moderation_events.length, 1);
});

test('an exact refused identity cannot rescan or publish a delayed duplicate after staging cleanup', async () => {
  const media = fixture({ moderationDecision: { ...allowed, decision: 'BLOCK' } });
  const part = photo(stagingBucket);
  media.stage(part);
  assert.equal((await media.invoke(preflight([part]))).status, 422);
  const changedPhoto = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array(12).fill(2)]);
  media.stage(part, changedPhoto);
  const effects = captureEffects(media);
  const refusal = { status: 422, body: {
    error: 'image_content_not_allowed', stage: 'content_moderation', retryable: false,
  } };
  assert.deepEqual(await media.invoke(preflight([part])), refusal);
  assert.deepEqual(await media.invoke({ mode: 'moderate_image_item', contractVersion: '1.2.0',
    receiverId: receiver, clientMessageId, ...part }), refusal);
  assert.deepEqual(await media.invoke(batch([part])), refusal);
  assert.equal(media.objectOperations.length, effects.storage);
  assert.equal(media.moderationCalls, effects.provider);
  assert.equal(media.publicationCount, 0);
  assert.equal(media.rows.content_moderation_events.length, 1);
});

test('a transaction-side refusal is returned as the same terminal reason', async () => {
  for (const legacy of [false, true]) {
    const media = fixture({ terminalPublicationDenied: true });
    const part = photo(legacy ? 'chat-media' : stagingBucket);
    media.stage(part);
    if (!legacy) assert.equal((await media.invoke(preflight([part]))).status, 200);
    const request = legacy ? { mode: 'finalize_single', receiverId: receiver, clientMessageId, ...part } : batch([part]);
    const result = await media.invoke(request);
    assert.deepEqual(result, { status: 422, body: {
      error: 'image_content_not_allowed', stage: 'content_moderation', retryable: false,
    } });
    assert.equal(media.publicationCount, 0);
  }
});

test('outcome claims cannot expose another account, recipient, client operation or attachment', async () => {
  const media = fixture();
  const part = photo(stagingBucket);
  media.rows.content_moderation_events.push(eventFor(part));
  const effects = captureEffects(media);
  assert.deepEqual(await media.invoke(lookup([part], { receiverId: other })), unknown);
  assert.deepEqual(await media.invoke(lookup([part], { clientMessageId: 'another-operation' })), unknown);
  assert.deepEqual(await media.invoke(lookup([photo(stagingBucket, 1)])), unknown);
  media.setCaller(other);
  assert.deepEqual(await media.invoke(lookup([part])), unknown);
  media.rows.content_moderation_events.push(eventFor(part, {
    actor_user_id: other, decision: 'REVIEW', status: 'PENDING_REVIEW',
  }));
  assert.deepEqual(await media.invoke(lookup([part])), pending);
  media.setCaller(sender);
  assert.deepEqual(await media.invoke(lookup([part])), rejected);
  media.setCaller(receiver);
  assert.deepEqual(await media.invoke(lookup([part], { receiverId: sender })), unknown);
  media.setCaller(null);
  assert.equal((await media.invoke(lookup([part]))).status, 401);
  assert.deepEqual(captureEffects(media), effects);
});

test('expired, technical-failure and allowed events cannot manufacture a rejection', async () => {
  const part = photo(stagingBucket);
  const alternatives = [
    { created_at: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString() },
    { failure_reason: 'provider_unavailable' },
    { decision: 'ALLOW' },
    { content_type: 'profile_image' },
  ];
  for (const override of alternatives) {
    const media = fixture();
    media.rows.content_moderation_events.push(eventFor(part, override));
    assert.deepEqual(await media.invoke(lookup([part])), unknown);
  }
});

test('reviewed terminal outcomes recover after the original record ages beyond the window', async () => {
  const part = photo(stagingBucket);
  const reviewedAt = new Date(fixedRecoveryTime - hourMs).toISOString();
  for (const recordAgeHours of [1, 120, 169]) {
    const media = fixture({ recoveryNow: () => fixedRecoveryTime });
    const review = eventFor(part, {
      decision: 'REVIEW', status: 'REJECTED', review_outcome: 'REJECT', reviewed_at: reviewedAt,
      created_at: new Date(fixedRecoveryTime - recordAgeHours * hourMs).toISOString(),
    });
    media.rows.content_moderation_events.push(review);
    assert.deepEqual(await media.invoke(lookup([part])), rejected);
    media.rows.content_moderation_events[0] = { ...review, terminal_decided_at: reviewedAt };
    assert.deepEqual(await media.invoke(lookup([part])), rejected);
    assert.deepEqual(captureEffects(media), { storage: 0, provider: 0, publications: 0, rpc: 0 });
  }
});

test('automated and reviewed outcomes use the same strict 168-hour deadline', async () => {
  const part = photo(stagingBucket);
  const cutoff = fixedRecoveryTime - recoveryWindowMs;
  for (const decision of ['BLOCK', 'REVIEW']) {
    for (const cutoffOffsetMs of [1, 0, -1]) {
      const media = fixture({ recoveryNow: () => fixedRecoveryTime });
      const decidedAt = new Date(cutoff + cutoffOffsetMs).toISOString();
      media.rows.content_moderation_events.push(eventFor(part, {
        decision, status: decision === 'BLOCK' ? 'AUTO_CLOSED' : 'REJECTED',
        created_at: new Date(cutoff - 2 * hourMs).toISOString(),
        terminal_decided_at: decidedAt,
      }));
      assert.deepEqual(await media.invoke(lookup([part])), cutoffOffsetMs > 0 ? rejected : unknown);
      assert.deepEqual(captureEffects(media), { storage: 0, provider: 0, publications: 0, rpc: 0 });
    }
  }
});

test('status checks ignore client timestamps and cannot extend the stored deadline', async () => {
  const part = photo(stagingBucket);
  const cutoff = fixedRecoveryTime - recoveryWindowMs;
  let now = fixedRecoveryTime - 1;
  const media = fixture({ recoveryNow: () => now });
  const terminal = eventFor(part, {
    created_at: new Date(cutoff).toISOString(), terminal_decided_at: '2026-11-01T13:00:00.000+09:00',
  });
  media.rows.content_moderation_events.push(terminal);
  const original = structuredClone(terminal);
  assert.deepEqual(await media.invoke(lookup([part])), rejected);
  assert.deepEqual(await media.invoke(lookup([part])), rejected);
  now = fixedRecoveryTime;
  const forged = new Date(now).toISOString();
  assert.deepEqual(await media.invoke(lookup([part], {
    created_at: forged, reviewed_at: forged, terminal_decided_at: forged,
  })), unknown);
  assert.deepEqual(media.rows.content_moderation_events, [original]);
  assert.deepEqual(captureEffects(media), { storage: 0, provider: 0, publications: 0, rpc: 0 });
});

test('legacy denial without reliable decision time stays unknown while resubmission is denied', async () => {
  const part = photo(stagingBucket);
  const submittedAt = new Date(fixedRecoveryTime - hourMs).toISOString();
  for (const evidence of [
    { review_outcome: 'REJECT', reviewed_at: null },
    { review_outcome: 'REJECT', reviewed_at: new Date(fixedRecoveryTime - 2 * hourMs).toISOString() },
    { review_outcome: 'APPROVE', reviewed_at: submittedAt },
  ]) {
    const media = fixture({ recoveryNow: () => fixedRecoveryTime });
    media.rows.content_moderation_events.push(eventFor(part, {
      decision: 'REVIEW', status: 'REJECTED', created_at: submittedAt, ...evidence,
    }));
    assert.deepEqual(await media.invoke(lookup([part])), unknown);
    assert.deepEqual(captureEffects(media), { storage: 0, provider: 0, publications: 0, rpc: 0 });
    const resubmission = await media.invoke(preflight([part]));
    assert.equal(resubmission.status, 422);
    assert.equal(resubmission.body.error, 'image_content_not_allowed');
    assert.equal(media.publicationCount, 0);
    assert.equal(media.moderationCalls, 0);
    assert.deepEqual(media.objectOperations, []);
  }
});

test('nonterminal events do not deny a legitimate new publication attempt', async () => {
  const part = photo(stagingBucket);
  for (const override of [
    { decision: 'ALLOW' },
    { decision: 'REVIEW', status: 'PENDING_REVIEW', failure_reason: 'provider_unavailable' },
  ]) {
    const media = fixture();
    media.rows.content_moderation_events.push(eventFor(part, override));
    media.stage(part);
    assert.equal((await media.invoke(preflight([part]))).status, 200);
    assert.equal((await media.invoke(batch([part]))).status, 200);
    assert.equal(media.publicationCount, 1);
  }
});

test('preview evidence affects its exact image and review can advance only through an authoritative record', async () => {
  const media = fixture();
  const parts = [photo(stagingBucket), photo(stagingBucket, 1)];
  const review = eventFor(parts[1], {
    client_content_id: `${clientMessageId}:${parts[1].attachmentId}-preview`,
    decision: 'REVIEW', status: 'PENDING_REVIEW',
  });
  media.rows.content_moderation_events.push(review);
  const effects = captureEffects(media);
  assert.deepEqual(await media.invoke(lookup(parts)), pending);
  assert.deepEqual(await media.invoke(lookup([parts[0]])), unknown);
  assert.deepEqual(await media.invoke(lookup([parts[1]], { isViewOnce: true })), unknown);
  review.status = 'APPROVED';
  assert.deepEqual(await media.invoke(lookup(parts)), unknown);
  review.status = 'REJECTED';
  review.review_outcome = 'REJECT';
  review.reviewed_at = new Date().toISOString();
  assert.deepEqual(await media.invoke(lookup(parts)), rejected);
  assert.deepEqual(captureEffects(media), effects);
});

test('only an exact published composition recovers canonical acceptance after response loss', async () => {
  const media = fixture({ loseFirstResponse: true });
  const parts = [photo(stagingBucket), photo(stagingBucket, 1)];
  parts.forEach((part) => media.stage(part));
  assert.equal((await media.invoke(preflight(parts))).status, 200);
  assert.notEqual((await media.invoke(batch(parts))).status, 200);
  assert.equal(media.publicationCount, 1);
  const effects = captureEffects(media);
  const accepted = { status: 200, body: { outcome: 'ACCEPTED', messageId: canonicalMessageId } };
  assert.deepEqual(await media.invoke(lookup(parts)), accepted);
  assert.deepEqual(await media.invoke(lookup(parts)), accepted);
  assert.deepEqual(await media.invoke(lookup(parts.toReversed())), unknown);
  assert.deepEqual(await media.invoke(lookup(parts.slice(0, 1))), unknown);
  assert.deepEqual(await media.invoke(lookup(parts, { receiverId: other })), unknown);
  assert.equal(media.rows.messages[0].recipient_delivered_at, null);
  assert.equal(media.rows.messages[0].recipient_read_at, null);
  assert.deepEqual(captureEffects(media), effects);
});

test('claimed work and unexpired view-once preparation provide exact pending evidence', async () => {
  const part = photo(stagingBucket);
  const media = fixture({ pendingViewOnceReceipt: {
    sender_user_id: sender, receiver_user_id: receiver, client_message_id: clientMessageId,
    attachment_id: part.attachmentId, mime_type: part.mimeType, finalized_at: null,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  } });
  const claim = {
    sender_id: sender, client_message_id: clientMessageId, status: 'claimed', request_payload: {
      ...identity(part), protocol: 'attachment-finalization-v2', mode: 'single', receiverId: receiver, clientMessageId,
    },
  };
  media.rows.chat_attachment_finalization_keys.push(claim);
  assert.deepEqual(await media.invoke(lookup([part])), pending);
  assert.deepEqual(await media.invoke(lookup([part], { isViewOnce: true })), pending);
  assert.deepEqual(await media.invoke(lookup([part], { receiverId: other, isViewOnce: true })), unknown);
  claim.status = 'abandoned';
  media.rows.view_once_moderation_receipts[0].expires_at = new Date(0).toISOString();
  assert.deepEqual(await media.invoke(lookup([part])), unknown);
  assert.deepEqual(await media.invoke(lookup([part], { isViewOnce: true })), unknown);
});

test('an exact approved image preflight can resume finalization without another provider decision', async () => {
  const media = fixture();
  const part = photo(stagingBucket);
  media.stage(part);
  assert.equal((await media.invoke(preflight([part]))).status, 200);
  assert.equal(media.receipts.length, 2);
  const providerCalls = media.moderationCalls;

  assert.deepEqual(await media.invoke(lookup([part])), {
    status: 200,
    body: { outcome: 'READY_TO_FINALIZE' },
  });
  assert.equal(media.moderationCalls, providerCalls);
  assert.equal(media.publicationCount, 0);

  const claim = {
    sender_id: sender,
    client_message_id: clientMessageId,
    status: 'claimed',
    request_payload: {
      protocol: 'attachment-finalization-v2',
      mode: 'batch',
      receiverId: receiver,
      clientMessageId,
      attachments: [identity(part)],
    },
  };
  media.rows.chat_attachment_finalization_keys.push(claim);
  assert.deepEqual(await media.invoke(lookup([part])), pending);

  claim.status = 'abandoned';
  media.stage(part, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array(12).fill(9)]));
  assert.deepEqual(await media.invoke(lookup([part])), unknown);
  assert.equal(media.moderationCalls, providerCalls);
  assert.equal(media.publicationCount, 0);
});

test('unavailable evidence is 503 and malformed lookup is rejected before any media access', async () => {
  const part = photo(stagingBucket);
  const media = fixture({ outcomeTableFailure: 'content_moderation_events' });
  assert.equal((await media.invoke(lookup([part]))).status, 503);
  assert.equal((await media.invoke(lookup([part, part]))).status, 400);
  assert.equal((await media.invoke(lookup([part], { contractVersion: undefined }))).status, 400);
  assert.equal((await media.invoke(lookup([part], { isViewOnce: 'false' }))).status, 400);
  assert.deepEqual(captureEffects(media), { storage: 0, provider: 0, publications: 0, rpc: 0 });
});

test('retained production v35 refuses the identity-only lookup without publication',
  { skip: existsSync(retainedV35Path) ? false : 'retained production source is not part of the candidate snapshot' }, async () => {
  const media = fixture({ sourcePath: retainedV35Path });
  const result = await media.invoke(lookup([photo(stagingBucket)]));
  assert.deepEqual(result, { status: 400, body: { error: 'invalid_attachment_request' } });
  assert.deepEqual(captureEffects(media), { storage: 0, provider: 0, publications: 0, rpc: 0 });
});
