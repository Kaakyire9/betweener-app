/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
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

function loadActual(name, scope) {
  const file = path.join(__dirname, '../lib/auth-context.tsx');
  const parsed = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === name) declaration = node;
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  assert.ok(declaration, `actual ${name} closure exists`);
  const { outputText } = ts.transpileModule(`const ${declaration.getText(parsed)}; module.exports = ${name};`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  compileFunction(outputText, ['module', ...Object.keys(scope)], { filename: file })(module, ...Object.values(scope));
  return module.exports;
}

const makeSession = (id) => ({ user: { id, email_confirmed_at: null }, access_token: 'synthetic' });

function resumeFixture() {
  const net = deferred(), ensure = deferred(), getSession = deferred();
  const netStarted = deferred(), ensureStarted = deferred(), getStarted = deferred();
  const events = [];
  const userRef = { current: { id: 'alice' } };
  const authEventSequenceRef = { current: 1 };
  const signOutRequestedRef = { current: false };
  const accessTokenRef = { current: null };
  let reachable = true;
  const refresh = loadActual('refreshSessionOnResume', {
    user: { id: 'alice' }, userRef, authEventSequenceRef, signOutRequestedRef, accessTokenRef,
    resumeRefreshAtRef: { current: 0 }, RESUME_REFRESH_THROTTLE_MS: 1,
    NETINFO_TIMEOUT_MS: 5000, fetchNetInfo: () => { netStarted.resolve(); return net.promise; },
    isNetworkConnectionAvailable: () => reachable,
    ensureFreshSession: () => { ensureStarted.resolve(); events.push('ensure'); return ensure.promise; },
    supabase: { auth: { getSession: () => { getStarted.resolve(); events.push('getSession'); return getSession.promise; } } },
    getApplicationChatSession: () => ({ accept: () => events.push('accept') }),
    isSupabaseAccessTokenUsable: () => true,
    setSession: () => events.push('setSession'), setUser: () => events.push('setUser'),
    setAuthRecoveryPending: () => events.push('recovery'), setAuthStatus: () => events.push('status'),
    restoreProfileFromPersistedSnapshot: async () => events.push('restore'),
    attemptSilentSessionRecovery: async () => events.push('silentRecovery'),
    refreshProfile: async () => events.push('profile'), refreshPhoneState: async () => events.push('phone'),
    __DEV__: false,
  });
  return {
    refresh, net, ensure, getSession, netStarted, ensureStarted, getStarted, events, userRef, accessTokenRef,
    switchTo(id) { userRef.current = { id }; authEventSequenceRef.current += 1; },
    signOut() { userRef.current = null; signOutRequestedRef.current = true; authEventSequenceRef.current += 1; },
    offline() { reachable = false; },
  };
}

function bootstrapFixture() {
  const getSession = deferred(), started = deferred();
  const events = [];
  const authEventSequenceRef = { current: 1 };
  const signOutRequestedRef = { current: false };
  const accessTokenRef = { current: null }, userRef = { current: null };
  const init = loadActual('initAuth', {
    cancelled: false, authEventSequenceRef, signOutRequestedRef, accessTokenRef, userRef,
    supabase: { auth: { getSession: () => { started.resolve(); return getSession.promise; } } },
    nativeSessionRef: { current: { accept: () => events.push('nativeAccept') } },
    getApplicationChatSession: () => ({ accept: () => events.push('chatAccept') }),
    isSupabaseAccessTokenUsable: () => true,
    currentSessionUserIdRef: { current: null }, lastUnrequestedSignedOutHandledAtRef: { current: 0 },
    setAuthRecoveryPending: () => {}, setUsingPersistedSessionFallback: () => {},
    setAuthStatus: () => events.push('status'), setSession: () => events.push('setSession'),
    setUser: () => events.push('setUser'), setProfile: () => events.push('setProfile'),
    setPhoneVerified: () => events.push('phone'), setHadStableAppAccess: () => events.push('stable'),
    setIsLoading: () => events.push('loading'),
    bindRevenueCatIdentity: async () => events.push('bind'),
    fetchProfile: async (id) => ({ user_id: id, phone_verified: false }),
    restoreProfileFromPersistedSnapshot: async () => null, persistAuthSnapshot: async () => events.push('persist'),
    restoreAuthSnapshot: async () => { events.push('restore'); return null; },
    detachRevenueCatIdentity: () => events.push('detach'), applySignedOutState: () => events.push('signout'),
    probeReachableNetwork: async () => false, attemptSilentSessionRecovery: async () => {},
    logAuthRecoveryEvent: () => {}, __DEV__: false,
  });
  return {
    init, getSession, started, events, userRef, accessTokenRef,
    switchTo(id) { userRef.current = { id }; authEventSequenceRef.current += 1; },
    signOut() { userRef.current = null; signOutRequestedRef.current = true; authEventSequenceRef.current += 1; },
  };
}

