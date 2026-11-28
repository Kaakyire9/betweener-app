/* global __dirname */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const ts = require('typescript');

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

// Execute the actual persistAuthSnapshot closure, with synthetic storage only.
function fixture(existing) {
  const file = path.join(__dirname, '../lib/auth-context.tsx');
  const source = readFileSync(file, 'utf8');
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === 'persistAuthSnapshot') declaration = node;
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  assert.ok(declaration, 'actual AuthProvider persistence closure is present');
  const text = `const ${declaration.getText(parsed)}; module.exports = persistAuthSnapshot;`;
  const { outputText } = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  let value = existing;
  let beforeWrite = async () => {};
  const module = { exports: {} };
  compileFunction(outputText, ['module', 'readPersistedAuthSnapshot', 'writePersistedAuthSnapshot'], { filename: file })(
    module,
    async () => structuredClone(value),
    async (next) => { await beforeWrite(next); value = structuredClone(next); },
  );
  return {
    persist: module.exports,
    snapshot: () => value,
    clear() { value = null; },
    pauseWrites(fn) { beforeWrite = fn; },
  };
}

const session = (id) => ({ user: { id, email_confirmed_at: null } });
const profile = (id) => ({ user_id: id, phone_verified: true, profile_completed: true });
const alice = { version: 2, userId: 'alice', profile: profile('alice'), phoneVerified: true, emailVerified: true, cachedAt: 1 };

