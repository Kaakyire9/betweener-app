const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const { createInstallationIdLookup } = require('../lib/notifications/installation-id.ts');

const sourcePath = 'lib/notifications/push.ts';
const compiled = ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;

const identities = {
  production: {
    variant: 'production',
    bundleIdentifier: 'com.aduboffour.betweener',
    projectId: '7de6cdc4-8616-446f-99de-82764af3a7e6',
    supabaseProjectRef: 'jbyblhithbqwojhwlenv',
  },
  staging: {
    variant: 'staging',
    bundleIdentifier: 'com.aduboffour.betweener.staging',
    projectId: '7f38a835-2da7-419b-a20b-e1a12e021547',
    supabaseProjectRef: 'xsgzxadwuxuziubglvps',
  },
};
const installationId = '997be44e-7dc0-4772-a1d7-5e918d2a71dd';
const freshInstallationId = '44786131-b54e-48f1-97a2-126d7851e21b';
const testToken = 'ExponentPushToken[synthetic_A]';
const rotatedToken = 'ExponentPushToken[synthetic_B]';
const userA = '2188b84d-f198-4891-9bde-1ca0df65cdfe';
const userB = 'a7394bf5-842d-4daa-96fe-8ff4acd70107';

function deferred() {
  let resolve;
  const promise = new Promise((complete) => { resolve = complete; });
  return { promise, resolve };
}

