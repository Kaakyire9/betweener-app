/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const queueKey = 'offline:mutation-queue:v1';
const failedKey = 'offline:mutation-failed:v1';
const ownerId = 'fixture-owner';
const maintenanceError = { code: 'PT503', message: 'CHAT_MAINTENANCE_HELD' };
const compile = (filename) => ts.transpileModule(
  fs.readFileSync(path.join(__dirname, '..', filename), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;
const queueModule = compile('lib/offline/mutation-queue.ts');
const schedulerModule = compile('lib/offline/queue-scheduler.ts');
const maintenanceModule = compile('lib/chat/chat-maintenance.ts');

function createFixture() {
  let now = Date.now();
  let held = false;
  let rejectOnHold = false;
  const calls = [];
  const storage = new Map();
  const errors = [];

  const evaluate = (source, mocks = {}) => {
    const module = { exports: {} };
    vm.runInNewContext(source, {
      module, exports: module.exports, require: (name) => mocks[name] ?? {},
      Date: { now: () => now }, AbortController, setTimeout, clearTimeout,
      process: { env: { EXPO_PUBLIC_SUPABASE_URL: 'https://xsgzxadwuxuziubglvps.supabase.co' } },
    });
    return module.exports;
  };
  const maintenance = evaluate(maintenanceModule);
  const dispatch = {
    isCurrent: () => true,
    client: {
      rpc(name) {
        assert.equal(name, 'rpc_chat_maintenance_state');
        return { async abortSignal() { return { data: { held, revision: '1' }, error: null }; } };
      },
      from(name) {
        assert.equal(name, 'message_reactions');
        return { async upsert() {
          calls.push(name);
          return { error: rejectOnHold ? maintenanceError : null };
        } };
      },
    },
  };
  const initialReaction = {
    kind: 'chat_reaction_sync', id: 'fixture-reaction', ownerUserId: ownerId, createdAt: now, attempts: 7,
    payload: { userId: ownerId, messageId: 'fixture-message', emoji: '❤️' },
  };
  storage.set(queueKey, [initialReaction, {
    kind: 'swipe_sync', id: 'fixture-another-action', ownerUserId: ownerId, createdAt: now, attempts: 0,
    payload: { userId: ownerId, targetId: 'fixture-target', action: 'PASS' },
  }]);

  const queue = evaluate(queueModule, {
    '@react-native-community/netinfo': { async fetch() { return { isConnected: true }; } },
    '@/lib/chat/chat-maintenance': maintenance,
    '@/lib/chat/outbox/chat-outbox-dispatch': { beginChatOutboxDispatch: () => dispatch },
    '@/lib/chat/sync/chat-generation-admission': { getChatGenerationAdmission: () => ({ phase: 'NORMAL' }) },
    '@/lib/offline/queue-scheduler': evaluate(schedulerModule),
    '@/lib/offline/core': {
      async readOfflineData(key) { return structuredClone(storage.get(key)); },
      async writeOfflineEnvelopeStrict(key, value) { storage.set(key, structuredClone(value)); },
    },
    '@/lib/supabase': { supabase: {
      auth: { async getSession() { return { data: { session: { user: { id: ownerId } } } }; } },
      from(name) {
        assert.equal(name, 'swipes');
        return { async upsert() { calls.push(name); return { error: null }; } };
      },
    } },
    '@/lib/telemetry/sentry': { captureException(error) { errors.push(error); }, captureMessage() {} },
  });
  return {
    queue, calls, storage, errors, initialReaction, maintenance,
    setHeld: (value) => { held = value; },
    rejectOnHold: (value) => { rejectOnHold = value; },
    advanceRetry: () => { now += maintenance.CHAT_MAINTENANCE_RETRY_MS; },
  };
}

for (const mode of ['before attempt', 'after dispatch']) {
  test(`a staging hold ${mode} retains a near-limit Chat reaction and unrelated work continues`, async () => {
    const { queue, calls, storage, errors, initialReaction, setHeld, rejectOnHold, advanceRetry } = createFixture();
    setHeld(mode === 'before attempt');
    rejectOnHold(mode === 'after dispatch');
    await queue.drainOfflineMutationQueue();
    assert.deepEqual(errors, []);
    assert.deepEqual(calls, mode === 'before attempt' ? ['swipes'] : ['message_reactions', 'swipes']);
    const [remaining] = storage.get(queueKey);
    assert.ok(remaining.nextAttemptAt > initialReaction.createdAt);
    assert.deepEqual({ ...remaining, nextAttemptAt: undefined }, { ...initialReaction, nextAttemptAt: undefined });
    assert.equal(storage.get(failedKey), undefined);

    setHeld(false);
    rejectOnHold(false);
    advanceRetry();
    await queue.drainOfflineMutationQueue();
    assert.deepEqual(errors, []);
    assert.equal(calls.at(-1), 'message_reactions');
    assert.deepEqual(storage.get(queueKey), []);
  });
}
