'use strict';

require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { DAY_MS, RETENTION_MS, evaluateSyntheticRun, evaluateSyntheticExpiry } =
  require('../scripts/lib/bmre-synthetic-backup-operations.cjs');

const scheduledAt = DAY_MS;
const deadline = scheduledAt + DAY_MS;
const run = overrides => ({ synthetic: true, scheduledAt, deadline, now: scheduledAt,
  journalComplete: true, ...overrides });
const receipt = overrides => ({ synthetic: true, scheduledAt, completedAt: deadline - 1,
  complete: true, verified: true, partial: false, ...overrides });
const expiry = overrides => ({ synthetic: true, capturedAt: DAY_MS, now: DAY_MS,
  hold: 'none', inventoryComplete: true, ...overrides });

test('a missing run changes from scheduled to pending to missed at its deadline', () => {
  assert.equal(evaluateSyntheticRun(run({ now: scheduledAt - 1 })).status, 'scheduled');
  assert.equal(evaluateSyntheticRun(run({ now: scheduledAt })).status, 'pending');
  assert.equal(evaluateSyntheticRun(run({ now: deadline - 1 })).status, 'pending');
  assert.equal(evaluateSyntheticRun(run({ now: deadline })).status, 'missed');
});

test('a late completion is recorded as late rather than erasing the missed deadline', () => {
  assert.equal(evaluateSyntheticRun(run({ now: deadline, receipt: receipt() })).status, 'completed_on_time');
  assert.equal(evaluateSyntheticRun(run({ now: deadline, receipt: receipt({ completedAt: deadline }) })).status, 'completed_late');
  assert.equal(evaluateSyntheticRun(run({ now: deadline + 1, receipt: receipt({ completedAt: deadline + 1 }) })).status, 'completed_late');
});

test('partial, failed or unverified receipts cannot resolve a missed run', () => {
  for (const changes of [{ complete: false }, { verified: false }, { partial: true }, { partial: undefined }]) {
    assert.equal(evaluateSyntheticRun(run({ now: deadline - 1, receipt: receipt({ completedAt: scheduledAt, ...changes }) })).status, 'pending');
    assert.equal(evaluateSyntheticRun(run({ now: deadline, receipt: receipt(changes) })).status, 'missed');
  }
});

test('missing journal and invalid or cross-run receipts do not falsely establish status', () => {
  assert.equal(evaluateSyntheticRun(run({ now: deadline, journalComplete: false })).reason, 'journal_unavailable');
  for (const changes of [{ synthetic: false }, { scheduledAt: scheduledAt + 1 }, { completedAt: scheduledAt - 1 },
    { completedAt: deadline + 1 }, { completedAt: null }]) {
    assert.equal(evaluateSyntheticRun(run({ now: deadline, receipt: receipt(changes) })).status, 'unknown');
  }
  assert.equal(evaluateSyntheticRun(run({ synthetic: false })).reason, 'not_synthetic');
  assert.equal(evaluateSyntheticRun(run({ deadline: scheduledAt })).reason, 'invalid_clock');
});

test('retention is due at seven days exactly but never authorizes real deletion', () => {
  assert.deepEqual(evaluateSyntheticExpiry(expiry({ now: DAY_MS + RETENTION_MS - 1 })),
    { status: 'retained', deletionAuthorized: false });
  assert.deepEqual(evaluateSyntheticExpiry(expiry({ now: DAY_MS + RETENTION_MS })),
    { status: 'synthetic_expiry_due', deletionAuthorized: false });
});

test('hold, incomplete version/trash inventory, future capture and overflow block expiry', () => {
  for (const changes of [{ hold: 'legal' }, { hold: null }, { inventoryComplete: false },
    { synthetic: false }, { capturedAt: DAY_MS + 1 },
    { capturedAt: Number.MAX_SAFE_INTEGER, now: Number.MAX_SAFE_INTEGER }]) {
    assert.equal(evaluateSyntheticExpiry(expiry(changes)).status, 'unknown');
  }
});
