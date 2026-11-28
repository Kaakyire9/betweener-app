/* global Buffer, __dirname */
'use strict';

// This is a synthetic, offline fixture. It does not authenticate a real
// inventory, access Drive or Storage, schedule backups, or publish restores.
require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, createHash } = require('node:crypto');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');
const { createEnvelope, recipientFingerprint } = require('../scripts/lib/bmre-synthetic-envelope.cjs');
const { evaluateBackupHealth, TARGET_MS } = require('../scripts/lib/bmre-backup-health.cjs');
const { evaluateSyntheticRun, evaluateSyntheticExpiry, RETENTION_MS } = require('../scripts/lib/bmre-synthetic-backup-operations.cjs');

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const original = Buffer.from('BMRE synthetic backup recovery fixture\n');
const expectedDigest = sha(original);
const modulePath = resolve(__dirname, '../scripts/lib/bmre-synthetic-envelope.cjs');

// A second Node process verifies authenticated recovery without printing the
// disposable private key or recovered fixture bytes.
const recoveryProgram = String.raw`
const fs = require('node:fs');
const crypto = require('node:crypto');
const { openEnvelope } = require(process.argv[1]);
try {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const stored = JSON.parse(fs.readFileSync(input.path, 'utf8'));
  const box = openEnvelope(input.key, stored.wrappedKey);
  try {
    const plain = box.decrypt(Buffer.from(stored.ciphertext, 'base64'), 'bmre-disk-fixture-v1');
    const digest = crypto.createHash('sha256').update(plain).digest('hex');
    if (digest !== input.expectedDigest) throw new Error('mismatch');
    process.stdout.write('PASS');
  } finally { box.dispose(); }
} catch (_) { process.stdout.write('REJECTED'); process.exitCode = 1; }
`;

function recover(path, key) {
  const result = spawnSync(process.execPath, ['-e', recoveryProgram, modulePath], {
    input: JSON.stringify({ path, key, expectedDigest }), encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.error, undefined);
  return { status: result.status, output: result.stdout };
}

test('durable synthetic archive is independently reopened and tampering or incomplete writes fail closed', t => {
  const directory = mkdtempSync(join(tmpdir(), 'bmre-disk-rehearsal-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const keys = () => generateKeyPairSync('rsa', { modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const owner = keys();
  const other = keys();
  const box = createEnvelope(owner.publicKey, recipientFingerprint(owner.publicKey));
  let archive;
  try {
    archive = { wrappedKey: box.wrappedKey,
      ciphertext: box.encrypt(original, 'bmre-disk-fixture-v1').toString('base64') };
  } finally { box.dispose(); }
  const completePath = join(directory, 'complete.json');
  const partialPath = join(directory, 'partial.json');
  const damagedPath = join(directory, 'damaged.json');
  writeFileSync(completePath, JSON.stringify(archive), { flag: 'wx', mode: 0o600 });
  writeFileSync(partialPath, JSON.stringify(archive).slice(0, 30), { flag: 'wx', mode: 0o600 });
  const damaged = Buffer.from(archive.ciphertext, 'base64');
  damaged[damaged.length - 1] ^= 1;
  writeFileSync(damagedPath, JSON.stringify({ ...archive, ciphertext: damaged.toString('base64') }), { flag: 'wx', mode: 0o600 });

  assert.deepEqual(recover(completePath, owner.privateKey), { status: 0, output: 'PASS' });
  for (const [path, key] of [[completePath, other.privateKey], [partialPath, owner.privateKey],
    [damagedPath, owner.privateKey]]) {
    assert.deepEqual(recover(path, key), { status: 1, output: 'REJECTED' });
  }

  // Receipt and scheduling facts here are modeled assumptions. The real system
  // must independently prove complete scope, durable receipt and alerting.
  const capturedAt = Date.parse('2026-11-26T00:00:00.000Z');
  const receipt = { complete: true, verified: true, partial: false,
    startedAt: new Date(capturedAt).toISOString(), completedAt: new Date(capturedAt).toISOString(),
    oldestCoveredAt: new Date(capturedAt).toISOString() };
  assert.equal(evaluateBackupHealth(receipt, capturedAt + TARGET_MS).status, 'breach');
  assert.equal(evaluateBackupHealth({ ...receipt, verified: false }, capturedAt).status, 'unknown');
  assert.equal(evaluateSyntheticRun({ synthetic: true, scheduledAt: capturedAt,
    deadline: capturedAt + TARGET_MS, now: capturedAt + TARGET_MS, journalComplete: true }).status, 'missed');
  assert.deepEqual(evaluateSyntheticExpiry({ synthetic: true, capturedAt, now: capturedAt + RETENTION_MS,
    hold: 'none', inventoryComplete: true }), { status: 'synthetic_expiry_due', deletionAuthorized: false });
});
