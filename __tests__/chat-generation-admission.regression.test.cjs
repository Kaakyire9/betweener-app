const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const alice = 'a0120000-0000-4000-8000-000000000001';
const bob = 'a0120000-0000-4000-8000-000000000002';
const initial = { generationId: 'a0120000-0000-4000-8000-000000000003', targetId: 'a0120000-0000-4000-8000-000000000004' };
const restored = { generationId: 'a0120000-0000-4000-8000-000000000005', targetId: 'a0120000-0000-4000-8000-000000000006' };
const normal = { ...initial, state: 'normal', recoveryRequired: false };
const recovery = { ...restored, state: 'recovery_required', recoveryRequired: true };
const withData = (data) => ({ data, error: null });
const plain = (value) => JSON.parse(JSON.stringify(value));
const empty = { active: null, observed: null, phase: 'RECOVERY_BLOCKED', persisted: false, cursor: '0:0' };

const compile = (file) => ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const admissionCode = compile('lib/chat/sync/chat-generation-admission.ts');
const dispatchCode = compile('lib/chat/outbox/chat-outbox-dispatch.ts');
const historicalCode = compile('lib/chat/sync/chat-historical-recovery.ts');

function fixture(saved = new Map(), liveScenario) {
  const ownerListeners = new Set();
  let session;
  let response = () => withData(normal);
  let beforeGet = () => {};
  let beforeCommit = () => {};
  const requests = [];
  const owner = {
    snapshot: () => session,
    subscribe(listener) {
      ownerListeners.add(listener);
      return () => ownerListeners.delete(listener);
    },
    accessToken(expected) {
      assert.equal(expected, session);
      return 'synthetic-active-session';
    },
  };
  const repository = {
    async getRecoveredFeed() { return liveScenario?.feed ?? null; },
    async beginRecoveredFeedRenewal(ownerId, feed, assertActive) {
      assertActive();
      assert.equal(ownerId, alice);
      assert.equal(feed, liveScenario.feed);
      saved.set(ownerId, { ...saved.get(ownerId), phase: 'RECOVERY_BLOCKED' });
      return true;
    },
    async getHistoricalRecoveryCheckpoint() { return liveScenario?.history ?? null; },
    async getChatRecoveryLiveCheckpoint() { return liveScenario.checkpoint ?? null; },
    async stageChatRecoveryLivePage(ownerId, history, expected, checkpoint, entries, assertActive) {
      assert.equal(ownerId, alice);
      assert.equal(history.proof, liveScenario.history.proof);
      assert.deepEqual(plain(expected), liveScenario.checkpoint ?? null);
      assert.ok(entries.length);
      assertActive();
      liveScenario.checkpoint = { ...plain(checkpoint), idleCursor: null };
      return true;
    },
    async recordChatRecoveryLiveIdle(ownerId, history, expected, idleCursor, assertActive) {
      assert.equal(ownerId, alice);
      assert.equal(history.proof, liveScenario.history.proof);
      assert.deepEqual(plain(expected), liveScenario.checkpoint ?? null);
      assertActive();
      liveScenario.checkpoint = { ...expected, idleCursor };
      return true;
    },
    async getMutationGenerationState(ownerId) {
      beforeGet();
      return saved.get(ownerId) ?? empty;
    },
    async recordMutationGenerationState(ownerId, expected, next, assertActive) {
      await beforeCommit();
      assertActive();
      if ((saved.get(ownerId) ?? empty) !== expected) return false;
      saved.set(ownerId, plain({ ...next, persisted: true, cursor: expected.active ? expected.cursor : '0:0' }));
      return true;
    },
  };
  function load(code, imports) {
    const exports = {};
    runInNewContext(code, {
      exports, require: (name) => {
        assert.ok(Object.hasOwn(imports, name), name);
        return imports[name];
      },
      AbortController, setTimeout, clearTimeout,
    });
    return exports;
  }
  const auth = { getApplicationChatSession: () => ({ owner }) };
  const admission = load(admissionCode, {
    '@/lib/auth/application-chat-owner': auth,
    '@/lib/chat/local/chat-db': { ChatRepository: repository },
    './chat-historical-recovery': load(historicalCode, {
      '@/lib/chat/local/chat-repository': { ChatRepository: repository },
    }),
  });
  const dispatch = load(dispatchCode, {
    '@/lib/auth/application-chat-owner': auth,
    '@/lib/chat/sync/chat-generation-admission': admission,
    '@/lib/supabase': {
      createSessionBoundDataClient: (token) => ({
        rpc(name, args) {
          token();
          requests.push(name);
          if (name === 'rpc_chat_recovery_renew') return { abortSignal: () => liveScenario.renew(args) };
          if (name === 'rpc_chat_recovery_live_step') return { abortSignal: () => liveScenario.respond(args) };
          if (name === 'rpc_chat_mutation_page_v2') return { abortSignal: () => liveScenario.ordinary(args) };
          if (name === 'rpc_chat_recovery_step') return { abortSignal: () => ({ error: { code: 'PGRST202' } }) };
          assert.equal(name, 'rpc_chat_recovery_generation');
          return { abortSignal: () => response() };
        },
      }),
    },
  });
  return {
    admission, dispatch, requests, saved,
    signIn(userId, generation) {
      session = userId ? { userId, generation } : null;
      ownerListeners.forEach((listener) => listener());
    },
    respond(probe) { response = probe; },
    beforeGet(task) { beforeGet = task; },
    beforeCommit(task) { beforeCommit = task; },
    verify(userId = alice) {
      const probe = dispatch.beginChatGenerationProbe(userId);
      assert.ok(probe);
      return admission.verifyOwnerChatGeneration(probe, probe.assertActive);
    },
  };
}