function profileFixture({ accessToken = 'synthetic-token' } = {}) {
  const userRef = { current: { id: 'alice' } };
  const authEventSequenceRef = { current: 1 }, signOutRequestedRef = { current: false };
  const profileRef = { current: null }, profileCacheRef = { current: null };
  const pending = [deferred(), deferred(), deferred()];
  const started = [deferred(), deferred(), deferred()];
  const events = [];
  const restoreCalls = [];
  let call = 0;
  const fetchProfile = loadActual('fetchProfile', {
    userRef, authEventSequenceRef, signOutRequestedRef, profileRef, profileCacheRef,
    profileFetchPromiseRef: { current: null }, PROFILE_CACHE_TTL_MS: 60_000,
    getAccessToken: async () => accessToken,
    fetchProfileViaRest: async () => { const index = call++; started[index].resolve(); return pending[index].promise; },
    fetchUserPresence: async () => ({ data: null }), overlayPresence: (value) => value,
    setProfile: (value) => events.push(value), ensureProfileExists: async () => {},
    diagnoseProfileFetch: async () => {}, isLikelyNetworkError: () => false,
    restoreProfileFromPersistedSnapshot: async (id) => { restoreCalls.push(id); return { user_id: id, marker: 'offline' }; }, __DEV__: false,
  });
  return {
    fetchProfile, pending, started, events, profileRef, restoreCalls,
    switchTo(id) { userRef.current = { id }; authEventSequenceRef.current += 1; },
    signOut() { userRef.current = null; signOutRequestedRef.current = true; authEventSequenceRef.current += 1; },
  };
}

function tokenFixture({ userId = 'alice', cachedToken = null, ownerOverride = null } = {}) {
  const pending = deferred(), started = deferred();
  const userRef = { current: { id: userId } }, accessTokenRef = { current: cachedToken };
  const authEventSequenceRef = { current: 1 }, signOutRequestedRef = { current: false };
  let ownerState = null;
  const owner = {
    snapshot: () => ownerState?.snapshot ?? null,
    accessToken: (snapshot) => {
      if (snapshot !== ownerState?.snapshot) throw new Error('retired');
      return ownerState.token;
    },
  };
  const getToken = loadActual('getAccessToken', {
    userRef, accessTokenRef, authEventSequenceRef, signOutRequestedRef, session: null,
    isSupabaseAccessTokenUsable: (token) => Boolean(token),
    getJwtSessionBinding: () => ({ userId: userRef.current?.id, sessionId: 'synthetic-session' }),
    getApplicationChatSession: () => ({ owner: ownerOverride ?? owner, isRetiredSession: () => false }),
    supabase: { auth: { getSession: () => { started.resolve(); return pending.promise; } } },
  });
  return {
    getToken, pending, started, accessTokenRef,
    switchTo(id) { userRef.current = { id }; authEventSequenceRef.current += 1; },
    signOut() { userRef.current = null; signOutRequestedRef.current = true; authEventSequenceRef.current += 1; },
    activate(id, generation, token) { ownerState = { snapshot: { userId: id, generation }, token }; },
  };
}

function boundTokenFixture(native, userId) {
  const { getJwtSessionBinding } = require('../lib/auth/session-token.ts');
  const pending = deferred(), started = deferred();
  const accessTokenRef = { current: null };
  const getToken = loadActual('getAccessToken', {
    userRef: { current: { id: userId } }, accessTokenRef,
    authEventSequenceRef: { current: 1 }, signOutRequestedRef: { current: false }, session: null,
    isSupabaseAccessTokenUsable: (token) => Boolean(token), getJwtSessionBinding,
    getApplicationChatSession: () => native,
    supabase: { auth: { getSession: () => { started.resolve(); return pending.promise; } } },
  });
  return { getToken, pending, started, accessTokenRef };
}

