'use strict';
require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { syntheticCaptureAndRestore } = require('../scripts/drill-bmre-staging-synthetic-capture.cjs');

const url = 'https://xsgzxadwuxuziubglvps.supabase.co/storage/v1/object/sign/bmre-storage-drill-d0bc73f8/synthetic.txt?token=fixture-secret-token';
const fixture = Buffer.from('Betweener staging storage restore drill: synthetic data only.\n');

test('fetches once and restores verified response bytes from the encrypted on-disk archive', async () => {
  let count = 0;
  const result = await syntheticCaptureAndRestore(url, async (_url, options) => {
    count++;
    assert.equal(options.redirect, 'manual');
    return new Response(fixture);
  });
  assert.equal(result.ok, true);
  assert.equal(count, 1);
  assert.equal(result.bytes, fixture.length);
  assert.equal(result.restore, 'same_process_only');
  assert.doesNotMatch(JSON.stringify(result), /fixture-secret-token|synthetic data only/);
  assert.equal(result.temporaryArchive, 'removed');
  assert.equal(Object.hasOwn(result, 'encryptedFile'), false);
});

test('rejects non-allowlisted URLs without a request or an archive', async () => {
  let called = false;
  const result = await syntheticCaptureAndRestore(url.replace('synthetic.txt', 'other.txt'), async () => { called = true; });
  assert.deepEqual(result, { ok: false, reason: 'invalid_request' });
  assert.equal(called, false);
});

test('wrong object, truncation and oversized response never create an archive or claim recovery', async () => {
  for (const [body, reason] of [[Buffer.alloc(62), 'hash_mismatch'], [fixture.subarray(0, 61), 'size_mismatch'],
    [Buffer.alloc(63), 'size_mismatch']]) {
    const result = await syntheticCaptureAndRestore(url, async () => new Response(body));
    assert.deepEqual(result, { ok: false, reason });
    assert.equal(Object.hasOwn(result, 'encryptedFile'), false);
  }
});

test('request timeout aborts and returns without revealing the URL', async () => {
  let signal;
  const result = await syntheticCaptureAndRestore(url, (_url, options) => {
    signal = options.signal;
    return new Promise(() => {});
  }, 15);
  assert.deepEqual(result, { ok: false, reason: 'timeout' });
  assert.equal(signal.aborted, true);
});

test('CLI rejects invalid input without logging the bearer token', () => {
  const script = path.resolve(__dirname, '../scripts/drill-bmre-staging-synthetic-capture.cjs');
  const output = spawnSync(process.execPath, [script], { input: url.replace('https:', 'http:'), encoding: 'utf8', timeout: 5000 });
  assert.equal(output.status, 1);
  assert.match(output.stdout, /invalid_request/);
  assert.doesNotMatch(output.stdout + output.stderr, /fixture-secret-token/);
});
