/* global Buffer, __dirname */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const vm = require('node:vm');
const { createHash, webcrypto } = require('node:crypto');
const { createEnvelope } = require('../scripts/lib/bmre-synthetic-envelope.cjs');
const { createSyntheticArchive } = require('../scripts/create-phone-synthetic-archive.cjs');

const html = fs.readFileSync(path.join(__dirname, '../harnesses/bmre-phone-recovery/synthetic-recovery.html'), 'utf8');
const script = html.match(/<script>\s*([\s\S]*?)\s*<\/script>/)[1];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fixture = Buffer.from('Betweener protected media recovery — synthetic fixture v1\n');
const format = 'betweener-protected-media-synthetic-v1';

function harness(secure = true) {
  const context = vm.createContext({ crypto: webcrypto, isSecureContext: secure, Uint8Array,
    TextEncoder, TextDecoder, btoa, atob });
  vm.runInContext(`${script}\nglobalThis.testApi = syntheticPhoneRecovery;`, context);
  return context.testApi;
}

function challenge(recipient, plaintext = fixture) {
  const envelope = createEnvelope(recipient.publicPem, recipient.fingerprint);
  try {
    return Buffer.from(JSON.stringify({ format, recipient: recipient.fingerprint,
      wrappedKey: envelope.wrappedKey, encrypted: envelope.encrypt(plaintext, format).toString('base64') }));
  } finally { envelope.dispose(); }
}

test('phone WebCrypto reads the existing Node envelope and keeps its private key nonextractable', async () => {
  const api = harness();
  const recipient = await api.create();
  assert.equal(recipient.privateKey.extractable, false);
  await assert.rejects(webcrypto.subtle.exportKey('pkcs8', recipient.privateKey));
  const input = challenge(recipient);
  const proof = await api.verify(recipient, input, sha(input));
  assert.equal(proof.syntheticSha256, sha(fixture));
  assert.equal(proof.archiveSha256, sha(input));
  assert.equal(proof.recipient, recipient.fingerprint);
});

test('rejects an insecure context and malformed or mismatched challenges', async () => {
  await assert.rejects(harness(false).create(), /Secure context/);
  const api = harness();
  const recipient = await api.create();
  const other = await api.create();
  const input = challenge(recipient);
  await assert.rejects(api.verify(recipient, input, '0'.repeat(64)), /checksum/);
  await assert.rejects(api.verify(other, input, sha(input)), /recipient/);
  await assert.rejects(api.verify(recipient, Buffer.alloc(8193), sha(Buffer.alloc(8193))), /size/);
  await assert.rejects(api.verify(recipient, input, 'not a digest'), /SHA-256/);
  const altered = JSON.parse(input);
  altered.encrypted = '%%';
  const badBase64 = Buffer.from(JSON.stringify(altered));
  await assert.rejects(api.verify(recipient, badBase64, sha(badBase64)), /base64/);
});

test('authenticated tampering and a different plaintext fail even with recalculated file hashes', async () => {
  const api = harness();
  const recipient = await api.create();
  const altered = JSON.parse(challenge(recipient));
  const ciphertext = Buffer.from(altered.encrypted, 'base64');
  ciphertext[12] ^= 1;
  altered.encrypted = ciphertext.toString('base64');
  const tampered = Buffer.from(JSON.stringify(altered));
  await assert.rejects(api.verify(recipient, tampered, sha(tampered)));
  const wrongFixture = challenge(recipient, Buffer.from('other data'));
  await assert.rejects(api.verify(recipient, wrongFixture, sha(wrongFixture)), /Unexpected fixture/);
});

test('page has no external resources, network permission, or embedded private key', () => {
  assert.match(html, /default-src 'none'; connect-src 'none'/);
  assert.doesNotMatch(html, /<(?:script|link|img|iframe)[^>]+(?:src|href)=/i);
  assert.doesNotMatch(script, /\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/);
  assert.doesNotMatch(html, /-----BEGIN (?:RSA )?PRIVATE KEY-----/);
});

test('portable synthetic archive decrypts both authenticated manifest and 62-byte object', async () => {
  const api = harness();
  const recipient = await api.create();
  const archive = createSyntheticArchive(recipient.publicPem, recipient.fingerprint);
  const proof = await api.verifyArchive(recipient, archive, sha(archive));
  assert.equal(proof.bytes, 62);
  assert.equal(proof.syntheticSha256, '65a54ea39d195a55c7521c7ab452b91747921307cb5383d4ae7db7c4d288d0e8');
  assert.equal(proof.archiveSha256, sha(archive));
  assert.equal(proof.recipient, recipient.fingerprint);
  assert.throws(() => createSyntheticArchive(recipient.publicPem, '0'.repeat(64)), /fingerprint/);
});

test('portable archive rejects altered manifest, object, recipient and checksum', async () => {
  const api = harness();
  const recipient = await api.create();
  const other = await api.create();
  const archive = createSyntheticArchive(recipient.publicPem, recipient.fingerprint);
  await assert.rejects(api.verifyArchive(other, archive, sha(archive)), /recipient/);
  await assert.rejects(api.verifyArchive(recipient, archive, '0'.repeat(64)), /checksum/);
  for (const field of ['encryptedManifest', 'encryptedObject']) {
    const modified = JSON.parse(archive);
    const bytes = Buffer.from(modified[field], 'base64');
    bytes[12] ^= 1;
    modified[field] = bytes.toString('base64');
    const tampered = Buffer.from(JSON.stringify(modified));
    await assert.rejects(api.verifyArchive(recipient, tampered, sha(tampered)));
  }
  const changedContext = JSON.parse(archive);
  changedContext.objectId = 'different';
  const invalidContext = Buffer.from(JSON.stringify(changedContext));
  await assert.rejects(api.verifyArchive(recipient, invalidContext, sha(invalidContext)), /Unexpected archive/);
  await assert.rejects(harness(false).verifyArchive(recipient, archive, sha(archive)), /Secure context/);
});

test('archive CLI uses a public key only and refuses to overwrite its output', async () => {
  const api = harness();
  const recipient = await api.create();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bmre-phone-synthetic-'));
  try {
    const publicPath = path.join(dir, 'public.pem');
    const outputPath = path.join(dir, 'archive.json');
    fs.writeFileSync(publicPath, recipient.publicPem, { flag: 'wx' });
    const cli = path.join(__dirname, '../scripts/create-phone-synthetic-archive.cjs');
    const run = () => spawnSync(process.execPath, [cli, publicPath, recipient.fingerprint, outputPath], { encoding: 'utf8' });
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    const archive = fs.readFileSync(outputPath);
    assert.equal(JSON.parse(first.stdout).archiveSha256, sha(archive));
    assert.equal((await api.verifyArchive(recipient, archive, sha(archive))).bytes, 62);
    assert.notEqual(run().status, 0);
    assert.equal(sha(fs.readFileSync(outputPath)), sha(archive));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
