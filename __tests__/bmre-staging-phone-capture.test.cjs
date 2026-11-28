'use strict';
require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { captureForPhone, encryptSynthetic } = require('../scripts/capture-bmre-staging-synthetic-for-phone.cjs');

const url = 'https://xsgzxadwuxuziubglvps.supabase.co/storage/v1/object/sign/bmre-storage-drill-d0bc73f8/synthetic.txt?token=fixture-secret-token';
const fixture = Buffer.from('Betweener staging storage restore drill: synthetic data only.\n');
const fakeCipher = Buffer.from('age-encryption.org/v1\nfixture-ciphertext');
const cleanup = async result => {
  if (result.ok) {
    await fs.unlink(result.encryptedFile);
    await fs.rmdir(path.dirname(result.encryptedFile));
  }
};

test('one verified fetch supplies the exact synthetic bytes to encryption and a new ciphertext file', async () => {
  let fetched = 0;
  let encrypted = 0;
  const result = await captureForPhone(url, async (_url, options) => {
    fetched++;
    assert.equal(options.redirect, 'manual');
    return new Response(fixture);
  }, async bytes => {
    encrypted++;
    assert.deepEqual(bytes, fixture);
    return fakeCipher;
  });
  try {
    assert.equal(result.ok, true);
    assert.equal(fetched, 1);
    assert.equal(encrypted, 1);
    assert.equal(result.recovery, 'owner_phone_not_yet_tested');
    assert.deepEqual(await fs.readFile(result.encryptedFile), fakeCipher);
    assert.doesNotMatch(JSON.stringify(result), /fixture-secret-token|synthetic data only/);
  } finally { await cleanup(result); }
});

test('wrong data and a different path cannot invoke encryption or create an archive', async () => {
  let encrypted = false;
  const encrypt = async () => { encrypted = true; return fakeCipher; };
  const wrong = await captureForPhone(url, async () => new Response(Buffer.alloc(62)), encrypt);
  assert.deepEqual(wrong, { ok: false, reason: 'hash_mismatch' });
  const other = await captureForPhone(url.replace('synthetic.txt', 'elsewhere'), async () => new Response(fixture), encrypt);
  assert.deepEqual(other, { ok: false, reason: 'invalid_request' });
  assert.equal(encrypted, false);
});

test('an encryption error or invalid ciphertext cannot create an archive', async () => {
  const bad = await captureForPhone(url, async () => new Response(fixture), async () => { throw Error(url); });
  assert.deepEqual(bad, { ok: false, reason: 'capture_failed' });
  const plaintext = await captureForPhone(url, async () => new Response(fixture), async bytes => Buffer.from(bytes));
  assert.deepEqual(plaintext, { ok: false, reason: 'capture_failed' });
});

test('a fetch that completes after the deadline cannot start encryption or report a successful capture', async () => {
  let resolveFetch;
  let signal;
  let encryptionCalls = 0;
  const delayedFetch = (_url, options) => {
    signal = options.signal;
    return new Promise(resolve => { resolveFetch = resolve; });
  };
  const result = await captureForPhone(url, delayedFetch, async () => {
    encryptionCalls++;
    return fakeCipher;
  }, 15);
  assert.deepEqual(result, { ok: false, reason: 'timeout' });
  assert.equal(signal.aborted, true);
  resolveFetch(new Response(fixture));
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(encryptionCalls, 0);
  assert.equal(Object.hasOwn(result, 'encryptedFile'), false);
});

test('an incomplete response stream times out and cannot start encryption', async () => {
  let signal;
  let encryptionCalls = 0;
  let releaseRead;
  const response = {
    status: 200,
    headers: new Headers(),
    body: { getReader: () => ({
      read: () => new Promise(resolve => { releaseRead = resolve; }),
      releaseLock: () => {},
      cancel: async () => {},
    }) },
  };
  const result = await captureForPhone(url, async (_url, options) => {
    signal = options.signal;
    return response;
  }, async () => { encryptionCalls++; return fakeCipher; }, 15);
  assert.deepEqual(result, { ok: false, reason: 'timeout' });
  assert.equal(signal.aborted, true);
  releaseRead({ done: true });
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(encryptionCalls, 0);
});

test('two captures do not overwrite each other', async () => {
  const fetcher = async () => new Response(fixture);
  const first = await captureForPhone(url, fetcher, async () => fakeCipher);
  const second = await captureForPhone(url, fetcher, async () => fakeCipher);
  try {
    assert.ok(first.ok && second.ok);
    assert.notEqual(first.encryptedFile, second.encryptedFile);
    assert.deepEqual(await fs.readFile(first.encryptedFile), fakeCipher);
  } finally { await cleanup(first); await cleanup(second); }
});

test('real pinned age executable accepts the disposable public recipient without a network', async () => {
  const ciphertext = await encryptSynthetic(fixture);
  assert.ok(ciphertext.subarray(0, 22).equals(Buffer.from('age-encryption.org/v1\n')));
  assert.equal(ciphertext.includes(fixture), false);
});

test('CLI rejects an invalid URL without logging the token', () => {
  const script = path.resolve(__dirname, '../scripts/capture-bmre-staging-synthetic-for-phone.cjs');
  const output = spawnSync(process.execPath, [script], { input: url.replace('https:', 'http:'), encoding: 'utf8', timeout: 5000 });
  assert.equal(output.status, 1);
  assert.match(output.stdout, /invalid_request/);
  assert.doesNotMatch(output.stdout + output.stderr, /fixture-secret-token/);
});
