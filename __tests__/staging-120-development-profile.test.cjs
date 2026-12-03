const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const eas = require('../eas.json');
const packageJson = require('../package.json');
const { expoStartArgs, prepareEnvironment } = require('../scripts/start-staging-120.cjs');
const profile = eas.build.development120;
const switches = {
  APP_VARIANT: 'staging',
  EXPO_PUBLIC_ENVIRONMENT: 'development',
  EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: 'false',
  EXPO_PUBLIC_LIVE_PRODUCT_ENABLED: 'false',
  EXPO_PUBLIC_CONNECT_NATIVE_INCOMING: 'false',
  EXPO_PUBLIC_CHAT_PUBLIC_READ_REPLAY_ENABLED: 'true',
  EXPO_PUBLIC_ENABLE_INTERNAL_TOOLS: 'false',
};

test('development profile isolates its channel and disables Connect and Live', () => {
  assert.equal(profile.developmentClient, true);
  assert.equal(profile.distribution, 'internal');
  assert.equal(profile.environment, 'preview');
  assert.equal(profile.channel, 'development-120-no-connect-live');
  assert.ok(Object.entries(eas.build).every(([name, build]) => name === 'development120' || build.channel !== profile.channel));
  for (const [name, value] of Object.entries(switches)) assert.equal(profile.env[name], value);
});

test('development config resolves the staging identity and APNs sandbox', () => {
  const result = spawnSync(process.execPath, ['node_modules/expo/bin/cli', 'config', '--type', 'introspect', '--json'], {
    cwd: root, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024,
    env: { ...process.env, EXPO_NO_DOTENV: '1', ...profile.env },
  });
  assert.equal(result.status, 0, 'Expo config introspection failed');
  const config = JSON.parse(result.stdout);
  assert.equal(config.ios.bundleIdentifier, 'com.aduboffour.betweener.staging');
  assert.equal(config.android.package, 'com.aduboffour.betweener.staging');
  assert.equal(config._internal.modResults.ios.entitlements['aps-environment'], 'development');
});

test('Metro overwrites conflicting public switches with the profile switches', () => {
  const env = { EXPO_PUBLIC_SUPABASE_URL: 'https://xsgzxadwuxuziubglvps.supabase.co',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'test-public-key', EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: 'true',
    EXPO_PUBLIC_LIVE_PRODUCT_ENABLED: 'true', APP_VARIANT: 'production' };
  prepareEnvironment(env);
  for (const [name, value] of Object.entries(switches)) assert.equal(env[name], value);
});

test('dedicated staging Metro launcher is offline and dev-client only', () => {
  assert.equal(packageJson.scripts['start:staging120'], 'node ./scripts/start-staging-120.cjs');
  assert.ok(expoStartArgs.includes('--dev-client'));
  assert.ok(expoStartArgs.includes('--offline'));
});

function check(url, key = 'test-public-key') {
  return spawnSync(process.execPath, ['scripts/start-staging-120.cjs', '--check'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, EXPO_NO_DOTENV: '1',
      EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_ANON_KEY: key,
      EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: 'true', EXPO_PUBLIC_LIVE_PRODUCT_ENABLED: 'true' },
  });
}

test('Metro preflight accepts the exact staging backend without revealing the key', () => {
  const result = check('https://xsgzxadwuxuziubglvps.supabase.co');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Connect and Live are disabled/);
  assert.doesNotMatch(result.stdout + result.stderr, /test-public-key/);
});

test('Metro preflight refuses production, malformed URLs and missing keys', () => {
  for (const url of ['https://jbyblhithbqwojhwlenv.supabase.co', 'https://xsgzxadwuxuziubglvps.supabase.co/extra', 'not-a-url']) {
    const result = check(url);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Metro was not started/);
  }
  assert.notEqual(check('https://xsgzxadwuxuziubglvps.supabase.co', '').status, 0);
});