test('a recovered restart verifies its signed v2 cursor and holds if the server retires the permit', async () => {
  const states = new Map([[alice, {
    active: restored, observed: restored, phase: 'RECOVERED', persisted: true, cursor: '0:0',
  }]]);
  const feed = { ...restored, permit: 'a0120000-0000-4000-8000-000000000071',
    cursor: 'synthetic-signed-v2', shareReadReceipts: false };
  const scenario = {
    feed,
    renew(args) {
      assert.equal(args.p_previous_permit, feed.permit);
      return withData({ ...restored, state: 'continue' });
    },
    ordinary(args) {
      assert.equal(args.p_permit, feed.permit);
      assert.equal(args.p_cursor, feed.cursor);
      return withData({ ...restored, events: [], entries: [], conversations: [], hasMore: false, nextCursor: feed.cursor });
    },
  };
  const f = fixture(states, scenario);
  f.signIn(alice, 'A1');
  f.respond(() => withData(recovery));
  assert.equal(f.admission.getRecoveredChatGeneration(alice), null);
  assert.deepEqual(plain(await f.verify()), restored);
  assert.deepEqual(f.requests, ['rpc_chat_recovery_generation', 'rpc_chat_recovery_renew', 'rpc_chat_mutation_page_v2']);
  const dispatch = f.dispatch.beginChatOutboxDispatch(alice);
  assert.equal(dispatch.isCurrent(), true);
  assert.equal(f.admission.getRecoveredChatGeneration(alice).permit, feed.permit);
  f.signIn(null, null);
  assert.equal(dispatch.isCurrent(), false);
  f.signIn(alice, 'A2');
  scenario.ordinary = () => ({ error: { code: '42501' } });
  await assert.rejects(f.verify(), /chat_recovered_feed_request_failed/);
  assert.equal(f.admission.getRecoveredChatGeneration(alice), null);
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
  assert.equal(states.get(alice).phase, 'RECOVERED');
});

