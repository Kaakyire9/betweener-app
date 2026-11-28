/* global Buffer */
'use strict';

// Disposable-key synthetic exercise only. It is not an approved production
// backup, key-custody, or real-media capture tool.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { createEnvelope, openEnvelope, recipientFingerprint } = require('./lib/bmre-synthetic-envelope.cjs');

const format = 'betweener-protected-media-synthetic-v1';
const fixture = Buffer.from('Betweener protected media recovery — synthetic fixture v1\n');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function createChallenge(publicPath, fingerprint, destination) {
  const envelope = createEnvelope(fs.readFileSync(publicPath), fingerprint);
  try {
    const bytes = Buffer.from(JSON.stringify({ format, recipient: fingerprint,
      wrappedKey: envelope.wrappedKey, encrypted: envelope.encrypt(fixture, format).toString('base64') }));
    fs.writeFileSync(destination, bytes, { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ artifactSha256: sha(bytes), syntheticSha256: sha(fixture), recipient: fingerprint }));
  } finally { envelope.dispose(); }
}

function verifyChallenge(privatePath, archive, expectedDigest) {
  const bytes = fs.readFileSync(archive);
  assert.match(expectedDigest, /^[0-9a-f]{64}$/);
  assert.equal(sha(bytes), expectedDigest);
  const record = JSON.parse(bytes);
  assert.deepEqual(Object.keys(record).sort(), ['encrypted', 'format', 'recipient', 'wrappedKey']);
  assert.equal(record.format, format);
  const privateKey = fs.readFileSync(privatePath);
  let envelope;
  let recovered;
  try {
    assert.equal(recipientFingerprint(privateKey), record.recipient);
    const encrypted = Buffer.from(record.encrypted, 'base64');
    assert.equal(encrypted.toString('base64'), record.encrypted);
    envelope = openEnvelope(privateKey, record.wrappedKey);
    recovered = envelope.decrypt(encrypted, format);
    assert.equal(recovered.length, fixture.length);
    assert.ok(crypto.timingSafeEqual(recovered, fixture));
    console.log(JSON.stringify({ syntheticRecovery: 'PASS', recipient: record.recipient,
      artifactSha256: sha(bytes), syntheticSha256: sha(recovered) }));
  } finally {
    recovered?.fill(0);
    envelope?.dispose();
    privateKey.fill(0);
  }
}

try {
  const [command, ...args] = process.argv.slice(2);
  assert.equal(args.length, 3);
  if (command === 'create-challenge') createChallenge(...args);
  else if (command === 'verify-challenge') verifyChallenge(...args);
  else throw new Error('Invalid synthetic command');
} catch {
  console.error('Synthetic challenge stopped; no private error details emitted.');
  process.exitCode = 1;
}
