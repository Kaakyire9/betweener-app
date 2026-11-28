'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assessSyntheticRestore } = require('../scripts/lib/bmre-synthetic-lifecycle-model.cjs');

function fixture() {
  const identity = { project: 'fixture-project', object: 'fixture-object', version: 'fixture-version', content: 'fixture-content', generation: 'fixture-gen' };
  return {
    manifest: { synthetic: true, ...identity, cutoff: 1000, kind: 'ordinary-shared', scopeComplete: true, integrityVerified: true },
    current: { synthetic: true, ...identity, observedAt: 1900, kind: 'ordinary-shared', authorityVerified: true,
      state: 'active', reference: 'valid', recipientAccess: 'valid', hold: 'none', target: 'empty' },
    now: 2000, maxEvidenceAgeMs: 500,
  };
}

test('a current ordinary shared fixture is only eligible for a synthetic rehearsal', () => {
  assert.deepEqual(assessSyntheticRestore(fixture()), { decision: 'eligible-for-synthetic-rehearsal', reason: 'fixture_assumptions_met', publication: 'not-authorized' });
});

test('missing, stale, future and pre-cutoff evidence never uses the old manifest alone', () => {
  for (const observedAt of [undefined, 1500, 999, 2001]) {
    const f = fixture(); f.current.observedAt = observedAt;
    assert.equal(assessSyntheticRestore(f).reason, 'stale_or_invalid_evidence');
  }
  assert.equal(assessSyntheticRestore({}).decision, 'quarantine');
});

test('source, object version, bytes, project or generation changes quarantine', () => {
  for (const field of ['project', 'object', 'version', 'content', 'generation']) {
    const f = fixture(); f.current[field] = 'fixture-changed';
    assert.equal(assessSyntheticRestore(f).reason, 'identity_changed', field);
  }
});

test('consumed, deleted, unknown and view-once assets are not restored', () => {
  for (const state of ['consumed', 'deleted', 'unknown', undefined]) {
    const f = fixture(); f.current.state = state;
    assert.equal(assessSyntheticRestore(f).decision, 'quarantine');
  }
  for (const kind of ['view-once', 'unknown', undefined]) {
    const f = fixture(); f.current.kind = kind;
    assert.equal(assessSyntheticRestore(f).reason, 'unsupported_kind');
  }
});

test('unknown recipient access, references, holds and target state fail closed', () => {
  for (const field of ['reference', 'recipientAccess', 'hold', 'target']) {
    const f = fixture(); f.current[field] = undefined;
    assert.equal(assessSyntheticRestore(f).decision, 'quarantine', field);
  }
  const f = fixture(); f.current.target = 'existing';
  assert.equal(assessSyntheticRestore(f).reason, 'target_not_empty_or_unknown');
});

test('caller assumptions must be explicit and confined to fixture identities', () => {
  for (const [section, field] of [['manifest', 'scopeComplete'], ['manifest', 'integrityVerified'], ['current', 'authorityVerified']]) {
    const f = fixture(); f[section][field] = undefined;
    assert.equal(assessSyntheticRestore(f).reason, 'unverified_evidence');
  }
  const f = fixture(); f.current.object = 'real-object';
  assert.equal(assessSyntheticRestore(f).reason, 'invalid_identity');
  f.current.object = 'fixture-object'; f.current.synthetic = false;
  assert.equal(assessSyntheticRestore(f).reason, 'not_synthetic');
});

test('invalid clock, freshness window and cutoff do not create a positive result', () => {
  for (const change of [{ now: -1 }, { now: NaN }, { maxEvidenceAgeMs: 0 }, { maxEvidenceAgeMs: undefined }]) {
    assert.equal(assessSyntheticRestore({ ...fixture(), ...change }).reason, 'invalid_clock');
  }
  const f = fixture(); f.manifest.cutoff = 2001;
  assert.equal(assessSyntheticRestore(f).reason, 'stale_or_invalid_evidence');
});