function pushFixture({
  variant = 'production',
  platform = 'ios',
  nativeAppId,
  easProjectId,
  extraProjectId,
  embeddedProjectId,
  embeddedSupabaseRef,
  supabaseUrl,
  token = testToken,
  store = new Map(),
  uuid = installationId,
  getToken,
  getPermission,
  permission = { granted: true, canAskAgain: true },
  permissionAfterRequest = permission,
  requestPermission,
  nativeBuildVersion = '1.2.0',
  rpcResult = async () => ({ error: null }),
} = {}) {
  const identity = identities[variant];
  const operations = [];
  const lifecycle = [];
  let currentToken = token;
  let currentPermission = permission;
  let currentSession = { authenticated: true, userId: userA, generation: 'auth-epoch-1' };
  let tokenListener;
  let appStateListener;
  const observed = new Map();
  const subscribedOwners = new Set();
  function record(operation) {
    operations.push(operation);
    observed.get(operation[0])?.shift()?.(operation);
  }
  const owner = {
    snapshot: () => currentSession,
    accessToken(snapshot) {
      assert.ok(snapshot);
      if (snapshot.userId !== currentSession?.userId || snapshot.generation !== currentSession?.generation) {
        throw Error('synthetic_owner_retired');
      }
      return currentSession.accessToken ?? `synthetic-token-for-${snapshot.generation}`;
    },
    subscribe(listener) {
      subscribedOwners.add(listener);
      return () => subscribedOwners.delete(listener);
    },
  };
  function sessionBoundClient(accessToken) {
    return {
      async rpc(name, args) {
        const jwt = accessToken();
        record(['rpc', name, structuredClone(args), jwt]);
        return rpcResult(name, args);
      },
      from(table) {
        const filters = {};
        let abortSignal;
        const query = {
          delete: () => query,
          eq(name, value) {
            filters[name] = value;
            return query;
          },
          abortSignal(signal) {
            abortSignal = signal;
            return query;
          },
          then(resolve, reject) {
            return Promise.resolve().then(() => {
              assert.equal(abortSignal?.aborted, false);
              record(['delete', table, structuredClone(filters), accessToken()]);
              return { error: null };
            }).then(resolve, reject);
          },
        };
        return query;
      },
    };
  }
  const notifications = {
    setNotificationHandler() {},
    setNotificationChannelAsync: async () => {},
    setNotificationCategoryAsync: async () => {},
    AndroidImportance: { MAX: 5 },
    async getPermissionsAsync() {
      if (!getPermission) return currentPermission;
      record(['permission-read']);
      return getPermission();
    },
    async requestPermissionsAsync() {
      record(['permission-request']);
      currentPermission = requestPermission ? await requestPermission() : permissionAfterRequest;
      return currentPermission;
    },
    async getExpoPushTokenAsync(options) {
      record(['expo-token', options.projectId, ...(options.devicePushToken ? [structuredClone(options.devicePushToken)] : [])]);
      return getToken ? getToken(options) : { data: currentToken };
    },
    addPushTokenListener(listener) {
      tokenListener = listener;
      return { remove() { if (tokenListener === listener) tokenListener = undefined; } };
    },
    async dismissAllNotificationsAsync() { lifecycle.push('dismissed'); },
  };
  const nativeConstants = {
    easConfig: { projectId: easProjectId ?? identity.projectId },
    expoConfig: {
      extra: {
        appIdentity: {
          ...identity,
          easProjectId: embeddedProjectId ?? identity.projectId,
          supabaseProjectRef: embeddedSupabaseRef ?? identity.supabaseProjectRef,
        },
        eas: { projectId: extraProjectId ?? identity.projectId },
      },
    },
    nativeAppVersion: nativeBuildVersion,
  };
  const secure = {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 3,
    async getItemAsync(key) { return store.get(key) ?? null; },
    async setItemAsync(key, value, options) {
      assert.equal(options.keychainAccessible, secure.WHEN_UNLOCKED_THIS_DEVICE_ONLY);
      store.set(key, value);
    },
  };
  const supabase = sessionBoundClient(() => 'unbound-rpc');
  supabase.auth = {
    getSession: async () => ({
      data: { session: currentSession ? { user: { id: currentSession.userId } } : null },
    }),
  };
  const imports = new Map([
    ['expo-application', { applicationId: nativeAppId ?? identity.bundleIdentifier }],
    ['expo-constants', nativeConstants],
    ['expo-crypto', { randomUUID: () => uuid }],
    ['expo-device', { isDevice: true }],
    ['expo-notifications', notifications],
    ['expo-secure-store', secure],
    ['react-native', {
      Platform: { OS: platform },
      AppState: {
        currentState: 'active',
        addEventListener(event, listener) {
          assert.equal(event, 'change');
          appStateListener = listener;
          return { remove() { if (appStateListener === listener) appStateListener = undefined; } };
        },
      },
    }],
    ['@/lib/supabase', {
      supabase, ensureFreshSession: async () => currentSession ? 'ok' : 'no_session',
      createSessionBoundDataClient: sessionBoundClient,
    }],
    ['@/lib/auth/application-chat-owner', { getApplicationChatSession: () => ({ owner }) }],
    ['@/lib/auth/application-native-owner', { getApplicationNativeSession: () => ({ owner }) }],
    ['@/lib/telemetry/sentry', { captureMessage: (name, info) => lifecycle.push([name, info]) }],
    ['./installation-id', { createInstallationIdLookup }],
    ['./push-registration-events', {
      notifyPushRegistration: (user, installation) => record(['notified', user, installation]),
    }],
  ]);
  const exports = {};
  runInNewContext(compiled, {
    exports, AbortController, URL, process: { env: {
      EXPO_PUBLIC_SUPABASE_URL: supabaseUrl ?? `https://${identity.supabaseProjectRef}.supabase.co`,
    } },
    console: { log() {}, warn() {} },
    setTimeout(callback, delay) {
      const timer = setTimeout(callback, delay);
      timer.unref();
      return timer;
    },
    clearTimeout,
    require(name) {
      assert.ok(imports.has(name), `Unexpected application dependency ${name}`);
      return imports.get(name);
    },
  }, { filename: sourcePath });

  return {
    code: exports, operations, lifecycle, store,
    setToken(nextToken) { currentToken = nextToken; },
    nativeTokenChange() { return tokenListener?.({ data: 'synthetic-native-token', type: platform }); },
    changeAppState(state) { return appStateListener?.(state); },
    nextOperation(kind) {
      const pending = deferred();
      if (!observed.has(kind)) observed.set(kind, []);
      observed.get(kind).push(pending.resolve);
      return pending.promise;
    },
    setSession(session) {
      currentSession = session;
      [...subscribedOwners].forEach((listener) => listener());
    },
    registrations: () => operations.filter(([kind]) => kind === 'rpc'),
  };
}

test('production iOS registers the exact authenticated v2 application and installation tuple', async () => {
  const fixture = pushFixture();
  await fixture.code.registerPushToken(userA);
  assert.deepEqual(fixture.operations, [
    ['expo-token', identities.production.projectId],
    ['rpc', 'upsert_push_token_v2', {
      p_user_id: userA, p_token: testToken, p_platform: 'ios',
      p_device_id: installationId, p_app_version: '1.2.0', p_app_environment: 'production',
      p_application_id: identities.production.bundleIdentifier,
      p_expo_project_id: identities.production.projectId, p_installation_id: installationId,
    }, 'synthetic-token-for-auth-epoch-1'],
    ['notified', userA, installationId],
  ]);
});

