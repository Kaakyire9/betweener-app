const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { createClient } = require('@supabase/supabase-js');

const compile = (source) => ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const load = (file, imports = {}, globals = {}) => {
  const module = { exports: {} };
  const source = compile(readFileSync(file, 'utf8'));
  vm.runInNewContext(`(function(module,exports,require){${source}\n})`, {
    setTimeout, clearTimeout, AbortController, Promise, Date, Math, ...globals,
  })(module, module.exports, (name) => {
    if (!(name in imports)) throw Error(`unexpected import: ${name}`);
    return imports[name];
  });
  return module.exports;
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (predicate) => {
  for (let i = 0; i < 250; i += 1) {
    if (predicate()) return;
    await delay(10);
  }
  throw Error('timed out waiting for fixture');
};

function fixture({ suspendAfterSdkToken = false, stopAfterSdkToken = false, suspendAtTransport = false, legacyScope = false } = {}) {
  const supabaseSource = readFileSync('lib/supabase.ts', 'utf8');
  const start = supabaseSource.indexOf('export const createSessionBoundDataClient =');
  const end = supabaseSource.indexOf('\n// -----------------------------', start);
  assert.ok(start >= 0 && end > start, 'actual session-bound client factory must be present');
  const factoryModule = { exports: {} };
  const factorySource = compile(supabaseSource.slice(start, end));
  let worker;
  let networkCalls = 0;
  let tokenLookups = 0;
  let releaseTransport;
  const pendingTransport = new Promise((resolve) => { releaseTransport = resolve; });
  const fetchWithTimeout = async () => {
    networkCalls += 1;
    if (suspendAtTransport) {
      worker.suspend();
      await pendingTransport;
    }
    return new Response(JSON.stringify({ kind: 'submitted', changed: 1 }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  };
  vm.runInNewContext(`(function(module,exports){${factorySource}\n})`, {
    createClient, Headers, fetchWithTimeout,
    SUPABASE_URL_FOR_CLIENT: 'https://example.invalid', SUPABASE_ANON_KEY_FOR_CLIENT: 'synthetic-anon',
  })(factoryModule, factoryModule.exports);
  const realFactory = factoryModule.exports.createSessionBoundDataClient;
  const instrumentedFactory = (token) => realFactory(() => {
    const value = token();
    tokenLookups += 1;
    if (suspendAfterSdkToken && tokenLookups === 1) worker.suspend();
    if (stopAfterSdkToken && tokenLookups === 1) worker.stop();
    return value;
  });
  const session = { userId: 'owner', generation: 'session-1' };
  const owner = { snapshot: () => session, accessToken: () => 'synthetic-token' };
  const dispatch = load('lib/chat/outbox/chat-outbox-dispatch.ts', {
    '@/lib/auth/application-chat-owner': { getApplicationChatSession: () => ({ owner }) },
    '@/lib/supabase': { createSessionBoundDataClient: instrumentedFactory },
    '@/lib/chat/sync/chat-generation-admission': {
      captureChatGenerationPermission: () => () => true,
      getRecoveredChatGeneration: () => null,
    },
  });
  const lock = load('lib/chat/read-state/read-preference-owner-lock.ts');
  const guarded = load('lib/chat/read-state/guarded-offline-read.ts', {
    '../delivery-receipts.ts': { classifyChatReceiptError: () => 'retry' },
    './read-preference-owner-lock.ts': lock,
  });
  const replay = load('lib/chat/read-state/public-read-replay.ts');
  const generation = { generationId: 'g', targetId: 't' };
  let settles = 0;
  worker = replay.createPublicReadReplay({
    owner: 'owner', isActive: () => true,
    begin: () => dispatch.beginChatOutboxDispatch('owner'),
    generation: async () => ({ phase: 'NORMAL', active: generation, observed: generation }),
    next: async () => ({ peerUserId: 'peer', messageId: 'message', attempts: 0, nextAttemptAt: 0 }),
    submit: (scope, gen, peer, message) => guarded.submitGuardedOfflineRead(
      legacyScope ? scope : dispatch.bindChatOutboxDispatchToScope(scope), gen, peer, message,
      { getGuardedReadObservationRevision: async () => '7' }, 1000,
    ),
    settle: async () => { settles += 1; return true; },
    reconsider: async () => {},
  }, true);
  return { worker, releaseTransport, networkCalls: () => networkCalls, tokenLookups: () => tokenLookups, settles: () => settles };
}

test('the hydrator binds guarded receipt transport to the replay lifecycle', () => {
  const source = readFileSync('components/ChatRealtimeHydrator.tsx', 'utf8');
  assert.match(source, /submitGuardedOfflineRead\(bindChatOutboxDispatchToScope\(dispatch\)/);
});

test('suspension after SDK token lookup blocks the actual session-bound transport', async () => {
  const f = fixture({ suspendAfterSdkToken: true });
  try {
    f.worker.wake();
    await until(() => f.tokenLookups() >= 1);
    await delay(100);
    assert.equal(f.networkCalls(), 0);
    assert.equal(f.settles(), 0);
  } finally { f.worker.stop(); }
});

test('stopping a same-owner worker before transport retires its scoped token', async () => {
  const f = fixture({ stopAfterSdkToken: true });
  try {
    f.worker.wake();
    await until(() => f.tokenLookups() >= 1);
    await delay(100);
    assert.equal(f.networkCalls(), 0);
    assert.equal(f.settles(), 0);
  } finally { f.worker.stop(); }
});

test('negative control: the inherited original client can reach transport after suspension', async () => {
  const f = fixture({ suspendAfterSdkToken: true, legacyScope: true });
  try {
    f.worker.wake();
    await until(() => f.networkCalls() === 1);
    assert.equal(f.settles(), 0);
  } finally { f.worker.stop(); }
});

test('a request already at transport remains uncertain and cannot settle after suspension', async () => {
  const f = fixture({ suspendAtTransport: true });
  try {
    f.worker.wake();
    await until(() => f.networkCalls() === 1);
    f.releaseTransport();
    await delay(100);
    assert.equal(f.networkCalls(), 1);
    assert.equal(f.settles(), 0);
  } finally { f.releaseTransport(); f.worker.stop(); }
});

test('an active scoped request can reach transport and settle', async () => {
  const f = fixture();
  try {
    f.worker.wake();
    await until(() => f.settles() > 0);
    assert.equal(f.networkCalls(), 1);
  } finally { f.worker.stop(); }
});
