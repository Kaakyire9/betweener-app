/* global Buffer, __dirname */
'use strict';
require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const { verifySyntheticRead } = require('../scripts/verify-bmre-staging-synthetic-read.cjs');

const url = 'https://xsgzxadwuxuziubglvps.supabase.co/storage/v1/object/sign/bmre-storage-drill-d0bc73f8/synthetic.txt?token=fixture-secret-token';
const fixture = Buffer.from('Betweener staging storage restore drill: synthetic data only.\n');
const response = (bytes, status = 200, headers = {}) => new Response(bytes, { status, headers });
const mock = result => async (_url, options) => {
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'manual');
  assert.ok(options.signal instanceof AbortSignal);
  return result;
};

test('accepts exactly the expected synthetic bytes without returning the URL or content', async () => {
  const result = await verifySyntheticRead(url, mock(response(fixture)));
  assert.equal(result.ok, true);
  assert.equal(result.bytes, 62);
  assert.doesNotMatch(JSON.stringify(result), /fixture-secret-token|synthetic data/);
});

test('rejects other hosts, paths, schemes, credentials, fragments and query parameters before fetching', async () => {
  const attempts = [url.replace('xsgzxadwuxuziubglvps', 'otherproject'), url.replace('synthetic.txt', 'other.txt'),
    url.replace('https:', 'http:'), url.replace('https://', 'https://user@'), `${url}#fragment`, `${url}&other=1`,
    `${url}&token=another`, url.replace('?token=fixture-secret-token', ''), url.replace('object/sign/', 'object/sign/x/../')];
  for (const candidate of attempts) {
    let fetched = false;
    assert.deepEqual(await verifySyntheticRead(candidate, async () => { fetched = true; }), { ok: false, reason: 'invalid_request' });
    assert.equal(fetched, false);
  }
});

test('rejects redirect, oversized, short, wrong content and transport errors without disclosure', async () => {
  for (const [provided, expected] of [
    [mock(response(null, 302, { location: 'https://example.com' })), 'http_failure'],
    [mock(response(Buffer.alloc(63))), 'size_mismatch'], [mock(response(Buffer.alloc(61))), 'size_mismatch'],
    [mock(response(Buffer.alloc(62))), 'hash_mismatch'], [async () => { throw Error(url); }, 'read_failure'],
    [mock(response(fixture, 200, { 'content-length': '100' })), 'size_mismatch'],
  ]) {
    const result = await verifySyntheticRead(url, provided);
    assert.deepEqual(result, { ok: false, reason: expected });
    assert.doesNotMatch(JSON.stringify(result), /fixture-secret-token/);
  }
});

test('bounds a stalled request and aborts it', async () => {
  let signal;
  const result = await verifySyntheticRead(url, (_u, options) => { signal = options.signal; return new Promise(() => {}); }, 15);
  assert.deepEqual(result, { ok: false, reason: 'timeout' });
  assert.equal(signal.aborted, true);
});

test('CLI invalid input never echoes a bearer token on stdout or stderr', () => {
  const script = path.resolve(__dirname, '../scripts/verify-bmre-staging-synthetic-read.cjs');
  const output = spawnSync(process.execPath, [script], { input: url.replace('https:', 'http:'), encoding: 'utf8', timeout: 5000 });
  assert.equal(output.status, 1);
  assert.match(output.stdout, /invalid_request/);
  assert.doesNotMatch(output.stdout + output.stderr, /fixture-secret-token/);
});

test('CLI transport failure for a valid URL never reveals its token', () => {
  const script = path.resolve(__dirname, '../scripts/verify-bmre-staging-synthetic-read.cjs');
  const guard = path.resolve(__dirname, '../test/offline-network-guard.cjs');
  const output = spawnSync(process.execPath, ['--require', guard, script], { input: url, encoding: 'utf8', timeout: 5000 });
  assert.equal(output.status, 1);
  assert.match(output.stdout, /read_failure/);
  assert.doesNotMatch(output.stdout + output.stderr, /fixture-secret-token/);
});

test('CLI exits if stdin never reaches EOF and does not disclose partial input', async () => {
  const script = path.resolve(__dirname, '../scripts/verify-bmre-staging-synthetic-read.cjs');
  const child = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', data => { output += data.toString(); });
  child.stderr.on('data', data => { output += data.toString(); });
  child.stdin.on('error', () => {});
  child.stdin.write(url);
  const result = await new Promise((resolve, reject) => {
    const watchdog = setTimeout(() => { child.kill(); reject(Error('stdin timeout did not stop CLI')); }, 7000);
    child.once('error', error => { clearTimeout(watchdog); reject(error); });
    child.once('exit', code => { clearTimeout(watchdog); resolve(code); });
  });
  assert.equal(result, 1);
  assert.match(output, /invalid_request/);
  assert.doesNotMatch(output, /fixture-secret-token/);
});