test('staging Android retains the stage project and isolated device identity', async () => {
  const fixture = pushFixture({ variant: 'staging', platform: 'android' });
  await fixture.code.registerPushToken(userA);
  const [registration] = fixture.registrations();
  assert.equal(registration[1], 'upsert_push_token_v2');
  assert.deepEqual(registration[2], {
    p_user_id: userA, p_token: testToken, p_platform: 'android',
    p_device_id: installationId, p_app_version: '1.2.0', p_app_environment: 'staging',
    p_application_id: identities.staging.bundleIdentifier,
    p_expo_project_id: identities.staging.projectId, p_installation_id: installationId,
  });
  assert.deepEqual([...fixture.store.keys()], [`betweener.push.installation-id.${identities.staging.bundleIdentifier}`]);
});

test('mismatched native application, Supabase URL or Expo project never mints or registers a token', async () => {
  for (const mismatch of [
    { nativeAppId: identities.staging.bundleIdentifier },
    { supabaseUrl: `https://${identities.staging.supabaseProjectRef}.supabase.co` },
    { easProjectId: identities.staging.projectId },
    { extraProjectId: identities.staging.projectId },
    { embeddedProjectId: identities.staging.projectId },
    { embeddedSupabaseRef: identities.staging.supabaseProjectRef },
    { supabaseUrl: `http://${identities.production.supabaseProjectRef}.supabase.co` },
  ]) {
    const fixture = pushFixture(mismatch);
    await fixture.code.registerPushToken(userA);
    assert.deepEqual(fixture.operations, [], JSON.stringify(mismatch));
  }
});

test('the current account is checked before an Expo token request', async () => {
  const fixture = pushFixture();
  await fixture.code.registerPushToken(userB);
  assert.deepEqual(fixture.operations, []);
});

test('switching accounts during native token lookup retires the old registration', async () => {
  const request = deferred();
  const reply = deferred();
  const fixture = pushFixture({ getToken: () => { request.resolve(); return reply.promise; } });
  const registering = fixture.code.registerPushToken(userA);
  await request.promise;
  fixture.setSession({ authenticated: true, userId: userB, generation: 'auth-epoch-2' });
  reply.resolve({ data: testToken });
  await registering;
  assert.deepEqual(fixture.operations, [['expo-token', identities.production.projectId]]);
});

test('returning to an account cannot revive its earlier session generation', async () => {
  const request = deferred();
  const reply = deferred();
  let tokenRequests = 0;
  const fixture = pushFixture({
    getToken() {
      if (++tokenRequests > 1) return { data: rotatedToken };
      request.resolve();
      return reply.promise;
    },
  });
  const oldRegistration = fixture.code.registerPushToken(userA);
  await request.promise;
  fixture.setSession({ authenticated: true, userId: userB, generation: 'auth-epoch-2' });
  fixture.setSession({ authenticated: true, userId: userA, generation: 'auth-epoch-3' });
  await fixture.code.registerPushToken(userA);
  reply.resolve({ data: testToken });
  await oldRegistration;
  assert.deepEqual(fixture.registrations().map(([, , args, jwt]) => [args.p_token, jwt]), [
    [rotatedToken, 'synthetic-token-for-auth-epoch-3'],
  ]);
});

test('a same-session refresh uses the current authenticated bearer', async () => {
  const request = deferred();
  const reply = deferred();
  const fixture = pushFixture({ getToken: () => { request.resolve(); return reply.promise; } });
  const registering = fixture.code.registerPushToken(userA);
  await request.promise;
  fixture.setSession({
    authenticated: true, userId: userA, generation: 'auth-epoch-1', accessToken: 'refreshed-synthetic-bearer',
  });
  reply.resolve({ data: testToken });
  await registering;
  assert.equal(fixture.registrations()[0][3], 'refreshed-synthetic-bearer');
});

test('a registration response that arrives after logout cannot notify a prior owner', async () => {
  const request = deferred();
  const reply = deferred();
  const fixture = pushFixture({ rpcResult: () => { request.resolve(); return reply.promise; } });
  const registering = fixture.code.registerPushToken(userA);
  await request.promise;
  fixture.setSession(null);
  reply.resolve({ error: null });
  await registering;
  assert.equal(fixture.registrations().length, 1);
  assert.equal(fixture.operations.some(([kind]) => kind === 'notified'), false);
});

