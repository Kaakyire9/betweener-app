'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { evaluateBackupHealth, TARGET_MS } = require('../scripts/lib/bmre-backup-health.cjs');

const now = Date.parse('2026-11-26T12:00:00.000Z');
const iso = ms => new Date(ms).toISOString();
const receipt = overrides => ({ complete: true, verified: true, partial: false,
  startedAt: iso(now - 60_000), completedAt: iso(now - 30_000),
  oldestCoveredAt: iso(now - 90_000), ...overrides });

test('a complete verified capture uses its oldest covered point, including a point before the run', () => {
  assert.deepEqual(evaluateBackupHealth(receipt(), now),
    { status: 'within_target', reason: 'within_target', recoveryPointAgeMs: 90_000 });
  assert.equal(evaluateBackupHealth(receipt({ oldestCoveredAt: iso(now - TARGET_MS + 1) }), now).status, 'within_target');
});

test('24 hours exactly is a breach even when the capture just completed', () => {
  assert.deepEqual(evaluateBackupHealth(receipt({ oldestCoveredAt: iso(now - TARGET_MS) }), now),
    { status: 'breach', reason: 'target_exceeded', recoveryPointAgeMs: TARGET_MS });
  assert.equal(evaluateBackupHealth(receipt({ oldestCoveredAt: iso(now - TARGET_MS - 1) }), now).status, 'breach');
});

test('missing, incomplete, unverified and partial receipts cannot establish health', () => {
  assert.equal(evaluateBackupHealth(null, now).reason, 'missing_receipt');
  assert.equal(evaluateBackupHealth(receipt({ complete: false }), now).reason, 'incomplete');
  assert.equal(evaluateBackupHealth(receipt({ complete: undefined }), now).reason, 'incomplete');
  assert.equal(evaluateBackupHealth(receipt({ verified: false }), now).reason, 'unverified');
  assert.equal(evaluateBackupHealth(receipt({ verified: undefined }), now).reason, 'unverified');
  assert.equal(evaluateBackupHealth(receipt({ partial: true }), now).reason, 'partial_or_unknown');
  assert.equal(evaluateBackupHealth(receipt({ partial: undefined }), now).reason, 'partial_or_unknown');
});

test('all timestamps must be present, valid and unambiguous UTC', () => {
  for (const field of ['startedAt', 'completedAt', 'oldestCoveredAt']) {
    for (const value of [undefined, null, '', '2026-02-30T12:00:00.000Z', '2026-11-26T12:00:00', '2026-11-26T12:00:00+00:00']) {
      assert.equal(evaluateBackupHealth(receipt({ [field]: value }), now).reason, 'invalid_timestamp');
    }
  }
});

test('future and impossible timestamp ordering fail closed', () => {
  for (const field of ['startedAt', 'completedAt', 'oldestCoveredAt']) {
    assert.equal(evaluateBackupHealth(receipt({ [field]: iso(now + 1) }), now).reason, 'future_timestamp');
  }
  assert.equal(evaluateBackupHealth(receipt({ startedAt: iso(now - 10_000) }), now).reason, 'invalid_order');
  assert.equal(evaluateBackupHealth(receipt({ oldestCoveredAt: iso(now - 10_000) }), now).reason, 'invalid_order');
});

test('an invalid injected clock fails closed', () => {
  for (const value of [undefined, null, NaN, Infinity, 1.5, '2026-11-26', 9e15]) {
    assert.deepEqual(evaluateBackupHealth(receipt(), value), { status: 'unknown', reason: 'invalid_now' });
  }
});

test('results do not echo identifying data from the receipt', () => {
  const result = evaluateBackupHealth(receipt({ project: 'sensitive-project', objectPath: 'private/path' }), now);
  assert.doesNotMatch(JSON.stringify(result), /sensitive-project|private\/path/);
});
