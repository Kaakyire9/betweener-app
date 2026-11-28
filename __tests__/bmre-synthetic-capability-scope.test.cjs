/* global Buffer */
'use strict';
require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifySyntheticCapabilityScope } = require('../scripts/lib/bmre-synthetic-capability-scope.cjs');

const url = 'https://xsgzxadwuxuziubglvps.supabase.co/storage/v1/object/sign/bmre-storage-drill-d0bc73f8/synthetic.txt?token=fixture-secret-token';
const fixture = Buffer.from('Betweener staging storage restore drill: synthetic data only.\n');
const makeFetch = (negativeStatus = 403) => async (target, options) => {
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'manual');
  assert.ok(options.signal instanceof AbortSignal);
  return target === url ? new Response(fixture) : new Response(null, { status: negativeStatus });
};

test('checks one signed object and denies missing token and a different synthetic object', async () => {
  const result = await verifySyntheticCapabilityScope(url, makeFetch());
  assert.deepEqual(result, { ok: true, synthetic: true, missingTokenDenied: true, otherObjectDenied: true });
  assert.doesNotMatch(JSON.stringify(result), /fixture-secret-token/);
});

test('does not request a different host or initial path', async () => {
  for (const target of [url.replace('xsgzxadwuxuziubglvps', 'other'), url.replace('synthetic.txt', 'private.txt')]) {
    let requested = false;
    const result = await verifySyntheticCapabilityScope(target, async () => { requested = true; });
    assert.equal(result.reason, 'positive_read_unverified');
    assert.equal(requested, false);
  }
});

test('does not treat server errors, redirects or successful unauthorized reads as denial', async () => {
  for (const status of [200, 302, 500, 503]) {
    const result = await verifySyntheticCapabilityScope(url, makeFetch(status));
    assert.deepEqual(result, { ok: false, reason: 'negative_read_unverified' });
  }
});

test('stalled negative check fails closed and aborts without disclosing tokens', async () => {
  let aborted = false;
  const fetchImpl = async (target, options) => {
    if (target === url) return new Response(fixture);
    options.signal.addEventListener('abort', () => { aborted = true; });
    return new Promise(() => {});
  };
  const result = await verifySyntheticCapabilityScope(url, fetchImpl, 15);
  assert.deepEqual(result, { ok: false, reason: 'negative_read_unverified' });
  assert.equal(aborted, true);
  assert.doesNotMatch(JSON.stringify(result), /fixture-secret-token/);
});
