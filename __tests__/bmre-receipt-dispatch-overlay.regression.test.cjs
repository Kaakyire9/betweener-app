/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { FILES, makeDispatchOverlay } = require('../scripts/lib/bmre-receipt-dispatch-overlay.cjs');

const source = path.resolve(__dirname, '../.tmp/bmre-receipt-observation-1795697937642/source');
const originals = Object.fromEntries(Object.values(FILES).map((name) =>
  [name, fs.readFileSync(path.join(source, name), 'utf8').replace(/\r\n/g, '\n')]));
const overlay = makeDispatchOverlay(originals);

function fixture(changes = {}) {
  const state = { current: true, generation: 1, held: false, other: false, online: true, calls: 0, enqueues: 0, ...changes };
  const row = {
    owner_user_id: 'owner', thread_id: 'peer', local_message_id: 'fresh', id: 'fresh',
    status: 'queued', attempt_count: 0, error_code: null, recovery_quarantined: false,
    payload_json: JSON.stringify({ kind: 'chat_text_send', senderId: 'owner', receiverId: 'peer',
      clientMessageId: 'fresh', guardedDeliveryState: 'never_claimed', messageType: 'text', text: 'x' }),
    ...changes.row,
  };
  const file = overlay[FILES.outbox];
  const prefix = file.slice(file.indexOf('// Ephemeral, one-attempt-only permission.'), file.indexOf('export const ChatOutboxService = {'));
  const methodSource = file.slice(file.indexOf('  async enqueueDiagnosticFreshText('), file.indexOf('\n  async checkMedia', file.indexOf('  async enqueueDiagnosticFreshText(')));
  const start = file.indexOf('  async flushPending(ownerUserId:');
  const flush = file.slice(start, file.indexOf('\n  },\n};', start) + '\n  },'.length);
  // Tests of the experimental mechanism explicitly open the otherwise-hardcoded false gate.
  const testPrefix = changes.qualificationClosed ? prefix
    : prefix.replace('const diagnosticDispatchQualified: boolean = false;', 'const diagnosticDispatchQualified: boolean = true;');
  const transformed = ts.transpileModule(`${testPrefix}\nconst service = {\n${methodSource}\n${flush}\n}; globalThis.service = service;`, {
    fileName: 'diagnostic.ts', reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  assert.deepEqual(transformed.diagnostics.map((item) => ts.flattenDiagnosticMessageText(item.messageText, ' ')), []);
  const capturedGeneration = state.generation;
  const dispatch = changes.dispatch ?? { ownerUserId: 'owner', recovered: false,
    isCurrent: () => state.current && state.generation === capturedGeneration };
  const context = {
    __DEV__: changes.dev ?? true,
    process: { env: { EXPO_PUBLIC_STAGING_RECEIPT_DIAGNOSTIC: changes.flag ?? 'true',
      EXPO_PUBLIC_STAGING_RECEIPT_ONE_TEXT_ONLY: changes.one ?? 'true' } },
    hasStagingChatMaintenance: () => changes.stage ?? true,
    beginChatOutboxDispatch: () => dispatch,
    createChatClientMessageId: () => 'fresh',
    enqueueLocalTextMessage: async ({ message }) => {
      state.enqueues++;
      if (changes.alreadyExists) throw new Error('diagnostic_identity_already_exists');
      if (changes.enqueueError) throw new Error('enqueue_failed');
      return message;
    },
    outboxFlushGate: { run: (_owner, fn) => fn() },
    isOutboxNetworkAvailable: async () => state.online,
    ChatRepository: {
      getOutboxItem: async () => row,
      hasOtherDiagnosticOutboxWork: async () => state.other,
    },
    parseTextPayload: (item) => JSON.parse(item.payload_json),
    isStagingChatWriteHeld: async (_dispatch, opts) => {
      assert.equal(opts.allowMissingForText, true);
      return state.held;
    },
    sendTextOutboxItem: async (_dispatch, item) => {
      state.calls++; assert.equal(item.id, 'fresh');
      if (changes.lostResponse) throw new Error('response lost after unknown server outcome');
      return { sent: true };
    },
  };
  vm.runInNewContext(transformed.outputText, context);
  const arm = () => context.service.enqueueDiagnosticFreshText({ ownerUserId: 'owner', threadId: 'peer',
    message: { id: 'fresh', type: 'text', text: 'x' } }, () => state.current);
  return { state, dispatch, service: context.service, arm };
}

test('exact fresh text dispatches once and never auto-retries', async () => {
  const { state, arm, service } = fixture();
  await arm();
  assert.equal((await service.flushPending('owner')).sentCount, 1);
  assert.equal((await service.flushPending('owner')).attemptedCount, 0);
  await assert.rejects(arm(), /diagnostic_enqueue_not_eligible/);
  await service.flushPending('owner');
  assert.equal(state.calls, 1);
  assert.equal(state.enqueues, 1);
});

for (const [name, config] of Object.entries({
  production: { stage: false }, release: { dev: false }, noOptIn: { flag: 'false' }, noOneTextFlag: { one: 'false' },
  qualificationClosed: { qualificationClosed: true },
  pending: { other: true }, held: { held: true }, offline: { online: false },
  provider: { row: { payload_json: JSON.stringify({ kind: 'chat_text_send', messageType: 'provider_expression' }) } },
  sending: { row: { status: 'sending' } }, retried: { row: { attempt_count: 1 } },
  otherOwner: { row: { owner_user_id: 'other' } }, otherPeer: { row: { thread_id: 'other' } },
  otherId: { row: { id: 'old' } }, quarantined: { row: { recovery_quarantined: true } },
})) {
  test(`fails closed: ${name}`, async () => {
    const { state, arm, service } = fixture(config);
    if (['production', 'release', 'noOptIn', 'noOneTextFlag', 'qualificationClosed'].includes(name)) {
      await assert.rejects(arm(), /diagnostic_enqueue_not_eligible/);
      assert.equal(state.enqueues, 0);
    } else {
      await arm();
    }
    assert.equal((await service.flushPending('owner')).attemptedCount, 0);
    assert.equal(state.calls, 0);
  });
}

test('invalid text, stale scope and missing owner cannot create a local diagnostic row', async () => {
  for (const [config, message, scopeCurrent] of [
    [{}, { id: 'x', type: 'text', text: '   ' }, () => true],
    [{}, { id: 'x', type: 'image', text: 'x' }, () => true],
    [{}, { id: 'x', type: 'text', text: 'x' }, () => false],
    [{ dispatch: { ownerUserId: 'other', recovered: false, isCurrent: () => true } },
      { id: 'x', type: 'text', text: 'x' }, () => true],
  ]) {
    const { state, service } = fixture(config);
    await assert.rejects(service.enqueueDiagnosticFreshText({ ownerUserId: 'owner', threadId: 'peer', message }, scopeCurrent),
      /diagnostic_enqueue_not_eligible/);
    assert.equal(state.enqueues, 0);
    assert.equal(state.calls, 0);
  }
});

test('session expiry prevents dispatch and cannot be recovered by a second flush', async () => {
  const { state, arm, service } = fixture();
  await arm();
  state.current = false;
  await service.flushPending('owner');
  state.current = true;
  await service.flushPending('owner');
  assert.equal(state.calls, 0);
});

test('an A to B to A switch cannot revive the captured session generation', async () => {
  const { state, arm, service } = fixture();
  await arm();
  state.generation += 2;
  await service.flushPending('owner');
  assert.equal(state.calls, 0);
});

test('the retained actual session dispatch fences an A to B to A switch', async () => {
  const { createNativeSessionOwner } = require(path.join(source, 'lib/auth/native-session-owner.ts'));
  const auth = createNativeSessionOwner(() => 1_800_000_000_000, { recoverableSuspension: true });
  const a = '11111111-1111-4111-8111-111111111111';
  const b = '22222222-2222-4222-8222-222222222222';
  const session = (userId, sessionId) => ({ user: { id: userId }, access_token: `fixture.${
    Buffer.from(JSON.stringify({ sub: userId, session_id: sessionId, exp: 1_800_000_120 })).toString('base64url')}.sig` });
  auth.accept(session(a, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'));
  const sourceDispatch = fs.readFileSync(path.join(source, 'lib/chat/outbox/chat-outbox-dispatch.ts'), 'utf8');
  const js = ts.transpileModule(sourceDispatch, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const loaded = { exports: {} };
  const imports = {
    '@/lib/auth/application-chat-owner': { getApplicationChatSession: () => auth },
    '@/lib/supabase': { createSessionBoundDataClient() { throw Error('network is not used'); } },
    '@/lib/chat/sync/chat-generation-admission': { captureChatGenerationPermission: () => () => true,
      getRecoveredChatGeneration: () => null },
  };
  vm.runInNewContext(`(function(module,exports,require){${js}\n})`)(loaded, loaded.exports, (name) => imports[name]);
  const real = loaded.exports.beginChatOutboxDispatch(a);
  const { state, arm, service } = fixture({ dispatch: { ownerUserId: 'owner', recovered: real.recovered,
    isCurrent: real.isCurrent } });
  await arm();
  auth.accept(session(b, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'));
  auth.accept(session(a, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'));
  await service.flushPending('owner');
  assert.equal(state.calls, 0);
});

test('a lost response consumes the permission without an automatic resend', async () => {
  const { state, arm, service } = fixture({ lostResponse: true });
  await arm();
  await service.flushPending('owner');
  await service.flushPending('owner');
  assert.equal(state.calls, 1);
});

test('permission is lost on restart but the attempt limit is not durable across a new process', async () => {
  const first = fixture();
  await first.arm();
  // A new JS runtime cannot resume the permission captured by the old runtime.
  const restarted = fixture();
  await restarted.service.flushPending('owner');
  assert.equal(restarted.state.calls, 0);
  // However, restarting also resets the in-memory attempt-used bit. A new text
  // can be armed. A per-run durable claim is still needed for one attempt overall.
  await restarted.arm();
  await restarted.service.flushPending('owner');
  assert.equal(restarted.state.calls, 1);
});

test('other account cannot consume the armed operation', async () => {
  const { state, arm, service } = fixture();
  await arm();
  await service.flushPending('other');
  assert.equal(state.calls, 0);
  await service.flushPending('owner');
  assert.equal(state.calls, 1);
});

test('a reused identity or failed enqueue cannot arm the diagnostic', async () => {
  for (const config of [{ alreadyExists: true }, { enqueueError: true }]) {
    const { state, arm, service } = fixture(config);
    await assert.rejects(arm());
    await service.flushPending('owner');
    assert.equal(state.calls, 0);
  }
  assert.doesNotMatch(overlay[FILES.outbox], /armDiagnosticFreshText/);
});

test('the diagnostic ignores a caller-supplied old identity', async () => {
  const { state, service } = fixture();
  const committed = await service.enqueueDiagnosticFreshText({ ownerUserId: 'owner', threadId: 'peer',
    message: { id: 'old', clientMessageId: 'old', type: 'text', text: 'x' } }, () => true);
  assert.equal(committed.clientMessageId, 'fresh');
  assert.equal((await service.flushPending('owner')).sentCount, 1);
  assert.equal(state.calls, 1);
});

test('transformed files parse and repository requires transactional fresh insert', () => {
  for (const [name, value] of Object.entries(overlay)) {
    const result = ts.transpileModule(value, { fileName: name, reportDiagnostics: true,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } });
    assert.deepEqual(result.diagnostics, [], name);
  }
  assert.match(overlay[FILES.repository], /options\?\.requireNew && existing\.length/);
  assert.match(overlay[FILES.drafts], /\{ requireNew: true \}/);
  assert.doesNotMatch(overlay[FILES.outbox].slice(overlay[FILES.outbox].indexOf('  async flushPending(ownerUserId:')), /getPendingOutboxItems|purgeLegacyModerationRejectedItems/);
});
