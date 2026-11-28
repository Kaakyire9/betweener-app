/* global Buffer */
'use strict';

// Offline fixture-only exercise. None of these assumed authority facts are
// obtained from Supabase; this harness cannot capture or restore real media.
require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createEnvelope, openEnvelope, recipientFingerprint } = require('../scripts/lib/bmre-synthetic-envelope.cjs');
const { assessSyntheticRestore } = require('../scripts/lib/bmre-synthetic-lifecycle-model.cjs');

const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const contentToken = value => `fixture-${sha(value).slice(0, 48)}`;
const keys = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const owner = keys();
const other = keys();
const objects = [
  { object: 'fixture-alpha', bytes: Buffer.from('synthetic alpha') },
  { object: 'fixture-beta', bytes: Buffer.from('synthetic beta') },
];

function capture() {
  const records = objects.map(({ object, bytes }) => ({ synthetic: true, project: 'fixture-project', object,
    version: 'fixture-version', generation: 'fixture-gen', content: contentToken(bytes),
    cutoff: 1000, kind: 'ordinary-shared', scopeComplete: true, integrityVerified: true }));
  const manifestBytes = Buffer.from(JSON.stringify(records));
  // This digest represents a separately held expected digest in this model.
  // It does not authenticate a real capture manifest or its source.
  const expectedDigest = sha(manifestBytes);
  const envelope = createEnvelope(owner.publicKey, recipientFingerprint(owner.publicKey));
  try {
    return { expectedDigest, wrappedKey: envelope.wrappedKey,
      manifest: envelope.encrypt(manifestBytes, `fixture:manifest:${expectedDigest}`),
      objects: objects.map(({ object, bytes }) => envelope.encrypt(bytes, `fixture:object:${expectedDigest}:${object}`)) };
  } finally { envelope.dispose(); }
}

function current(record, changes = {}) {
  return { synthetic: true, project: record.project, object: record.object, version: record.version,
    generation: record.generation, content: record.content, observedAt: 1900, kind: 'ordinary-shared',
    authorityVerified: true, state: 'active', reference: 'valid', recipientAccess: 'valid', hold: 'none', target: 'empty', ...changes };
}

// Returns synthetic bytes in memory only. In a real system the lifecycle must
// be checked atomically again at publication, which this fixture cannot prove.
function rehearse(archive, privateKey, suppliedDigest, overrides = {}) {
  const envelope = openEnvelope(privateKey, archive.wrappedKey);
  try {
    const bytes = envelope.decrypt(archive.manifest, `fixture:manifest:${suppliedDigest}`);
    assert.equal(sha(bytes), suppliedDigest);
    const records = JSON.parse(bytes.toString('utf8'));
    assert.ok(Array.isArray(records) && records.length === objects.length);
    const seen = new Set();
    const output = [];
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      assert.equal(record.object, objects[i].object);
      assert.ok(!seen.has(record.object));
      seen.add(record.object);
      const result = assessSyntheticRestore({ manifest: record, current: current(record, overrides[record.object]),
        now: 2000, maxEvidenceAgeMs: 500 });
      if (result.decision !== 'eligible-for-synthetic-rehearsal') continue;
      const plain = envelope.decrypt(archive.objects[i], `fixture:object:${suppliedDigest}:${record.object}`);
      assert.equal(record.content, contentToken(plain));
      output.push({ object: record.object, bytes: plain });
    }
    return output;
  } finally { envelope.dispose(); }
}

test('synthetic capture and current eligible evidence recover both exact fixture objects', () => {
  const archive = capture();
  const restored = rehearse(archive, owner.privateKey, archive.expectedDigest);
  assert.deepEqual(restored, objects);
});

test('an inactive, stale, replaced, inaccessible or held object is not restored while another can proceed', () => {
  for (const change of [{ state: 'deleted' }, { state: 'consumed' }, { observedAt: 1500 },
    { generation: 'fixture-new' }, { version: 'fixture-new' }, { content: 'fixture-changed' },
    { recipientAccess: 'unknown' }, { reference: 'unknown' }, { hold: 'unknown' },
    { target: 'existing' }, { authorityVerified: false }, { kind: 'view-once' }]) {
    const archive = capture();
    const restored = rehearse(archive, owner.privateKey, archive.expectedDigest, { 'fixture-alpha': change });
    assert.deepEqual(restored, [objects[1]], JSON.stringify(change));
  }
});

test('wrong key, changed trusted digest, tampered manifest or cross-object ciphertext all fail closed', () => {
  const archive = capture();
  assert.throws(() => rehearse(archive, other.privateKey, archive.expectedDigest));
  assert.throws(() => rehearse(archive, owner.privateKey, '0'.repeat(64)));
  const corruptManifest = Buffer.from(archive.manifest); corruptManifest[12] ^= 1;
  assert.throws(() => rehearse({ ...archive, manifest: corruptManifest }, owner.privateKey, archive.expectedDigest));
  assert.throws(() => rehearse({ ...archive, objects: [archive.objects[1], archive.objects[0]] }, owner.privateKey, archive.expectedDigest));
});
