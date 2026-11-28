'use strict';

// Synthetic decision model only: no data access, verification, restore permit,
// or production media policy. The caller supplies every fact; flags below are
// assumptions for a test, not authenticated evidence from any service.
const token = value => typeof value === 'string' && /^fixture-[a-z0-9-]{1,60}$/.test(value);
const millis = value => Number.isSafeInteger(value) && value >= 0;
const quarantined = reason => ({ decision: 'quarantine', reason });

function assessSyntheticRestore({ manifest, current, now, maxEvidenceAgeMs } = {}) {
  if (!millis(now) || !millis(maxEvidenceAgeMs) || maxEvidenceAgeMs === 0) return quarantined('invalid_clock');
  if (!manifest || !current || typeof manifest !== 'object' || typeof current !== 'object') return quarantined('missing_evidence');
  if (manifest.synthetic !== true || current.synthetic !== true) return quarantined('not_synthetic');
  if (![manifest.project, manifest.object, manifest.version, manifest.content, manifest.generation,
    current.project, current.object, current.version, current.content, current.generation].every(token)) {
    return quarantined('invalid_identity');
  }
  if (!millis(manifest.cutoff) || !millis(current.observedAt) || manifest.cutoff > now ||
      current.observedAt > now || current.observedAt < manifest.cutoff || now - current.observedAt >= maxEvidenceAgeMs) {
    return quarantined('stale_or_invalid_evidence');
  }
  if (manifest.scopeComplete !== true || manifest.integrityVerified !== true || current.authorityVerified !== true) {
    return quarantined('unverified_evidence');
  }
  if (['project', 'object', 'version', 'content', 'generation'].some(field => manifest[field] !== current[field])) {
    return quarantined('identity_changed');
  }
  if (manifest.kind !== 'ordinary-shared' || current.kind !== 'ordinary-shared') return quarantined('unsupported_kind');
  if (current.state !== 'active') return quarantined('inactive_or_unknown');
  if (current.reference !== 'valid' || current.recipientAccess !== 'valid') return quarantined('reference_or_access_unknown');
  if (current.hold !== 'none') return quarantined('hold_or_unknown');
  if (current.target !== 'empty') return quarantined('target_not_empty_or_unknown');
  // Never authorize a write: an actual implementation needs independent,
  // current authority and a race-safe publication boundary.
  return { decision: 'eligible-for-synthetic-rehearsal', reason: 'fixture_assumptions_met', publication: 'not-authorized' };
}

module.exports = { assessSyntheticRestore };