test('rolled Expo tokens reuse the installation and a fresh secure store starts a new one', async () => {
  const first = pushFixture();
  await first.code.registerPushToken(userA);
  first.setToken(rotatedToken);
  await first.code.registerPushToken(userA);
  assert.deepEqual(first.registrations().map(([, , args]) => [args.p_installation_id, args.p_token]), [
    [installationId, testToken], [installationId, rotatedToken],
  ]);

  const reinstalled = pushFixture({ uuid: freshInstallationId });
  await reinstalled.code.registerPushToken(userA);
  assert.equal(reinstalled.registrations()[0][2].p_installation_id, freshInstallationId);
});

test('an active listener forwards the rolled native token and is removed on cleanup', async () => {
  const fixture = pushFixture();
  const initial = fixture.nextOperation('notified');
  const stop = fixture.code.startPushRegistration(userA);
  await initial;

  fixture.setToken(rotatedToken);
  const updated = fixture.nextOperation('notified');
  fixture.nativeTokenChange();
  await updated;
  assert.deepEqual(fixture.operations.filter(([kind]) => kind === 'expo-token'), [
    ['expo-token', identities.production.projectId],
    ['expo-token', identities.production.projectId, { data: 'synthetic-native-token', type: 'ios' }],
  ]);
  assert.equal(fixture.registrations().at(-1)[2].p_token, rotatedToken);
  stop();
  fixture.nativeTokenChange();
  assert.equal(fixture.registrations().length, 2);
});

test('first permission check waits for the matching owner and is not repeated on recovery or account switch', async () => {
  const fixture = pushFixture({
    permission: { granted: false, canAskAgain: true },
    permissionAfterRequest: { granted: true, canAskAgain: true },
  });
  fixture.setSession(null);
  const stop = fixture.code.startPushRegistration(userA);
  fixture.setSession({ authenticated: true, userId: userB, generation: 'auth-epoch-b' });
  assert.equal(fixture.operations.length, 0);
  const notified = fixture.nextOperation('notified');
  fixture.setSession({ authenticated: true, userId: userA, generation: 'auth-epoch-a' });
  await notified;
  assert.equal(fixture.operations.filter(([kind]) => kind === 'permission-request').length, 1);
  assert.equal(fixture.registrations().at(-1)[2].p_user_id, userA);

  const refreshed = fixture.nextOperation('notified');
  fixture.changeAppState('active');
  await refreshed;
  fixture.setSession({ authenticated: true, userId: userB, generation: 'auth-epoch-b2' });
  stop();
  const switched = fixture.nextOperation('notified');
  const stopB = fixture.code.startPushRegistration(userB);
  await switched;
  stopB();
  assert.equal(fixture.operations.filter(([kind]) => kind === 'permission-request').length, 1);
  assert.equal(fixture.registrations().at(-1)[2].p_user_id, userB);
});

test('a replacement attempt retains the first permission request while an older check is pending', async () => {
  const pending = deferred();
  let reads = 0;
  const fixture = pushFixture({
    getPermission: () => ++reads === 1 ? pending.promise : { granted: false, canAskAgain: true },
    permissionAfterRequest: { granted: true, canAskAgain: true },
  });
  const firstRead = fixture.nextOperation('permission-read');
  const stop = fixture.code.startPushRegistration(userA);
  await firstRead;
  const notified = fixture.nextOperation('notified');
  fixture.changeAppState('active');
  await notified;
  pending.resolve({ granted: false, canAskAgain: true });
  stop();
  assert.equal(fixture.operations.filter(([kind]) => kind === 'permission-request').length, 1);
  assert.equal(fixture.registrations().length, 1);
});

test('account switch during an in-flight native permission prompt waits without prompting twice', async () => {
  const pending = deferred();
  const fixture = pushFixture({
    permission: { granted: false, canAskAgain: true },
    requestPermission: () => pending.promise,
  });
  const prompted = fixture.nextOperation('permission-request');
  const stopA = fixture.code.startPushRegistration(userA);
  await prompted;
  fixture.setSession({ authenticated: true, userId: userB, generation: 'auth-epoch-b' });
  stopA();
  const notified = fixture.nextOperation('notified');
  const stopB = fixture.code.startPushRegistration(userB);
  pending.resolve({ granted: true, canAskAgain: true });
  await notified;
  stopB();
  assert.equal(fixture.operations.filter(([kind]) => kind === 'permission-request').length, 1);
  assert.equal(fixture.registrations().length, 1);
  assert.equal(fixture.registrations()[0][2].p_user_id, userB);
});

