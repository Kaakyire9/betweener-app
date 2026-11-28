const test = require('node:test');
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createMarkerScanner, parseArgs, prepareEnv, terminateChild, validateConfig } = require('../scripts/probe-bmre-receipt-metro.cjs');

const source = path.resolve('.tmp/bmre-receipt-observation-1795697937642/source');
const staging = 'https://xsgzxadwuxuziubglvps.supabase.co';
const valid = {
  slug: 'betweener-staging', scheme: 'betweenerstaging',
  ios: { bundleIdentifier: 'com.aduboffour.betweener.staging' },
  android: { package: 'com.aduboffour.betweener.staging' },
  extra: { eas: { projectId: '7f38a835-2da7-419b-a20b-e1a12e021547' } },
};

test('forces diagnostic gates despite inherited opposite settings', () => {
  const env = prepareEnv(source, { EXPO_PUBLIC_SUPABASE_URL: staging, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture',
    EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: 'true', EXPO_PUBLIC_LIVE_PRODUCT_ENABLED: 'true',
    EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP: 'true', EXPO_PUBLIC_STAGING_OUTBOX_DIAGNOSTIC: 'true',
    EXPO_PUBLIC_STAGING_RECEIPT_DIAGNOSTIC: 'false' });
  assert.equal(env.APP_VARIANT, 'staging');
  assert.equal(env.EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED, 'false');
  assert.equal(env.EXPO_PUBLIC_LIVE_PRODUCT_ENABLED, 'false');
  assert.equal(env.EXPO_PUBLIC_CONNECT_NATIVE_INCOMING, 'false');
  assert.equal(env.EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP, 'false');
  assert.equal(env.EXPO_PUBLIC_STAGING_OUTBOX_DIAGNOSTIC, 'false');
  assert.equal(env.EXPO_PUBLIC_STAGING_RECEIPT_DIAGNOSTIC, 'true');
  assert.equal(env.EXPO_NO_DOTENV, '1');
});

test('rejects other origins and missing public key', () => {
  for (const origin of ['https://jbyblhithbqwojhwlenv.supabase.co', staging + '.evil.example', staging + '/path']) {
    assert.throws(() => prepareEnv(source, { EXPO_PUBLIC_SUPABASE_URL: origin, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture' }));
  }
  assert.throws(() => prepareEnv(source, { EXPO_PUBLIC_SUPABASE_URL: staging }));
});

test('requires both staging native IDs, scheme, slug and Expo project', () => {
  assert.doesNotThrow(() => validateConfig(valid));
  for (const invalid of [
    { ...valid, slug: 'betweener' }, { ...valid, scheme: 'betweenerapp' },
    { ...valid, ios: { bundleIdentifier: 'com.aduboffour.betweener' } },
    { ...valid, android: { package: 'com.aduboffour.betweener' } },
    { ...valid, extra: { eas: { projectId: 'production' } } },
  ]) assert.throws(() => validateConfig(invalid), /staging_app_config_mismatch/);
});

test('terminates and observes exit of only the spawned child', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  await terminateChild(child);
  assert.ok(child.exitCode !== null || child.signalCode !== null);
});

test('identifies diagnostic markers across stream boundaries without retaining source', () => {
  const scan = createMarkerScanner(['sender_text_gold_commit', 'sender_readback_read']);
  scan.push(Buffer.from('private text sender_text_gold_'));
  scan.push(Buffer.from('commit unrelated content'));
  assert.deepEqual(scan.result(), { sender_text_gold_commit: true, sender_readback_read: false });
});

test('probe explicitly selects iOS or Android and rejects other platforms', () => {
  assert.deepEqual(parseArgs(['--check', 'candidate']), { mode: 'check', candidate: 'candidate' });
  assert.deepEqual(parseArgs(['--probe', 'ios', 'candidate']), { mode: 'probe', platform: 'ios', candidate: 'candidate' });
  assert.deepEqual(parseArgs(['--probe', 'android', 'candidate']), { mode: 'probe', platform: 'android', candidate: 'candidate' });
  for (const args of [['--probe', 'web', 'candidate'], ['--probe', 'candidate'], ['--probe', 'ios', 'candidate', 'extra']]) {
    assert.throws(() => parseArgs(args), /invalid_probe_arguments/);
  }
});