const syntheticBoundSession = (userId, tokenSubject, sessionId) => ({
  user: { id: userId },
  access_token: `e30.${Buffer.from(JSON.stringify({
    sub: tokenSubject, session_id: sessionId, exp: Math.floor(Date.now() / 1000) + 3600,
  })).toString('base64url')}.synthetic`,
});

test('recoverable owner distinguishes suspension, retirement, and a different expired owner', () => {
  const { createNativeSessionOwner } = require('../lib/auth/native-session-owner.ts');
  const native = createNativeSessionOwner(Date.now, { recoverableSuspension: true });
  const a = '00000000-0000-4000-8000-000000000001';
  const b = '00000000-0000-4000-8000-000000000002';
  const first = '00000000-0000-4000-8000-000000000003';
  const second = '00000000-0000-4000-8000-000000000004';
  assert.equal(native.owner.lifecycle(), 'initial');
  native.accept(syntheticBoundSession(a, a, first));
  assert.equal(native.owner.offlineOwnerId(), a);
  native.accept(null);
  assert.equal(native.owner.lifecycle(), 'suspended');
  assert.equal(native.owner.offlineOwnerId(), a);
  let notifications = 0;
  native.owner.subscribe(() => { notifications += 1; });
  const expired = syntheticBoundSession(b, b, second);
  expired.access_token = `e30.${Buffer.from(JSON.stringify({
    sub: b, session_id: second, exp: Math.floor(Date.now() / 1000) - 60,
  })).toString('base64url')}.synthetic`;
  native.accept(expired);
  assert.equal(native.owner.lifecycle(), 'suspended');
  assert.equal(native.owner.offlineOwnerId(), b);
  assert.equal(notifications, 1);
  native.invalidate();
  assert.equal(native.owner.lifecycle(), 'retired');
  assert.equal(native.owner.offlineOwnerId(), null);
  native.accept(null);
  assert.equal(native.owner.lifecycle(), 'retired');
});

test('bootstrap does not restore a session after sign-out while getSession is pending', async () => {
  const subject = bootstrapFixture();
  const run = subject.init();
  await subject.started.promise;
  subject.signOut();
  subject.getSession.resolve({ data: { session: makeSession('alice') }, error: null });
  await run;
  assert.equal(subject.userRef.current, null);
  assert.equal(subject.accessTokenRef.current, null);
  assert.deepEqual(subject.events.filter((event) => event !== 'loading'), []);
});

test('bootstrap accepts a still-current same-owner session', async () => {
  const subject = bootstrapFixture();
  const run = subject.init();
  await subject.started.promise;
  subject.getSession.resolve({ data: { session: makeSession('alice') }, error: null });
  await run;
  assert.equal(subject.userRef.current.id, 'alice');
  assert.ok(subject.events.includes('chatAccept'));
  assert.ok(subject.events.includes('persist'));
});

test('resume does not restore A after A to B to A during getSession', async () => {
  const subject = resumeFixture();
  const run = subject.refresh();
  await subject.netStarted.promise; subject.net.resolve({});
  await subject.ensureStarted.promise; subject.ensure.resolve('ok');
  await subject.getStarted.promise;
  subject.switchTo('bob'); subject.switchTo('alice');
  subject.getSession.resolve({ data: { session: makeSession('alice') }, error: null });
  await run;
  assert.equal(subject.accessTokenRef.current, null);
  assert.deepEqual(subject.events, ['ensure', 'getSession']);
});

test('resume stops before refresh when sign-out occurs while network state is pending', async () => {
  const subject = resumeFixture();
  const run = subject.refresh();
  await subject.netStarted.promise;
  subject.signOut(); subject.ensure.resolve('no_session'); subject.net.resolve({});
  await run;
  assert.deepEqual(subject.events, []);
});