test('foreground refresh during a native permission prompt registers after the shared result', async () => {
  const pending = deferred();
  const fixture = pushFixture({
    permission: { granted: false, canAskAgain: true },
    requestPermission: () => pending.promise,
  });
  const prompted = fixture.nextOperation('permission-request');
  const stop = fixture.code.startPushRegistration(userA);
  await prompted;
  const notified = fixture.nextOperation('notified');
  fixture.changeAppState('active');
  pending.resolve({ granted: true, canAskAgain: true });
  await notified;
  stop();
  assert.equal(fixture.operations.filter(([kind]) => kind === 'permission-request').length, 1);
  assert.equal(fixture.registrations().length, 1);
  assert.equal(fixture.registrations()[0][2].p_user_id, userA);
});

test('a permission read started during a prompt cannot overwrite its newer result', async () => {
  const pendingPrompt = deferred();
  const pendingRead = deferred();
  let reads = 0;
  const fixture = pushFixture({
    getPermission: () => ++reads === 1
      ? { granted: false, canAskAgain: true }
      : pendingRead.promise,
    requestPermission: () => pendingPrompt.promise,
  });
  const prompted = fixture.nextOperation('permission-request');
  const stop = fixture.code.startPushRegistration(userA);
  await prompted;
  const secondRead = fixture.nextOperation('permission-read');
  const notified = fixture.nextOperation('notified');
  fixture.changeAppState('active');
  await secondRead;
  pendingPrompt.resolve({ granted: true, canAskAgain: true });
  await new Promise(resolve => setImmediate(resolve));
  pendingRead.resolve({ granted: false, canAskAgain: true });
  await notified;
  stop();
  assert.equal(fixture.operations.filter(([kind]) => kind === 'permission-request').length, 1);
  assert.equal(fixture.registrations().length, 1);
});

test('a denied in-flight prompt is not repeated on an overlapping account switch', async () => {
  const pendingPrompt = deferred();
  const pendingRead = deferred();
  let reads = 0;
  const fixture = pushFixture({
    getPermission: () => ++reads === 1
      ? { granted: false, canAskAgain: true }
      : pendingRead.promise,
    requestPermission: () => pendingPrompt.promise,
  });
  const prompted = fixture.nextOperation('permission-request');
  const stopA = fixture.code.startPushRegistration(userA);
  await prompted;
  fixture.setSession({ authenticated: true, userId: userB, generation: 'auth-epoch-b' });
  stopA();
  const secondRead = fixture.nextOperation('permission-read');
  const stopB = fixture.code.startPushRegistration(userB);
  await secondRead;
  pendingPrompt.resolve({ granted: false, canAskAgain: true });
  await new Promise(resolve => setImmediate(resolve));
  pendingRead.resolve({ granted: false, canAskAgain: true });
  await new Promise(resolve => setImmediate(resolve));
  stopB();
  assert.equal(fixture.operations.filter(([kind]) => kind === 'permission-request').length, 1);
  assert.equal(fixture.registrations().length, 0);
});

test('returning to the foreground retries an unavailable v2 registration without falling back', async () => {
  let unavailable = true;
  const fixture = pushFixture({
    rpcResult: async () => ({
      error: unavailable ? { code: 'PGRST202', message: 'RPC unavailable' } : null,
    }),
  });
  const attempt = fixture.nextOperation('rpc');
  const stop = fixture.code.startPushRegistration(userA);
  await attempt;

  unavailable = false;
  const notified = fixture.nextOperation('notified');
  fixture.changeAppState('background');
  fixture.changeAppState('active');
  await notified;
  stop();
  assert.deepEqual(fixture.registrations().map(([, name]) => name), ['upsert_push_token_v2', 'upsert_push_token_v2']);
});

