/* global Buffer, __dirname */
'use strict';

// Offline-only exercise of the synthetic challenge CLI, using disposable keys.
// This does not use an owner key, user data, Storage, or a backup destination.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { recipientFingerprint } = require('./lib/bmre-synthetic-envelope.cjs');

const project = path.resolve(__dirname, '..');
const challengeCli = path.join(project, 'scripts/bmre-synthetic-challenge.cjs');
const guard = path.join(project, 'test/offline-network-guard.cjs');
const tempRoot = path.join(project, '.tmp');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const run = (...args) => spawnSync(process.execPath, ['--require', guard, challengeCli, ...args], {
  encoding: 'utf8', cwd: project, timeout: 30000,
});
const keyPair = () => crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

fs.mkdirSync(tempRoot, { recursive: true });
const dir = fs.mkdtempSync(path.join(tempRoot, 'synthetic-challenge-test-'));
try {
  const test = keyPair();
  const wrong = keyPair();
  const pub = path.join(dir, 'disposable-public.pem');
  const priv = path.join(dir, 'disposable-private.pem');
  const wrongPriv = path.join(dir, 'disposable-wrong-private.pem');
  const archive = path.join(dir, 'challenge.json');
  fs.writeFileSync(pub, test.publicKey, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(priv, test.privateKey, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(wrongPriv, wrong.privateKey, { flag: 'wx', mode: 0o600 });

  const fp = recipientFingerprint(test.publicKey);
  assert.notEqual(run('create-challenge', pub, '0'.repeat(64), archive).status, 0);
  assert.equal(fs.existsSync(archive), false);
  const created = run('create-challenge', pub, fp, archive);
  assert.equal(created.status, 0, created.stderr);
  const output = JSON.parse(created.stdout);
  const challengeBytes = fs.readFileSync(archive);
  assert.equal(output.artifactSha256, digest(challengeBytes));
  assert.equal(output.recipient, fp);
  assert.notEqual(run('create-challenge', pub, fp, archive).status, 0);
  assert.equal(digest(fs.readFileSync(archive)), output.artifactSha256);
  assert.notEqual(run('verify-challenge', wrongPriv, archive, output.artifactSha256).status, 0);
  assert.notEqual(run('verify-challenge', priv, archive, '0'.repeat(64)).status, 0);
  const tampered = path.join(dir, 'tampered.json');
  const modified = JSON.parse(challengeBytes);
  const encrypted = Buffer.from(modified.encrypted, 'base64');
  encrypted[12] ^= 1;
  modified.encrypted = encrypted.toString('base64');
  fs.writeFileSync(tampered, JSON.stringify(modified), { flag: 'wx' });
  assert.notEqual(run('verify-challenge', priv, tampered, digest(fs.readFileSync(tampered))).status, 0);
  const malformed = path.join(dir, 'malformed.json');
  fs.writeFileSync(malformed, JSON.stringify({ ...JSON.parse(challengeBytes), unexpected: true }), { flag: 'wx' });
  assert.notEqual(run('verify-challenge', priv, malformed, digest(fs.readFileSync(malformed))).status, 0);
  const noncanonical = path.join(dir, 'noncanonical.json');
  const badEncoding = JSON.parse(challengeBytes);
  badEncoding.encrypted += '\n';
  fs.writeFileSync(noncanonical, JSON.stringify(badEncoding), { flag: 'wx' });
  assert.notEqual(run('verify-challenge', priv, noncanonical, digest(fs.readFileSync(noncanonical))).status, 0);
  const recovered = run('verify-challenge', priv, archive, output.artifactSha256);
  assert.equal(recovered.status, 0, recovered.stderr);
  const proof = JSON.parse(recovered.stdout);
  assert.equal(proof.syntheticRecovery, 'PASS');
  assert.equal(proof.recipient, fp);
  assert.equal(proof.artifactSha256, output.artifactSha256);
  assert.equal(proof.syntheticSha256, output.syntheticSha256);
  console.log(JSON.stringify({ status: 'PASS', syntheticOnly: true, offlineGuard: true,
    disposableKeys: true, independentOwnerRecovery: false,
    checks: ['public key fingerprint', 'exclusive creation', 'wrong key', 'wrong digest',
      'authenticated ciphertext tampering', 'malformed record', 'noncanonical ciphertext encoding',
      'successful challenge and matching redacted receipt'] }));
} finally {
  // Only remove this exact, newly created synthetic fixture directory.
  assert.equal(path.dirname(dir), tempRoot);
  assert.match(path.basename(dir), /^synthetic-challenge-test-/);
  fs.rmSync(dir, { recursive: true, force: true });
}