async function readCurrentSnapshot(snapshot) {
  const file = path.join(__dirname, '../lib/auth-context.tsx');
  const source = readFileSync(file, 'utf8');
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declaration = parsed.statements.find((node) => ts.isVariableStatement(node) &&
    node.declarationList.declarations.some((item) => item.name.getText(parsed) === 'readPersistedAuthSnapshot'));
  assert.ok(declaration);
  const { outputText } = ts.transpileModule(`${declaration.getText(parsed)}; module.exports = readPersistedAuthSnapshot;`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  const storage = { async getItem() { return JSON.stringify(snapshot); }, async removeItem() {} };
  compileFunction(outputText, ['module', 'AsyncStorage', 'AUTH_SNAPSHOT_KEY', 'AUTH_SNAPSHOT_TTL_MS'], { filename: file })(
    module, storage, 'snapshot', 30 * 24 * 60 * 60 * 1000,
  );
  return module.exports();
}

async function refreshPhoneWithProfile(profileOwner = 'alice', options = {}) {
  const file = path.join(__dirname, '../lib/auth-context.tsx');
  const source = readFileSync(file, 'utf8');
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === 'refreshPhoneState') declaration = node;
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  assert.ok(declaration);
  const { outputText } = ts.transpileModule(`const ${declaration.getText(parsed)}; module.exports = refreshPhoneState;`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  const commits = [];
  const stored = new Map();
  if (options.cachedPhone != null) {
    stored.set('phone:bob', JSON.stringify({ verified: options.cachedPhone, expiresAt: Date.now() + 60_000 }));
  }
  let restCalls = 0;
  compileFunction(outputText, [
    'module', 'phoneRefreshInFlightRef', 'phoneRefreshPromiseRef', 'userRef', 'user',
    'profileRef', 'profile', 'setPhoneVerified', 'AsyncStorage', 'getPhoneVerifiedCacheKey',
    'PHONE_VERIFIED_CACHE_TTL_MS', 'getAccessToken', 'fetchProfilePhoneFlagsViaRest', '__DEV__',
    'authEventSequenceRef', 'signOutRequestedRef',
  ], { filename: file })(
    module, { current: false }, { current: null }, { current: { id: 'bob' } }, null,
    { current: profile(profileOwner) }, null, (value) => commits.push(value), {
      async getItem(key) { return stored.get(key) ?? null; },
      async setItem(key, value) { stored.set(key, value); },
      async removeItem(key) { stored.delete(key); },
    }, (id) => `phone:${id}`, 60_000, async () => options.noToken ? null : 'synthetic-token',
    async () => { restCalls += 1; return { phone_verified: false }; }, false,
    { current: 1 }, { current: false },
  );
  return { value: await module.exports(), commits, stored, restCalls };
}

function createPhoneRefreshRaceFixture({ closureUser = null } = {}) {
  const file = path.join(__dirname, '../lib/auth-context.tsx');
  const source = readFileSync(file, 'utf8');
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === 'refreshPhoneState') declaration = node;
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  assert.ok(declaration);
  const { outputText } = ts.transpileModule(`const ${declaration.getText(parsed)}; module.exports = refreshPhoneState;`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  const userRef = { current: { id: 'alice' } };
  const profileRef = { current: null };
  const authEventSequenceRef = { current: 1 };
  const signOutRequestedRef = { current: false };
  const started = { alice: deferred(), bob: deferred(), aliceAgain: deferred() };
  const released = { alice: deferred(), bob: deferred(), aliceAgain: deferred() };
  const calls = [];
  const commits = [];
  const cache = new Map();
  let beforeCacheWrite = async () => {};
  let beforeCacheRemove = async () => {};
  compileFunction(outputText, [
    'module', 'phoneRefreshInFlightRef', 'phoneRefreshPromiseRef', 'userRef', 'user',
    'profileRef', 'profile', 'setPhoneVerified', 'AsyncStorage', 'getPhoneVerifiedCacheKey',
    'PHONE_VERIFIED_CACHE_TTL_MS', 'getAccessToken', 'fetchProfilePhoneFlagsViaRest', '__DEV__',
    'authEventSequenceRef', 'signOutRequestedRef',
  ], { filename: file })(
    module, { current: false }, { current: null }, userRef, closureUser,
    profileRef, null, (value) => commits.push(value), {
      async getItem(key) { return cache.get(key) ?? null; },
      async setItem(key, value) { await beforeCacheWrite(key); cache.set(key, value); },
      async removeItem(key) { await beforeCacheRemove(key); cache.delete(key); },
    }, (id) => `phone:${id}`, 60_000, async () => 'synthetic-token',
    async (id) => {
      const key = id === 'alice' && calls.includes('alice') ? 'aliceAgain' : id;
      calls.push(id);
      started[key].resolve();
      return released[key].promise;
    }, false,
    authEventSequenceRef, signOutRequestedRef,
  );
  return {
    refresh: module.exports, started, released, calls, commits, cache,
    switchTo(id) { userRef.current = { id }; authEventSequenceRef.current += 1; },
    signOut() { signOutRequestedRef.current = true; authEventSequenceRef.current += 1; },
    clearUser() { userRef.current = null; authEventSequenceRef.current += 1; },
    setProfile(value) { profileRef.current = value; },
    pauseCacheWrites(fn) { beforeCacheWrite = fn; },
    pauseCacheRemovals(fn) { beforeCacheRemove = fn; },
  };
}

test('switching accounts cannot inherit another user’s persisted profile or verification', async () => {
  const subject = fixture(alice);
  await subject.persist(session('bob'), null, false);
  const result = subject.snapshot();
  assert.equal(result.userId, 'bob');
  assert.equal(result.profile, null);
  assert.equal(result.phoneVerified, false);
  assert.equal(result.emailVerified, false);
});

test('a late in-memory profile from a prior account is not saved under the new owner', async () => {
  const subject = fixture(null);
  await subject.persist(session('bob'), profile('alice'), false);
  assert.equal(subject.snapshot().profile, null);
});

test('same-owner cached profile and verification remain available', async () => {
  const subject = fixture(alice);
  await subject.persist(session('alice'), null, false);
  assert.equal(subject.snapshot().profile.user_id, 'alice');
  assert.equal(subject.snapshot().phoneVerified, true);
  assert.equal(subject.snapshot().emailVerified, true);
});

test('negative control: first verification without a profile is not retained for offline restart', async () => {
  const subject = fixture(null);
  await subject.persist(session('alice'), null, true);
  assert.equal(subject.snapshot().phoneVerified, false);
});

test('an already corrupted snapshot does not preserve the other owner profile or flags', async () => {
  const subject = fixture({ ...alice, userId: 'bob' });
  await subject.persist(session('bob'), null, false);
  assert.equal(subject.snapshot().profile, null);
  assert.equal(subject.snapshot().phoneVerified, false);
  assert.equal(subject.snapshot().emailVerified, false);
});

test('reading a previously corrupted snapshot does not restore another owner’s profile', async () => {
  const restored = await readCurrentSnapshot({ ...alice, userId: 'bob', cachedAt: Date.now() });
  assert.equal(restored.userId, 'bob');
  assert.equal(restored.profile, null);
  assert.equal(restored.phoneVerified, false);
  assert.equal(restored.emailVerified, false);
});

test('negative control: an unbound in-memory phone flag can still be assigned to the new owner', async () => {
  const subject = fixture(null);
  await subject.persist(session('bob'), { ...profile('bob'), phone_verified: false }, true);
  assert.equal(subject.snapshot().phoneVerified, true);
});

test('phone refresh does not apply a prior account profile to the current user', async () => {
  const result = await refreshPhoneWithProfile();
  assert.equal(result.value, false);
  assert.deepEqual(result.commits, [false]);
  assert.equal(JSON.parse(result.stored.get('phone:bob')).verified, false);
  assert.equal(result.restCalls, 1);
});

test('a verified profile for the same owner retains the fast path', async () => {
  const result = await refreshPhoneWithProfile('bob');
  assert.equal(result.value, true);
  assert.deepEqual(result.commits, [true]);
  assert.equal(JSON.parse(result.stored.get('phone:bob')).verified, true);
  assert.equal(result.restCalls, 0);
});

test('without a token, phone refresh uses the owner-scoped cached hint and skips REST', async () => {
  const result = await refreshPhoneWithProfile('alice', { noToken: true, cachedPhone: true });
  assert.equal(result.value, true);
  assert.deepEqual(result.commits, [true]);
  assert.equal(result.restCalls, 0);
});

test('without a token or cached hint, phone refresh returns false without REST', async () => {
  const result = await refreshPhoneWithProfile('alice', { noToken: true });
  assert.equal(result.value, false);
  assert.deepEqual(result.commits, [false]);
  assert.equal(result.restCalls, 0);
});

test('same-owner phone refresh requests share one in-flight read', async () => {
  const subject = createPhoneRefreshRaceFixture();
  const first = subject.refresh();
  await subject.started.alice.promise;
  const second = subject.refresh();
  subject.released.alice.resolve({ phone_verified: true });
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(subject.calls, ['alice']);
});

test('new same-owner profile verification prevents an older refresh from overwriting it', async () => {
  const subject = createPhoneRefreshRaceFixture();
  const old = subject.refresh();
  await subject.started.alice.promise;
  subject.setProfile(profile('alice'));
  const current = subject.refresh();
  const currentResult = await Promise.race([
    current.then((value) => ({ done: true, value })),
    new Promise((resolve) => setTimeout(() => resolve({ done: false }), 1000)),
  ]);
  subject.released.alice.resolve({ phone_verified: false });
  assert.equal(await old, false);
  assert.deepEqual(currentResult, { done: true, value: true });
  assert.deepEqual(subject.commits, [true]);
});

test('account switch does not reuse or publish another owner’s delayed phone result', async () => {
  const subject = createPhoneRefreshRaceFixture();
  const old = subject.refresh();
  await subject.started.alice.promise;
  subject.switchTo('bob');
  const current = subject.refresh();
  const bobStarted = await Promise.race([
    subject.started.bob.promise.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 1000)),
  ]);
  subject.released.bob.resolve({ phone_verified: false });
  subject.released.alice.resolve({ phone_verified: true });
  const [oldResult, currentResult] = await Promise.all([old, current]);
  assert.equal(bobStarted, true, 'Bob needs his own authorized read');
  assert.deepEqual(subject.calls, ['alice', 'bob']);
  assert.equal(oldResult, false);
  assert.equal(currentResult, false);
  assert.deepEqual(subject.commits, [false]);
});

