'use strict';

// Pure calculation for a separately established capture receipt. It does not
// create a backup, authenticate a receipt, or verify restore/key availability.
const TARGET_MS = 24 * 60 * 60 * 1000;
const unknown = reason => ({ status: 'unknown', reason });

// Require a canonical UTC timestamp so implicit time zones and normalized
// invalid calendar dates cannot accidentally make an old capture appear fresh.
function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const millis = Date.parse(value);
  if (!Number.isFinite(millis) || new Date(millis).toISOString() !== value) return null;
  return millis;
}

/**
 * Evaluate one independently verified receipt using an injected Unix time in ms.
 * oldestCoveredAt is the oldest data point covered by the whole capture, not
 * the completion time or the newest object timestamp. It may predate the run.
 * Results intentionally contain no archive names, project IDs or object paths.
 */
function evaluateBackupHealth(receipt, now) {
  if (!Number.isSafeInteger(now) || !Number.isFinite(new Date(now).getTime())) return unknown('invalid_now');
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return unknown('missing_receipt');
  if (receipt.complete !== true) return unknown('incomplete');
  if (receipt.verified !== true) return unknown('unverified');
  if (receipt.partial !== false) return unknown('partial_or_unknown');

  const started = timestamp(receipt.startedAt);
  const completed = timestamp(receipt.completedAt);
  const oldest = timestamp(receipt.oldestCoveredAt);
  if (started === null || completed === null || oldest === null) return unknown('invalid_timestamp');
  if (started > now || completed > now || oldest > now) return unknown('future_timestamp');
  if (started > completed || oldest > completed) return unknown('invalid_order');

  const recoveryPointAgeMs = now - oldest;
  return recoveryPointAgeMs >= TARGET_MS
    ? { status: 'breach', reason: 'target_exceeded', recoveryPointAgeMs }
    : { status: 'within_target', reason: 'within_target', recoveryPointAgeMs };
}

module.exports = { evaluateBackupHealth, TARGET_MS };
