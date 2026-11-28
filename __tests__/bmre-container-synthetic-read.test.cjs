/* global Buffer */
'use strict';
require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { runContainerSyntheticRead } = require('../scripts/lib/bmre-container-synthetic-read.cjs');
const url = 'https://xsgzxadwuxuziubglvps.supabase.co/storage/v1/object/sign/bmre-storage-drill-d0bc73f8/synthetic.txt?token=fixture-secret-token';
const fixture = Buffer.from('Betweener staging storage restore drill: synthetic data only.\n');

test('network-disabled reader has no issuer env and verifies only fixed synthetic probes', async () => {
  const requests = [];
  const old = process.env.BMRE_TEST_ISSUER_SECRET;
  process.env.BMRE_TEST_ISSUER_SECRET = 'issuer-fixture-secret';
  try {
    const result = await runContainerSyntheticRead(url, async (target, options) => {
      requests.push(target);
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'manual');
      return target === url ? new Response(fixture) : new Response(null, { status: 403 });
    });
    assert.deepEqual(result, { ok: true, synthetic: true, missingTokenDenied: true, otherObjectDenied: true });
    assert.equal(requests.length, 3);
    assert.doesNotMatch(JSON.stringify(result), /fixture-secret-token|issuer-fixture-secret/);
  } finally {
    if (old === undefined) delete process.env.BMRE_TEST_ISSUER_SECRET;
    else process.env.BMRE_TEST_ISSUER_SECRET = old;
  }
});

test('rejects non-synthetic or malformed bearer before starting a container', async () => {
  for (const target of [url.replace('synthetic.txt', 'private.txt'), `${url}&x=1`, `${url}\n`]) {
    assert.deepEqual(await runContainerSyntheticRead(target, async () => { throw Error('must not run'); }), { ok: false, reason: 'invalid_request' });
  }
});

test('a server error is not accepted as proof of denied access', async () => {
  const result = await runContainerSyntheticRead(url, async target => target === url ? new Response(fixture) : new Response(null, { status: 500 }));
  assert.deepEqual(result, { ok: false, reason: 'container_failed' });
});