test('a retired refresh cannot clear the newer owner’s in-flight refresh', async () => {
  const subject = createPhoneRefreshRaceFixture();
  const old = subject.refresh();
  await subject.started.alice.promise;
  subject.switchTo('bob');
  const current = subject.refresh();
  await subject.started.bob.promise;
  subject.released.alice.resolve({ phone_verified: true });
  assert.equal(await old, false);
  const sameOwner = subject.refresh();
  subject.released.bob.resolve({ phone_verified: false });
  assert.deepEqual(await Promise.all([current, sameOwner]), [false, false]);
  assert.deepEqual(subject.calls, ['alice', 'bob']);
});

test('sign-out prevents a delayed phone refresh from publishing', async () => {
  const subject = createPhoneRefreshRaceFixture();
  const old = subject.refresh();
  await subject.started.alice.promise;
  subject.signOut();
  subject.released.alice.resolve({ phone_verified: true });
  assert.equal(await old, false);
  assert.deepEqual(subject.commits, []);
});

test('a stale closure cannot restart a signed-out owner’s refresh', async () => {
  const subject = createPhoneRefreshRaceFixture({ closureUser: { id: 'alice' } });
  subject.clearUser();
  const result = await Promise.race([
    subject.refresh().then((value) => ({ done: true, value })),
    new Promise((resolve) => setTimeout(() => resolve({ done: false }), 1000)),
  ]);
  subject.released.alice.resolve({ phone_verified: true });
  assert.deepEqual(result, { done: true, value: false });
  assert.deepEqual(subject.calls, []);
});

