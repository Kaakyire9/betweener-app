const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const entry = fs.readFileSync('index.js', 'utf8');

function start(variant, incomingEnabled = false, env = {}) {
  const loaded = [];
  const calls = [];
  const backgroundClient = {};
  const modules = {
    './config/app-identity': { APP_VARIANT: variant },
    '@stream-io/video-react-native-sdk': { StreamVideoRN: {
      setRingingCallLifecycleHooks: value => calls.push(['hooks', value]),
      setPushConfig: value => calls.push(['push', value]),
    } },
    './features/live/media/stream-video-background-client': { getStreamVideoBackgroundClient: () => backgroundClient },
    './features/connect/media/native-ringing-guard': { assertConnectRingingOwner: () => {} },
    './features/connect/application/native-incoming-bootstrap': {
      getConnectIncomingConfig: () => ({ enabled: incomingEnabled, android: {}, ios: {} }),
      handleConnectNativeCallAction: () => {},
    },
    './lib/notifications/chat-delivery-background-task': {},
    'expo-router/entry': {},
  };
  vm.runInNewContext(entry, { process: { env }, require(name) {
    loaded.push(name);
    assert.ok(Object.hasOwn(modules, name), `Unexpected import: ${name}`);
    return modules[name];
  } });
  return { loaded, calls, backgroundClient };
}

test('production retains the existing Stream initialization even when staging switches are off', async () => {
  const { loaded, calls, backgroundClient } = start('production', false, {
    EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: 'false', EXPO_PUBLIC_LIVE_PRODUCT_ENABLED: 'false',
  });
  assert.deepEqual(loaded, ['./config/app-identity', './lib/notifications/chat-delivery-background-task', '@stream-io/video-react-native-sdk',
    './features/live/media/stream-video-background-client', './features/connect/media/native-ringing-guard',
    './features/connect/application/native-incoming-bootstrap', 'expo-router/entry']);
  assert.deepEqual(calls.map(([kind]) => kind), ['hooks', 'push']);
  assert.equal(calls[1][1].android.enableOngoingCalls, true);
  assert.equal(calls[1][1].ios.enableOngoingCalls, true);
  assert.equal(calls[1][1].android.pushProviderName, undefined);
  assert.equal(calls[1][1].ios.pushProviderName, undefined);
  assert.equal(await calls[1][1].createStreamVideoClient(), backgroundClient);
});

test('staging retains its existing native calling configuration', async () => {
  const { loaded, calls, backgroundClient } = start('staging', true);
  assert.ok(loaded.includes('@stream-io/video-react-native-sdk'));
  assert.equal(loaded.at(-1), 'expo-router/entry');
  assert.deepEqual(calls.map(([kind]) => kind), ['hooks', 'push']);
  assert.equal(calls[1][1].deviceRegistration, 'manual');
  assert.equal(await calls[1][1].createStreamVideoClient(), backgroundClient);
});

test('production notification routing suppresses Connect and Live while retaining chat', () => {
  const ts = require('typescript');
  const code = ts.transpileModule(fs.readFileSync('lib/notifications/notification-routing.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports, module: { exports }, process: { env: { EXPO_PUBLIC_ENVIRONMENT: 'production' } },
    require(name) {
      if (name === '@react-native-async-storage/async-storage') return {};
      if (name.includes('connect-runtime-policy')) return { connectProductPolicy: { ui: true } };
      if (name.includes('notification-binding')) return require('../features/connect/domain/notification-binding.ts');
      throw Error(`Unexpected routing dependency: ${name}`);
    },
  });
  for (const data of [
    { type: 'live_now', session_id: 'session' },
    { type: 'circle_live_now', circle_id: 'circle', session_id: 'session' },
    { type: 'connect_voice_incoming', call_id: 'call' },
    { route: '/live/session' },
    { route: '/connect/voice' },
  ]) assert.equal(exports.buildNotificationRoute({ actionIdentifier: 'DEFAULT', data }), null);
  assert.equal(exports.buildNotificationRoute({ actionIdentifier: 'DEFAULT', data: { type: 'message', profile_id: 'peer' } }).pathname, '/chat/[id]');
});
