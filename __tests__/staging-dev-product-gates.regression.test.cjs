const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const entry = fs.readFileSync('index.js', 'utf8');
const compile = path => ts.transpileModule(fs.readFileSync(path, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const policySource = compile('features/connect/config/connect-runtime-policy.ts');
const routingSource = compile('lib/notifications/notification-routing.ts');

function policy(env) {
  const exports = {};
  vm.runInNewContext(policySource, { exports, module: { exports }, URL, process: { env },
    require: () => ({ connectFeatureFlags: {} }) });
  return exports;
}

function start(env) {
  const loaded = [], calls = [];
  const modules = {
    './config/app-identity': { APP_VARIANT: 'staging' },
    '@stream-io/video-react-native-sdk': { StreamVideoRN: {
      setRingingCallLifecycleHooks: () => calls.push('hooks'), setPushConfig: () => calls.push('push'),
    } },
    './features/live/media/stream-video-background-client': {},
    './features/connect/media/native-ringing-guard': {},
    './features/connect/application/native-incoming-bootstrap': { getConnectIncomingConfig: () => ({ enabled: false, android: {}, ios: {} }) },
    './lib/notifications/chat-delivery-background-task': {},
    'expo-router/entry': {},
  };
  vm.runInNewContext(entry, { process: { env }, require(name) { loaded.push(name); assert.ok(Object.hasOwn(modules, name)); return modules[name]; } });
  return { loaded, calls };
}

test('shared provider bootstrap stays unloaded only when both products are disabled', () => {
  for (const [connect, live, loadsStream] of [
    ['false', 'false', false], ['false', 'true', true], ['true', 'false', true], ['true', 'true', true],
    [undefined, undefined, true],
  ]) {
    const result = start({ EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: connect, EXPO_PUBLIC_LIVE_PRODUCT_ENABLED: live });
    assert.equal(result.loaded.includes('@stream-io/video-react-native-sdk'), loadsStream);
    assert.equal(result.calls.length, loadsStream ? 2 : 0);
    assert.equal(result.loaded.at(-1), 'expo-router/entry');
  }
});

test('disabled Connect cannot be enabled with an explicit runtime policy', () => {
  const identity = { development: true, platform: 'ios', variant: 'staging', environment: 'staging',
    bundleIdentifier: 'com.aduboffour.betweener.staging', supabaseUrl: 'https://xsgzxadwuxuziubglvps.supabase.co' };
  const allow = { ui: true, nativeRuntime: true, videoTransport: true };
  const flags = { nativeSafetyOwner: true, videoCalling: true };
  const disabled = policy({ EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: 'false' });
  const availability = disabled.connectRuntimeAvailability(identity, allow, flags);
  assert.equal(availability.ui, false);
  assert.equal(availability.runtime, false);
  assert.equal(availability.video, false);
  const enabled = policy({});
  assert.equal(enabled.connectRuntimeAvailability(identity, allow, flags).runtime, true);
});

test('disabled product notifications and direct links do not route while chat still works', () => {
  const env = { EXPO_PUBLIC_ENVIRONMENT: 'staging', EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: 'false', EXPO_PUBLIC_LIVE_PRODUCT_ENABLED: 'false' };
  const exports = {};
  vm.runInNewContext(routingSource, { exports, module: { exports }, process: { env }, require(name) {
    if (name === '@react-native-async-storage/async-storage') return {};
    if (name.includes('connect-runtime-policy')) return policy(env);
    if (name.includes('notification-binding')) return require('../features/connect/domain/notification-binding.ts');
    throw Error(`Unexpected routing dependency: ${name}`);
  } });
  for (const data of [{ type: 'live_now', session_id: 'session' }, { type: 'circle_live_now', circle_id: 'circle' },
    { type: 'connect_voice_incoming', call_id: 'call' }, { route: '/connect/voice' }, { route: '/live/session' }]) {
    assert.equal(exports.buildNotificationRoute({ actionIdentifier: 'DEFAULT', data }), null);
  }
  assert.equal(exports.buildNotificationRoute({ actionIdentifier: 'DEFAULT', data: { type: 'message', profile_id: 'peer' } }).pathname, '/chat/[id]');
});