test('resume continues for the same current owner', async () => {
  const subject = resumeFixture();
  const run = subject.refresh();
  await subject.netStarted.promise; subject.net.resolve({});
  await subject.ensureStarted.promise; subject.ensure.resolve('ok');
  await subject.getStarted.promise; subject.getSession.resolve({ data: { session: makeSession('alice') }, error: null });
  await run;
  assert.deepEqual(subject.events, ['ensure', 'getSession', 'accept', 'setSession', 'setUser', 'profile', 'phone']);
});

test('offline resume still requests same-owner snapshot restoration', async () => {
  const subject = resumeFixture();
  subject.offline();
  const run = subject.refresh();
  await subject.netStarted.promise; subject.net.resolve({});
  await run;
  assert.deepEqual(subject.events, ['restore']);
});

test('an old profile response cannot publish after A to B', async () => {
  const subject = profileFixture();
  const old = subject.fetchProfile('alice');
  await subject.started[0].promise;
  subject.switchTo('bob');
  subject.pending[0].resolve({ status: 'found', profile: { user_id: 'alice', marker: 'old' } });
  assert.equal(await old, null);
  assert.deepEqual(subject.events, []);
  assert.equal(subject.profileRef.current, null);
});

test('missing access token falls back to the owner snapshot without an anonymous profile request', async () => {
  const subject = profileFixture({ accessToken: null });
  const pending = subject.fetchProfile('alice');
  const outcome = await Promise.race([
    pending.then((value) => ({ done: true, value })),
    new Promise((resolve) => setTimeout(() => resolve({ done: false }), 1000)),
  ]);
  subject.pending[0].resolve({ status: 'missing' });
  assert.deepEqual(outcome, { done: true, value: { user_id: 'alice', marker: 'offline' } });
  assert.deepEqual(subject.restoreCalls, ['alice']);
});

test('A to B to A starts a fresh profile read and ignores the original A result', async () => {
  const subject = profileFixture();
  const old = subject.fetchProfile('alice');
  await subject.started[0].promise;
  subject.switchTo('bob'); subject.switchTo('alice');
  const current = subject.fetchProfile('alice');
  const freshStarted = await Promise.race([
    subject.started[1].promise.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 1000)),
  ]);
  subject.pending[1].resolve({ status: 'found', profile: { user_id: 'alice', marker: 'fresh' } });
  subject.pending[0].resolve({ status: 'found', profile: { user_id: 'alice', marker: 'old' } });
  const [oldResult, currentResult] = await Promise.all([old, current]);
  assert.equal(freshStarted, true);
  assert.equal(oldResult, null);
  assert.equal(currentResult.marker, 'fresh');
  assert.deepEqual(subject.events.map((entry) => entry.marker), ['fresh']);
});

test('a delayed token read cannot repopulate the cache after account change', async () => {
  const subject = tokenFixture();
  const pending = subject.getToken();
  await subject.started.promise;
  subject.switchTo('bob');
  subject.pending.resolve({ data: { session: makeSession('alice') }, error: null });
  assert.equal(await pending, null);
  assert.equal(subject.accessTokenRef.current, null);
});

test('a delayed token read is rejected after A to B to A', async () => {
  const subject = tokenFixture();
  const pending = subject.getToken();
  await subject.started.promise;
  subject.switchTo('bob'); subject.switchTo('alice');
  subject.pending.resolve({ data: { session: makeSession('alice') }, error: null });
  assert.equal(await pending, null);
  assert.equal(subject.accessTokenRef.current, null);
});

test('a current same-owner token read succeeds', async () => {
  const subject = tokenFixture();
  const pending = subject.getToken();
  await subject.started.promise;
  subject.pending.resolve({ data: { session: makeSession('alice') }, error: null });
  assert.equal(await pending, 'synthetic');
});

test('first launch obtains a same-owner SDK session when Chat admission is unavailable', async () => {
  const subject = tokenFixture({ userId: 'alice' });
  const pending = subject.getToken();
  await subject.started.promise;
  subject.pending.resolve({ data: { session: makeSession('alice') }, error: null });
  assert.equal(await pending, 'synthetic');
});

test('suspended Chat admission does not prevent same-owner SDK recovery', async () => {
  const subject = tokenFixture({ userId: 'alice', cachedToken: 'synthetic-stale' });
  const pending = subject.getToken();
  await subject.started.promise;
  subject.pending.resolve({ data: { session: makeSession('alice') }, error: null });
  assert.equal(await pending, 'synthetic');
});