test('old backend, denied provenance and installation conflict produce no downgrade or success event', async () => {
  for (const [code, message] of [
    ['PGRST202', 'RPC unavailable'],
    ['42501', 'not_authorized'],
    ['22023', 'push_application_provenance_mismatch'],
    ['22023', 'push_token_ownership_conflict'],
  ]) {
    const fixture = pushFixture({ rpcResult: async () => ({ error: { code, message } }) });
    await fixture.code.registerPushToken(userA);
    assert.deepEqual(fixture.registrations().map(([, name]) => name), ['upsert_push_token_v2'], code);
    assert.equal(fixture.operations.some(([kind]) => kind === 'notified'), false);
  }
});

test('unregister waits for the attempted upsert and deletes only the current owner installation', async () => {
  const request = deferred();
  const reply = deferred();
  const fixture = pushFixture({ rpcResult: () => { request.resolve(); return reply.promise; } });
  const registering = fixture.code.registerPushToken(userA);
  await request.promise;
  const unregistering = fixture.code.unregisterPushToken(userA);
  assert.equal(fixture.operations.some(([kind]) => kind === 'delete'), false);
  reply.resolve({ error: null });
  await Promise.all([registering, unregistering]);

  assert.deepEqual(fixture.operations.filter(([kind]) => kind === 'delete'), [
    ['delete', 'push_tokens', {
      user_id: userA, app_environment: 'production', application_id: identities.production.bundleIdentifier,
      expo_project_id: identities.production.projectId, installation_id: installationId,
    }, 'synthetic-token-for-auth-epoch-1'],
  ]);
  assert.equal(fixture.operations.some(([kind]) => kind === 'notified'), false);
});

test('unregistering a previous account cannot delete the replacement account installation', async () => {
  const fixture = pushFixture();
  await fixture.code.registerPushToken(userA);
  fixture.setSession({ authenticated: true, userId: userB, generation: 'auth-epoch-2' });
  await fixture.code.unregisterPushToken(userA);
  await fixture.code.registerPushToken(userB);
  assert.equal(fixture.operations.some(([kind]) => kind === 'delete'), false);
  assert.deepEqual(fixture.registrations().map(([, , args, jwt]) => [args.p_user_id, jwt]), [
    [userA, 'synthetic-token-for-auth-epoch-1'],
    [userB, 'synthetic-token-for-auth-epoch-2'],
  ]);
});

test('revoked native permission invalidates the scoped installation without minting a token', async () => {
  const key = `betweener.push.installation-id.${identities.production.bundleIdentifier}`;
  const fixture = pushFixture({
    permission: { granted: false, canAskAgain: false },
    store: new Map([[key, installationId]]),
  });
  await fixture.code.registerPushToken(userA);
  assert.deepEqual(fixture.operations, [
    ['delete', 'push_tokens', {
      user_id: userA, app_environment: 'production',
      application_id: identities.production.bundleIdentifier, expo_project_id: identities.production.projectId,
      installation_id: installationId,
    }, 'synthetic-token-for-auth-epoch-1'],
  ]);
});

test('logout without a stored installation does not create an ID or call the server', async () => {
  const fixture = pushFixture({ store: new Map() });
  await fixture.code.unregisterPushToken(userA);
  assert.equal(fixture.store.size, 0);
  assert.deepEqual(fixture.operations, []);
});

test('common sign-out proceeds after failed revocation and other-session sign-out keeps this installation', async () => {
  const authSource = ts.transpileModule(readFileSync('lib/auth/sign-out-session.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const events = [];
  const imports = new Map([
    ['@/lib/subscriptions', {
      detachRevenueCatIdentity: () => {},
      blockRevenueCatIdentityAccess: () => {},
    }],
    ['@/lib/supabase', { supabase: { auth: {
      async signOut(options) { events.push(['sign-out', options.scope]); return { error: null }; },
    } } }],
    ['@/lib/notifications/push', {
      async unregisterPushToken() { events.push(['revoke']); throw Error('synthetic_offline'); },
    }],
    ['@/lib/auth/auth-monetization-lifecycle', require('../lib/auth/auth-monetization-lifecycle.ts')],
    ['@/lib/telemetry/logger', { logger: { warn: () => {} } }],
  ]);
  const exports = {};
  runInNewContext(authSource, { exports, require: name => imports.get(name) });
  await exports.signOutSupabaseSession({ scope: 'local' });
  await exports.signOutSupabaseSession({ scope: 'others' });
  assert.deepEqual(events, [['revoke'], ['sign-out', 'local'], ['sign-out', 'others']]);
});
