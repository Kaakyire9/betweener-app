/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const compile = (filename) => ts.transpileModule(
  fs.readFileSync(path.join(__dirname, '..', filename), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function runSwitchedOperation(result, { returnToA = false, sameOwner = false, switchOnFailedWrite = false } = {}) {
  let owner = 'owner-a';
  const started = deferred();
  const response = deferred();
  const errors = [];
  const originalA = { kind: 'swipe_sync', id: 'a', ownerUserId: 'owner-a', createdAt: 1, attempts: 0,
    payload: { userId: 'owner-a', targetId: 'target', action: 'PASS' } };
  const originalB = { kind: 'swipe_sync', id: 'a', ownerUserId: 'owner-b', createdAt: 2, attempts: 0,
    payload: { userId: 'owner-b', targetId: 'target', action: 'PASS' } };
  const storage = new Map([['offline:mutation-queue:v1', [originalA, originalB]]]);
  const evaluate = (source, mocks = {}) => {
    const module = { exports: {} };
    vm.runInNewContext(source, { module, exports: module.exports, require: (name) => mocks[name] ?? {},
      Date, AbortController, setTimeout, clearTimeout, process: { env: {} } });
    return module.exports;
  };
  const queue = evaluate(compile('lib/offline/mutation-queue.ts'), {
    '@react-native-community/netinfo': { async fetch() { return { isConnected: true }; } },
    '@/lib/network': { isLikelyNetworkError: () => false },
    '@/lib/offline/queue-scheduler': evaluate(compile('lib/offline/queue-scheduler.ts')),
    '@/lib/offline/core': {
      async readOfflineData(key) { return structuredClone(storage.get(key)); },
      async writeOfflineEnvelopeStrict(key, value) {
        storage.set(key, structuredClone(value));
        if (switchOnFailedWrite && key === 'offline:mutation-failed:v1') owner = 'owner-b';
      },
    },
    '@/lib/supabase': { supabase: {
      auth: { async getSession() { return { data: { session: { user: { id: owner } } } }; } },
      from(name) {
        assert.equal(name, 'swipes');
        return { async upsert() { started.resolve(); return response.promise; } };
      },
    } },
    '@/lib/telemetry/sentry': { captureException(error) { errors.push(error); }, captureMessage() {} },
  });
  const drain = queue.drainOfflineMutationQueue();
  await started.promise;
  if (!sameOwner) owner = 'owner-b';
  if (returnToA) owner = 'owner-a';
  response.resolve(result === 'failure' ? { error: { message: 'permanent failure' } } : { error: null });
  await drain;
  assert.deepEqual(errors, []);
  return storage;
}

for (const result of ['failure', 'success']) {
  test(`an old account ${result} cannot settle another account's same-id mutation`, async () => {
    const storage = await runSwitchedOperation(result);
    assert.equal(storage.get('offline:mutation-failed:v1')?.length ?? 0, 0);
    const pending = storage.get('offline:mutation-queue:v1');
    assert.equal(pending.find((item) => item.ownerUserId === 'owner-a')?.attempts, 1);
    assert.equal(pending.find((item) => item.ownerUserId === 'owner-b')?.attempts, 0);
  });
}

test('the current owner still settles an ordinary terminal failure', async () => {
  const storage = await runSwitchedOperation('failure', { sameOwner: true });
  assert.equal(storage.get('offline:mutation-failed:v1')?.[0].ownerUserId, 'owner-a');
  assert.equal(storage.get('offline:mutation-queue:v1').some((item) => item.ownerUserId === 'owner-a'), false);
  assert.equal(storage.get('offline:mutation-queue:v1').some((item) => item.ownerUserId === 'owner-b'), true);
});

test('the current owner still settles an ordinary success', async () => {
  const storage = await runSwitchedOperation('success', { sameOwner: true });
  assert.equal(storage.get('offline:mutation-failed:v1')?.length ?? 0, 0);
  assert.equal(storage.get('offline:mutation-queue:v1').some((item) => item.ownerUserId === 'owner-a'), false);
  assert.equal(storage.get('offline:mutation-queue:v1').some((item) => item.ownerUserId === 'owner-b'), true);
});

test('a switch between failed and pending envelope writes preserves the original', async () => {
  const storage = await runSwitchedOperation('failure', { sameOwner: true, switchOnFailedWrite: true });
  assert.equal(storage.get('offline:mutation-failed:v1')?.[0].ownerUserId, 'owner-a');
  assert.equal(storage.get('offline:mutation-queue:v1').some((item) => item.ownerUserId === 'owner-a'), true);
  assert.equal(storage.get('offline:mutation-queue:v1').some((item) => item.ownerUserId === 'owner-b'), true);
});

test('negative control: owner-id checks alone cannot detect an A to B to A session change', async () => {
  const storage = await runSwitchedOperation('failure', { returnToA: true });
  assert.equal(storage.get('offline:mutation-failed:v1')?.[0].ownerUserId, 'owner-a');
  assert.equal(storage.get('offline:mutation-queue:v1').some((item) => item.ownerUserId === 'owner-a'), false);
});

for (const operation of ['pair', 'enqueue']) {
  test(`a switch during ${operation} queue reads does not relabel or overwrite another owner`, async () => {
    let owner = 'owner-a';
    const readsStarted = deferred();
    const resume = deferred();
    let readCount = 0;
    const expectedReads = operation === 'pair' ? 2 : 1;
    const pendingKey = 'offline:mutation-queue:v1';
    const failedKey = 'offline:mutation-failed:v1';
    const record = (id, ownerUserId) => ({ kind: 'moment_comment_create', id, ownerUserId, createdAt: 1, attempts: 0,
      payload: { tempId: 'same-comment', momentId: 'moment', userId: ownerUserId, body: 'before' } });
    const initialPending = [record('pending-a', 'owner-a'), record('pending-b', 'owner-b')];
    const initialFailed = [record('failed-a', 'owner-a'), record('failed-b', 'owner-b')];
    const storage = new Map([[pendingKey, initialPending], [failedKey, initialFailed]]);
    const module = { exports: {} };
    const mocks = {
      '@/lib/offline/core': {
        async readOfflineData(key) {
          if ((key === pendingKey || key === failedKey) && readCount < expectedReads) {
            readCount += 1;
            if (readCount === expectedReads) readsStarted.resolve();
            await resume.promise;
          }
          return structuredClone(storage.get(key));
        },
        async writeOfflineEnvelopeStrict(key, value) { storage.set(key, structuredClone(value)); },
      },
      '@/lib/supabase': { supabase: {
        auth: { async getSession() { return { data: { session: { user: { id: owner } } } }; } },
      } },
    };
    vm.runInNewContext(compile('lib/offline/mutation-queue.ts'), {
      module, exports: module.exports, require: (name) => mocks[name] ?? {}, Date, AbortController,
      setTimeout, clearTimeout, process: { env: {} },
    });
    const queue = module.exports;
    const work = operation === 'pair'
      ? queue.replacePendingMomentCommentCreateBody('same-comment', 'edited')
      : queue.enqueueSwipeSyncMutation({ userId: 'owner-a', targetId: 'target', action: 'PASS' });
    await readsStarted.promise;
    owner = 'owner-b';
    resume.resolve();
    await assert.rejects(work, /offline_queue_owner_changed/);
    assert.deepEqual(storage.get(pendingKey), initialPending);
    assert.deepEqual(storage.get(failedKey), initialFailed);
  });
}