test('SDK session errors remain observable when Chat admission is unavailable', async () => {
  const subject = tokenFixture({ userId: 'alice' });
  const pending = subject.getToken();
  await subject.started.promise;
  subject.pending.resolve({ data: { session: null }, error: new Error('synthetic offline') });
  await assert.rejects(pending, /synthetic offline/);
});

test('an owner snapshot for another account is not used as token authority', async () => {
  const subject = tokenFixture({ userId: 'bob', cachedToken: 'synthetic-alice' });
  subject.activate('alice', 'g1', 'synthetic-alice');
  const pending = subject.getToken();
  await subject.started.promise;
  subject.pending.resolve({ data: { session: makeSession('bob') }, error: null });
  assert.equal(await pending, 'synthetic');
});

test('a cached token from another owner is not reused', async () => {
  const subject = tokenFixture({ userId: 'bob', cachedToken: 'synthetic-alice-token' });
  subject.activate('bob', 'g2', 'synthetic-bob-token');
  assert.equal(await subject.getToken(), 'synthetic-bob-token');
});

test('the current owner token is reused and refreshed without trusting an older cache', async () => {
  const subject = tokenFixture({ userId: 'alice', cachedToken: 'synthetic-old-token' });
  subject.activate('alice', 'g1', 'synthetic-current-token');
  assert.equal(await subject.getToken(), 'synthetic-current-token');
  subject.activate('alice', 'g1', 'synthetic-refreshed-token');
  assert.equal(await subject.getToken(), 'synthetic-refreshed-token');
});

test('A to B to A reuses only the newly active A session token', async () => {
  const subject = tokenFixture({ userId: 'alice', cachedToken: 'synthetic-old-alice' });
  subject.activate('alice', 'g1', 'synthetic-old-alice');
  subject.switchTo('bob');
  subject.activate('bob', 'g2', 'synthetic-bob');
  assert.equal(await subject.getToken(), 'synthetic-bob');
  subject.switchTo('alice');
  subject.activate('alice', 'g3', 'synthetic-new-alice');
  assert.equal(await subject.getToken(), 'synthetic-new-alice');
});

test('sign-out prevents reuse of an otherwise cached token', async () => {
  const subject = tokenFixture({ userId: 'alice', cachedToken: 'synthetic-alice' });
  subject.activate('alice', 'g1', 'synthetic-alice');
  subject.signOut();
  assert.equal(await subject.getToken(), null);
});

test('the real native owner supplies refreshed and new-session tokens to the getter', async () => {
  const { createNativeSessionOwner } = require('../lib/auth/native-session-owner.ts');
  const native = createNativeSessionOwner(Date.now, { recoverableSuspension: true });
  const alice = '00000000-0000-4000-8000-000000000001';
  const bob = '00000000-0000-4000-8000-000000000002';
  const firstSession = '00000000-0000-4000-8000-000000000003';
  const nextSession = '00000000-0000-4000-8000-000000000004';
  const bobSession = '00000000-0000-4000-8000-000000000005';
  const synthetic = (id, sessionId, nonce) => `e30.${Buffer.from(JSON.stringify({
    sub: id, session_id: sessionId, exp: Math.floor(Date.now() / 1000) + 3600, nonce,
  })).toString('base64url')}.synthetic`;
  const first = synthetic(alice, firstSession, 1), refreshed = synthetic(alice, firstSession, 2);
  const bobToken = synthetic(bob, bobSession, 1), newAlice = synthetic(alice, nextSession, 1);
  native.accept({ user: { id: alice }, access_token: first });
  const subject = tokenFixture({ userId: alice, cachedToken: first, ownerOverride: native.owner });
  assert.equal(await subject.getToken(), first);
  native.accept({ user: { id: alice }, access_token: refreshed });
  assert.equal(await subject.getToken(), refreshed);
  subject.switchTo(bob); native.accept({ user: { id: bob }, access_token: bobToken });
  assert.equal(await subject.getToken(), bobToken);
  subject.switchTo(alice); native.accept({ user: { id: alice }, access_token: newAlice });
  assert.equal(await subject.getToken(), newAlice);
  subject.signOut(); native.invalidate();
  assert.equal(await subject.getToken(), null);
});

