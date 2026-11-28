'use strict';

// A deterministic fixture-only model. Nothing here reads, schedules, alerts,
// deletes, or authenticates real backups; all facts are supplied by the caller.
const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = 7 * DAY_MS;
const time = value => Number.isSafeInteger(value) && value >= 0;
const unknown = reason => ({ status: 'unknown', reason });

function evaluateSyntheticRun({ synthetic, scheduledAt, deadline, now, journalComplete, receipt } = {}) {
  if (synthetic !== true) return unknown('not_synthetic');
  if (![scheduledAt, deadline, now].every(time) || deadline <= scheduledAt) return unknown('invalid_clock');
  if (journalComplete !== true) return unknown('journal_unavailable');
  if (receipt == null) {
    if (now < scheduledAt) return { status: 'scheduled' };
    return { status: now < deadline ? 'pending' : 'missed' };
  }
  if (typeof receipt !== 'object' || Array.isArray(receipt) || receipt.synthetic !== true ||
      receipt.scheduledAt !== scheduledAt) return unknown('invalid_receipt');
  if (!time(receipt.completedAt) || receipt.completedAt < scheduledAt || receipt.completedAt > now) {
    return unknown('invalid_receipt_time');
  }
  if (receipt.complete !== true || receipt.verified !== true || receipt.partial !== false) {
    return { status: now < deadline ? 'pending' : 'missed', reason: 'unqualified_receipt' };
  }
  return { status: receipt.completedAt < deadline ? 'completed_on_time' : 'completed_late' };
}

function evaluateSyntheticExpiry({ synthetic, capturedAt, now, hold, inventoryComplete } = {}) {
  if (synthetic !== true) return unknown('not_synthetic');
  if (!time(capturedAt) || !time(now) || capturedAt > now || capturedAt > Number.MAX_SAFE_INTEGER - RETENTION_MS) {
    return unknown('invalid_clock');
  }
  if (hold !== 'none') return unknown('hold_or_unknown');
  // Includes versions, replicas and destination trash in the model; this is a
  // caller assertion, not evidence that any actual destination was inspected.
  if (inventoryComplete !== true) return unknown('incomplete_copy_inventory');
  return now < capturedAt + RETENTION_MS
    ? { status: 'retained', deletionAuthorized: false }
    : { status: 'synthetic_expiry_due', deletionAuthorized: false };
}

module.exports = { DAY_MS, RETENTION_MS, evaluateSyntheticRun, evaluateSyntheticExpiry };