test('expired owner evidence and a wrong generation renewal response never resume v2', async () => {
  const saved = new Map([[alice, {
    active: restored, observed: restored, phase: 'RECOVERED', persisted: true, cursor: '0:0',
  }]]);
  const scenario = { feed: { ...restored, permit: 'a0120000-0000-4000-8000-000000000071', cursor: 'signed' },
    renew: () => withData({ ...restored, state: 'reattestation_required' }) };
  const f = fixture(saved, scenario);
  f.signIn(alice, 'A1');
  f.respond(() => withData(recovery));
  assert.equal(await f.verify(), null);
  scenario.renew = () => withData({ ...initial, state: 'reconcile' });
  assert.equal(await f.verify(), null);
  assert.equal(saved.get(alice).phase, 'RECOVERED');
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
  assert.equal(f.requests.includes('rpc_chat_mutation_page_v2'), false);
});

test('fresh owner evidence requires a held manifest walk and cannot reuse its prior v2 cursor', async () => {
  const saved = new Map([[alice, {
    active: restored, observed: restored, phase: 'RECOVERED', persisted: true, cursor: '0:0',
  }]]);
  const scenario = { feed: { ...restored, permit: 'a0120000-0000-4000-8000-000000000071', cursor: 'signed' },
    renew: () => withData({ ...restored, state: 'reconcile' }) };
  const f = fixture(saved, scenario);
  f.signIn(alice, 'A2');
  f.respond(() => withData(recovery));
  assert.equal(await f.verify(), null);
  assert.equal(saved.get(alice).phase, 'RECOVERY_BLOCKED');
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
  assert.deepEqual(f.requests, ['rpc_chat_recovery_generation', 'rpc_chat_recovery_renew', 'rpc_chat_recovery_step']);
});

test('an account switch retires an in-flight renewal before it can change local state', async () => {
  const saved = new Map([[alice, {
    active: restored, observed: restored, phase: 'RECOVERED', persisted: true, cursor: '0:0',
  }]]);
  let resolve;
  const renewal = new Promise(done => { resolve = done; });
  const scenario = { feed: { ...restored, permit: 'a0120000-0000-4000-8000-000000000071', cursor: 'signed' }, renew: () => renewal };
  const f = fixture(saved, scenario);
  f.signIn(alice, 'A2');
  f.respond(() => withData(recovery));
  const pending = f.verify();
  for (let step = 0; step < 40 && !f.requests.includes('rpc_chat_recovery_renew'); step++) await new Promise(setImmediate);
  assert.ok(f.requests.includes('rpc_chat_recovery_renew'));
  f.signIn(bob, 'B1');
  resolve(withData({ ...restored, state: 'reconcile' }));
  await assert.rejects(pending, /chat_generation_scope_retired/);
  assert.equal(saved.get(alice).phase, 'RECOVERED');
  assert.equal(saved.has(bob), false);
});

test('an authenticated normal generation negotiates once and fences dispatch until verified', async () => {
  const f = fixture();
  f.signIn(alice, 'A1');
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
  assert.deepEqual(plain(await f.verify()), initial);
  const dispatch = f.dispatch.beginChatOutboxDispatch(alice);
  assert.equal(dispatch.isCurrent(), true);
  assert.deepEqual(plain(await f.verify()), initial);
  assert.equal(dispatch.isCurrent(), true);
  assert.deepEqual(f.saved.get(alice), { ...empty, active: initial, observed: initial, persisted: true, phase: 'NORMAL' });
  assert.equal(f.requests.length, 2);
});

test('a restore retires the active lease, preserves 13337:63, and stays held across restart', async () => {
  const saved = new Map([[alice, { ...empty, active: initial, observed: initial, persisted: true, phase: 'NORMAL', cursor: '13337:63' }]]);
  const f = fixture(saved);
  f.signIn(alice, 'A1');
  await f.verify();
  const stale = f.dispatch.beginChatOutboxDispatch(alice);
  f.respond(() => withData(recovery));
  f.beforeGet(() => assert.equal(stale.isCurrent(), false));
  assert.equal(await f.verify(), null);
  assert.deepEqual(saved.get(alice), {
    active: initial, observed: restored, persisted: true, phase: 'RECOVERY_BLOCKED', cursor: '13337:63',
  });
  assert.throws(stale.assertActive, /chat_generation_not_verified/);
  const restart = fixture(saved);
  restart.signIn(alice, 'A2');
  assert.equal(restart.dispatch.beginChatOutboxDispatch(alice), null);
  // An old normal response cannot clear a prior confirmed recovery hold.
  assert.equal(await restart.verify(), null);
  assert.equal(restart.dispatch.beginChatOutboxDispatch(alice), null);
  assert.equal(saved.get(alice).cursor, '13337:63');
});