test('negative control: an already-started phone cache write can complete after sign-out', async () => {
  const subject = createPhoneRefreshRaceFixture();
  const entered = deferred(), release = deferred();
  subject.pauseCacheWrites(async () => { entered.resolve(); await release.promise; });
  const old = subject.refresh();
  await subject.started.alice.promise;
  subject.released.alice.resolve({ phone_verified: true });
  await entered.promise;
  subject.signOut();
  release.resolve();
  assert.equal(await old, false);
  assert.equal(JSON.parse(subject.cache.get('phone:alice')).verified, true);
});

test('negative control: an old expired-entry removal can delete a newer same-owner cache', async () => {
  const subject = createPhoneRefreshRaceFixture();
  const entered = deferred(), release = deferred();
  subject.cache.set('phone:alice', JSON.stringify({ verified: false, expiresAt: 0 }));
  let firstRemoval = true;
  subject.pauseCacheRemovals(async () => {
    if (!firstRemoval) return;
    firstRemoval = false;
    entered.resolve();
    await release.promise;
  });
  const old = subject.refresh();
  await entered.promise;
  subject.switchTo('bob');
  subject.switchTo('alice');
  const current = subject.refresh();
  await subject.started.alice.promise;
  subject.released.alice.resolve({ phone_verified: true });
  assert.equal(await current, true);
  release.resolve();
  assert.equal(await old, false);
  assert.equal(subject.cache.has('phone:alice'), false);
});

test('A to B to A requires a new refresh and ignores both retired results', async () => {
  const subject = createPhoneRefreshRaceFixture();
  const aliceOld = subject.refresh();
  await subject.started.alice.promise;
  subject.switchTo('bob');
  const bob = subject.refresh();
  await subject.started.bob.promise;
  subject.switchTo('alice');
  const aliceNew = subject.refresh();
  await subject.started.aliceAgain.promise;
  subject.released.alice.resolve({ phone_verified: true });
  subject.released.bob.resolve({ phone_verified: true });
  subject.released.aliceAgain.resolve({ phone_verified: false });
  assert.deepEqual(await Promise.all([aliceOld, bob, aliceNew]), [false, false, false]);
  assert.deepEqual(subject.calls, ['alice', 'bob', 'alice']);
  assert.deepEqual(subject.commits, [false]);
});

test('negative control: a write already in flight can restore the snapshot after sign-out', async () => {
  const subject = fixture(alice);
  const entered = deferred(), release = deferred();
  subject.pauseWrites(async () => { entered.resolve(); await release.promise; });
  const pending = subject.persist(session('alice'), profile('alice'), true);
  await entered.promise;
  subject.clear();
  release.resolve();
  await pending;
  assert.equal(subject.snapshot().userId, 'alice');
});

test('negative control: an older account write can overwrite a later account snapshot', async () => {
  const subject = fixture(alice);
  const entered = deferred(), release = deferred();
  subject.pauseWrites(async (snapshot) => {
    if (snapshot.userId === 'alice') { entered.resolve(); await release.promise; }
  });
  const old = subject.persist(session('alice'), profile('alice'), true);
  await entered.promise;
  await subject.persist(session('bob'), profile('bob'), true);
  release.resolve();
  await old;
  assert.equal(subject.snapshot().userId, 'alice');
});
