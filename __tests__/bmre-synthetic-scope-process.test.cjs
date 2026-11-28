/* global __dirname */
'use strict';
require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { runReadWorker } = require('../scripts/lib/bmre-synthetic-scope-process.cjs');
const workerPath = path.join(__dirname, 'fixtures', 'bmre-synthetic-scope-child.cjs');

test('child receives bearer via stdin without inheriting the issuer environment or argv', async () => {
  const previous = process.env.BMRE_TEST_ISSUER_SECRET;
  process.env.BMRE_TEST_ISSUER_SECRET = 'issuer-fixture-secret';
  try {
    assert.deepEqual(await runReadWorker('fixture-bearer', { workerPath }),
      { ok: true, synthetic: true, missingTokenDenied: true, otherObjectDenied: true });
  } finally {
    if (previous === undefined) delete process.env.BMRE_TEST_ISSUER_SECRET;
    else process.env.BMRE_TEST_ISSUER_SECRET = previous;
  }
});

test('refuses extra fields and never forwards a worker error or bearer', async () => {
  const result = await runReadWorker('other-fixture-bearer', { workerPath });
  assert.deepEqual(result, { ok: false, reason: 'worker_failed' });
  assert.doesNotMatch(JSON.stringify(result), /fixture-bearer/);
});

test('rejects newline and oversized inputs before starting a child', async () => {
  assert.deepEqual(await runReadWorker('secret\n', { workerPath }), { ok: false, reason: 'invalid_request' });
  assert.deepEqual(await runReadWorker('x'.repeat(8193), { workerPath }), { ok: false, reason: 'invalid_request' });
});