test('same numeric cursor is never adopted across target identities even with the same generation UUID', async () => {
  const f = fixture(new Map([[alice, { ...empty, phase: 'NORMAL', active: initial, observed: initial, persisted: true, cursor: '13337:63' }]]));
  f.signIn(alice, 'A1');
  f.respond(() => withData({ ...normal, targetId: restored.targetId }));
  assert.equal(await f.verify(), null);
  assert.deepEqual(f.saved.get(alice).observed, { ...initial, targetId: restored.targetId });
  assert.equal(f.saved.get(alice).cursor, '13337:63');
});

test('a restored project cannot promote from private SQL page completion or a live event response', async () => {
  const f = fixture();
  f.signIn(alice, 'A1');
  f.respond(() => withData(recovery));
  assert.equal(await f.verify(), null);
  f.respond(() => withData({ generationId: restored.generationId, complete: true, hasMore: false,
    nextCursor: 'archive-fixture', resumeCursor: 'native-fixture', events: [
      { segment: '1', txid: '13337', eventId: '63' },
      { segment: '2', txid: '748', eventId: '64' },
    ] }));
  assert.equal(await f.verify(), null);
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
  assert.deepEqual(f.requests, ['rpc_chat_recovery_generation', 'rpc_chat_recovery_step', 'rpc_chat_recovery_generation']);
});

test('network, missing RPC, malformed response and server hold fail closed and a transient hold can revalidate', async () => {
  const f = fixture();
  f.signIn(alice, 'A1');
  await f.verify();
  const first = f.dispatch.beginChatOutboxDispatch(alice);
  for (const response of [
    () => Promise.reject(new Error('synthetic network failure')),
    () => ({ error: { code: 'PGRST202' } }),
    () => withData({ ...normal, recoveryRequired: true }),
    () => withData({ state: 'hold', recoveryRequired: true }),
    () => withData({ state: 'normal', recoveryRequired: false }),
  ]) {
    f.respond(response);
    assert.equal(await f.verify(), null);
    assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
  }
  f.respond(() => withData(normal));
  await f.verify();
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice).isCurrent(), true);
  assert.equal(first.isCurrent(), false);
});

test('A to B to A and logout retire asynchronous discovery before it can modify either owner', async () => {
  const f = fixture();
  f.signIn(alice, 'A1');
  let finish;
  f.respond(() => new Promise((resolve) => { finish = resolve; }));
  const pending = f.verify();
  f.signIn(bob, 'B1');
  f.respond(() => withData(normal));
  await f.verify(bob);
  f.signIn(alice, 'A2');
  finish(withData(recovery));
  await assert.rejects(pending, /AssertionError|scope_retired/);
  assert.equal(f.saved.has(alice), false);
  assert.deepEqual(f.saved.get(bob).active, initial);
  f.signIn(null);
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
  assert.equal(f.dispatch.beginChatOutboxDispatch(bob), null);
});

test('foreground revalidation invalidates in-flight work, even before the first durable checkpoint', async () => {
  const f = fixture();
  f.signIn(alice, 'A1');
  let finish;
  f.respond(() => new Promise((resolve) => { finish = resolve; }));
  const pending = f.verify();
  f.admission.suspendChatGenerationAdmission(alice);
  finish(withData(normal));
  await assert.rejects(pending, /scope_retired/);
  assert.equal(f.saved.has(alice), false);
  f.respond(() => withData(normal));
  await f.verify();
  const before = f.dispatch.beginChatOutboxDispatch(alice);
  f.admission.suspendChatGenerationAdmission(alice);
  assert.equal(before.isCurrent(), false);
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
  await f.verify();
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice).isCurrent(), true);
  assert.equal(before.isCurrent(), false);
});