test('SDK fallback refuses a session user paired with a different token subject', async () => {
  const { createNativeSessionOwner } = require('../lib/auth/native-session-owner.ts');
  const native = createNativeSessionOwner(Date.now, { recoverableSuspension: true });
  const alice = '00000000-0000-4000-8000-000000000001';
  const bob = '00000000-0000-4000-8000-000000000002';
  const sid = '00000000-0000-4000-8000-000000000003';
  const subject = boundTokenFixture(native, alice);
  const pending = subject.getToken();
  await subject.started.promise;
  subject.pending.resolve({ data: { session: syntheticBoundSession(alice, bob, sid) }, error: null });
  assert.equal(await pending, null);
  assert.equal(subject.accessTokenRef.current, null);
});

test('SDK fallback refuses a session already retired by the native owner', async () => {
  const { createNativeSessionOwner } = require('../lib/auth/native-session-owner.ts');
  const native = createNativeSessionOwner(Date.now, { recoverableSuspension: true });
  const alice = '00000000-0000-4000-8000-000000000001';
  const sid = '00000000-0000-4000-8000-000000000003';
  const session = syntheticBoundSession(alice, alice, sid);
  native.accept(session); native.invalidate();
  const subject = boundTokenFixture(native, alice);
  const pending = subject.getToken();
  await subject.started.promise;
  subject.pending.resolve({ data: { session }, error: null });
  assert.equal(await pending, null);
});

test('SDK fallback allows the current session after recoverable suspension', async () => {
  const { createNativeSessionOwner } = require('../lib/auth/native-session-owner.ts');
  const native = createNativeSessionOwner(Date.now, { recoverableSuspension: true });
  const alice = '00000000-0000-4000-8000-000000000001';
  const sid = '00000000-0000-4000-8000-000000000003';
  const session = syntheticBoundSession(alice, alice, sid);
  native.accept(session); native.accept(null);
  const subject = boundTokenFixture(native, alice);
  const pending = subject.getToken();
  await subject.started.promise;
  subject.pending.resolve({ data: { session }, error: null });
  assert.equal(await pending, session.access_token);
});

test('SDK fallback accepts a bound session on first launch before owner admission', async () => {
  const { createNativeSessionOwner } = require('../lib/auth/native-session-owner.ts');
  const native = createNativeSessionOwner(Date.now, { recoverableSuspension: true });
  const alice = '00000000-0000-4000-8000-000000000001';
  const sid = '00000000-0000-4000-8000-000000000003';
  const session = syntheticBoundSession(alice, alice, sid);
  const subject = boundTokenFixture(native, alice);
  const pending = subject.getToken();
  await subject.started.promise;
  subject.pending.resolve({ data: { session }, error: null });
  assert.equal(await pending, session.access_token);
});

test('a legacy Fast Refresh singleton without a retirement check fails closed', async () => {
  const { createNativeSessionOwner } = require('../lib/auth/native-session-owner.ts');
  const native = createNativeSessionOwner(Date.now, { recoverableSuspension: true });
  const legacy = { owner: native.owner };
  const alice = '00000000-0000-4000-8000-000000000001';
  const sid = '00000000-0000-4000-8000-000000000003';
  const session = syntheticBoundSession(alice, alice, sid);
  const subject = boundTokenFixture(legacy, alice);
  const pending = subject.getToken();
  await subject.started.promise;
  subject.pending.resolve({ data: { session }, error: null });
  assert.equal(await pending, null);
});

test('a legacy singleton can still provide its currently admitted owner token', async () => {
  const { createNativeSessionOwner } = require('../lib/auth/native-session-owner.ts');
  const native = createNativeSessionOwner(Date.now, { recoverableSuspension: true });
  const alice = '00000000-0000-4000-8000-000000000001';
  const sid = '00000000-0000-4000-8000-000000000003';
  const session = syntheticBoundSession(alice, alice, sid);
  native.accept(session);
  const subject = boundTokenFixture({ owner: native.owner }, alice);
  assert.equal(await subject.getToken(), session.access_token);
});