test('generation cannot admit before the durable checkpoint commits or after logout races a write', async () => {
  const f = fixture();
  f.signIn(alice, 'A1');
  let resumeWrite;
  let beginWrite;
  const started = new Promise((resolve) => { beginWrite = resolve; });
  f.beforeCommit(() => new Promise((resume) => { resumeWrite = resume; beginWrite(); }));
  const pending = f.verify();
  await started;
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
  f.signIn(null);
  resumeWrite();
  await assert.rejects(pending, /AssertionError|scope_retired/);
  assert.equal(f.saved.has(alice), false);
});

test('the healthy feed must verify before admission even after valid generation discovery', async () => {
  const f = fixture();
  f.signIn(alice, 'A1');
  const probe = f.dispatch.beginChatGenerationProbe(alice);
  await assert.rejects(f.admission.verifyOwnerChatGeneration(probe, probe.assertActive, async () => {
    assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
    throw new Error('synthetic missing v1 feed');
  }), /missing v1 feed/);
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
  assert.deepEqual(plain(await f.verify()), initial);
  assert.ok(f.dispatch.beginChatOutboxDispatch(alice));
});

const sqlResponse = process.env.CHAT_GENERATION_SQL_FIXTURE;
if (sqlResponse) test('admits exactly the healthy response produced by real synthetic PostgreSQL', async () => {
  const f = fixture();
  f.signIn(alice, 'A1');
  const fromPostgres = JSON.parse(readFileSync(sqlResponse, 'utf8'));
  f.respond(() => withData(fromPostgres));
  assert.deepEqual(plain(await f.verify()), {
    generationId: fromPostgres.generationId,
    targetId: fromPostgres.targetId,
  });
  assert.ok(f.dispatch.beginChatOutboxDispatch(alice));
});

const historicalProof = {
  ...restored, recoveryId: 'a0120000-0000-4000-8000-000000000010', proof: 'a0120000-0000-4000-8000-000000000011',
  stage: 'complete', pageIndex: 3, pageAck: null, resumeCursor: 'signed-catchup-boundary',
};
const oldOwner = () => new Map([[alice, { ...empty, active: initial, observed: initial,
  phase: 'NORMAL', persisted: true, cursor: '13337:63' }]]);
const liveId = 'a0120000-0000-4000-8000-000000000012';
const livePage = (pageIndex, eventId, pageAck) => ({
  ...restored, recoveryId: historicalProof.recoveryId, proof: historicalProof.proof, pageIndex, stage: 'live', pageAck,
  events: [{ segment: '3', txid: '749', eventId, kind: 'remove', peerId: null, messageId: liveId }],
  entries: [{ kind: 'remove', messageId: liveId }],
});
const liveAck = 'a0120000-0000-4000-8000-000000000013';
const laterAck = 'a0120000-0000-4000-8000-000000000014';
const idle = (pageIndex, checkpointCursor) => ({
  ...restored, recoveryId: historicalProof.recoveryId, proof: historicalProof.proof,
  pageIndex, stage: 'live_idle', checkpointCursor,
});

test('a proof starts authorized live catch-up, but no ordinary work is admitted when the live endpoint is unavailable', async () => {
  const scope = { history: historicalProof, respond: () => ({ error: { code: 'PGRST202' } }) };
  const f = fixture(oldOwner(), scope);
  f.signIn(alice, 'A1');
  f.respond(() => withData(recovery));
  assert.equal(await f.verify(), null);
  assert.deepEqual(f.requests, ['rpc_chat_recovery_generation', 'rpc_chat_recovery_live_step']);
  assert.equal(f.admission.getChatGenerationAdmission(alice).phase, 'RECOVERY_BLOCKED');
  assert.equal(f.dispatch.beginChatOutboxDispatch(alice), null);
  assert.equal(f.saved.get(alice).cursor, '13337:63');
  assert.equal(scope.checkpoint, undefined);
});

test('live ACK follows durable staging and a restarted client resumes the interrupted page without reopening Chat', async () => {
  const replay = { history: historicalProof, respond(args) {
    assert.equal(args.p_proof, historicalProof.proof);
    assert.equal(args.p_recovery_id, historicalProof.recoveryId);
    assert.equal(f.admission.getChatGenerationAdmission(alice).phase, 'LIVE_CATCHUP');
    if (args.p_ack === null) return withData(livePage(4, '64', liveAck));
    assert.equal(replay.checkpoint.pageAck, args.p_ack);
    return { error: { code: 'synthetic_disconnect' } };
  } };
  const f = fixture(oldOwner(), replay);
  f.signIn(alice, 'A1');
  f.respond(() => withData(recovery));
  assert.equal(await f.verify(), null);
  assert.equal(replay.checkpoint.pageIndex, 4);
  assert.equal(replay.checkpoint.pageAck, liveAck);
  assert.equal(f.saved.get(alice).cursor, '13337:63');

  const restarted = fixture(f.saved, replay);
  restarted.signIn(alice, 'A2');
  restarted.respond(() => withData(recovery));
  replay.respond = (args) => {
    if (args.p_ack === liveAck) return withData(livePage(5, '65', laterAck));
    assert.equal(args.p_ack, laterAck);
    assert.equal(replay.checkpoint.pageIndex, 5);
    return withData(idle(6, 'signed-new-checkpoint'));
  };
  assert.equal(await restarted.verify(), null);
  assert.equal(replay.checkpoint.idleCursor, 'signed-new-checkpoint');
  assert.equal(replay.checkpoint.pageAck, laterAck);
  assert.equal(restarted.saved.get(alice).cursor, '13337:63');
  assert.equal(restarted.dispatch.beginChatOutboxDispatch(alice), null);
});

test('a stale proof, duplicate/out-of-order live identities, and unrelated projections leave the cursor unchanged', async () => {
  for (const page of [
    { ...livePage(5, '65', laterAck), proof: liveAck },
    livePage(5, '64', laterAck),
    livePage(5, '63', laterAck),
    { ...livePage(5, '65', laterAck), entries: [{ kind: 'remove', messageId: bob }] },
    { ...livePage(5, '65', laterAck), events: [...livePage(5, '65', laterAck).events, ...livePage(5, '65', laterAck).events] },
  ]) {
    const checkpoint = { ...restored, recoveryId: historicalProof.recoveryId, proof: historicalProof.proof,
      pageIndex: 4, pageAck: liveAck, idleCursor: null, eventKeys: '3:749:64' };
    const scenario = { history: historicalProof, checkpoint, respond: () => withData(page) };
    const f = fixture(oldOwner(), scenario);
    f.signIn(alice, 'A1');
    f.respond(() => withData(recovery));
    assert.equal(await f.verify(), null);
    assert.equal(scenario.checkpoint, checkpoint);
    assert.equal(f.admission.getChatGenerationAdmission(alice).permitted, false);
    assert.equal(f.saved.get(alice).cursor, '13337:63');
  }
});

test('retired Auth scope cannot apply a live page after an account change', async () => {
  let finishRead;
  let startedRead;
  const reading = new Promise((resolve) => { startedRead = resolve; });
  const scenario = { history: historicalProof, respond: () => new Promise((resolve) => {
    finishRead = resolve;
    startedRead();
  }) };
  const f = fixture(oldOwner(), scenario);
  f.signIn(alice, 'A1');
  f.respond(() => withData(recovery));
  const active = f.verify();
  await reading;
  f.signIn(bob, 'B1');
  finishRead(withData(livePage(4, '64', liveAck)));
  await assert.rejects(active, /scope_retired/);
  assert.equal(scenario.checkpoint, undefined);
  assert.equal(f.saved.get(alice).cursor, '13337:63');
  assert.equal(f.saved.has(bob), false);
});
