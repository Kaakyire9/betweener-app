/* global Buffer, __dirname, __filename */
'use strict';

// Synthetic-only exercise of the prepared archive format. No network, user data,
// production credentials, external key paths, or hosted Storage are used.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fork } = require('node:child_process');
const { createEnvelope, openEnvelope, recipientFingerprint } = require('./lib/bmre-synthetic-envelope.cjs');

const format = 'betweener-protected-media-v1';
const objectId = '00000000-0000-4000-8000-000000000001';
const fixture = Buffer.from('Betweener synthetic object only; no customer media.\n');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(JSON.stringify(value));
const aad = (hash, suffix) => `${format}:${hash}:${suffix}`;
const root = path.resolve(__dirname, '..', '.tmp');

function createCapture(publicPem, cipherFile = '001.bin', mutateManifest = value => value) {
  const source = json({ synthetic: true, objects: [{ id: objectId, size: fixture.length }] });
  const manifestHash = sha(source);
  const envelope = createEnvelope(publicPem, recipientFingerprint(publicPem));
  try {
    const manifest = mutateManifest({ synthetic: true, objects: [{ id: objectId, size: fixture.length,
      cipherFile, sha256: sha(fixture) }] });
    return {
      header: { format, manifestHash, recipient: recipientFingerprint(publicPem), wrappedKey: envelope.wrappedKey },
      object: envelope.encrypt(fixture, aad(manifestHash, objectId)),
      manifest: envelope.encrypt(json(manifest), aad(manifestHash, 'manifest')),
    };
  } finally { envelope.dispose(); }
}

function restore(privatePem, header, encryptedManifest, encryptedObject, expectedHash, target) {
  // This drill accepts only its own exact synthetic fixture, never real archives.
  assert.equal(header.format, format);
  assert.equal(header.manifestHash, expectedHash);
  assert.equal(header.recipient, recipientFingerprint(crypto.createPublicKey(privatePem).export({ type: 'spki', format: 'pem' })));
  const envelope = openEnvelope(privatePem, header.wrappedKey);
  let bytes;
  try {
    const manifest = JSON.parse(envelope.decrypt(encryptedManifest, aad(expectedHash, 'manifest')).toString('utf8'));
    assert.deepEqual(Object.keys(manifest).sort(), ['objects', 'synthetic']);
    assert.equal(manifest.synthetic, true);
    assert.ok(Array.isArray(manifest.objects));
    assert.equal(manifest.objects.length, 1);
    const object = manifest.objects[0];
    assert.deepEqual(Object.keys(object).sort(), ['cipherFile', 'id', 'sha256', 'size']);
    assert.equal(object.id, objectId);
    assert.equal(object.cipherFile, '001.bin');
    assert.equal(object.size, fixture.length);
    assert.equal(object.sha256, sha(fixture));
    // Bind the decrypted object identity and size to the independently supplied
    // source-manifest hash, rather than trusting encrypted metadata on its own.
    assert.equal(sha(json({ synthetic: true, objects: [{ id: object.id, size: object.size }] })), expectedHash);
    bytes = envelope.decrypt(encryptedObject, aad(expectedHash, object.id));
    assert.equal(object.size, bytes.length);
    assert.equal(object.sha256, sha(bytes));
    assert.equal(sha(bytes), sha(fixture));
    fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
  } finally {
    bytes?.fill(0);
    envelope.dispose();
  }
}

function keys() {
  return crypto.generateKeyPairSync('rsa', { modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
}

async function main() {
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'synthetic-media-drill-'));
  const archive = path.join(dir, 'archive');
  const destination = path.join(dir, 'restore');
  fs.mkdirSync(archive);
  fs.mkdirSync(destination);
  try {
    const owner = keys();
    const wrong = keys();
    const capture = createCapture(owner.publicKey);
    const forbiddenNames = ['../escape.bin', 'C:\\escape.bin', '/escape.bin'].map(name => {
      const value = createCapture(owner.publicKey, name);
      return { header: value.header, manifest: value.manifest.toString('base64'), object: value.object.toString('base64') };
    });
    // These manifests are genuinely authenticated by the synthetic key.  They
    // exercise semantic validation after decryption, not just GCM tampering.
    const badManifests = [
      value => ({ ...value, extra: true }),
      value => ({ ...value, synthetic: false }),
      value => ({ ...value, objects: [value.objects[0], value.objects[0]] }),
      value => ({ ...value, objects: [{ ...value.objects[0], extra: true }] }),
      value => ({ ...value, objects: [{ ...value.objects[0], id: 'other' }] }),
      value => ({ ...value, objects: [{ ...value.objects[0], size: value.objects[0].size + 1 }] }),
      value => ({ ...value, objects: [{ ...value.objects[0], sha256: '0'.repeat(64) }] }),
    ].map(change => {
      const value = createCapture(owner.publicKey, '001.bin', change);
      return { header: value.header, manifest: value.manifest.toString('base64'), object: value.object.toString('base64') };
    });
    fs.writeFileSync(path.join(archive, 'envelope.json'), json(capture.header), { flag: 'wx' });
    fs.writeFileSync(path.join(archive, 'manifest.bin'), capture.manifest, { flag: 'wx' });
    fs.writeFileSync(path.join(archive, '001.bin'), capture.object, { flag: 'wx' });
    const recovered = await new Promise((resolve, reject) => {
      const child = fork(__filename, ['--restore-synthetic-child'], { silent: true,
        execArgv: ['--require', path.resolve(__dirname, '..', 'test/offline-network-guard.cjs')] });
      let result;
      child.on('message', message => { result = message; });
      child.on('error', reject);
      child.on('exit', code => code === 0 && result?.ok ? resolve(result) : reject(new Error('Synthetic restore subprocess failed')));
      child.send({ dir, privatePem: owner.privateKey, wrongPrivatePem: wrong.privateKey,
        expectedHash: capture.header.manifestHash, forbiddenNames, badManifests });
    });
    assert.equal(sha(fs.readFileSync(path.join(destination, 'synthetic.bin'))), sha(fixture));
    assert.deepEqual(fs.readdirSync(destination), ['synthetic.bin']);
    console.log(JSON.stringify({ status: 'PASS', syntheticOnly: true, offlineGuard: true,
      separateRecoveryProcess: true, disposablePrivateKeyPersisted: false,
      ciphertextFormat: format, checks: recovered.checks }));
  } finally {
    // The only deleted directory is the uniquely created synthetic drill directory.
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function childMain(input) {
  const dir = path.resolve(input.dir);
  assert.equal(path.dirname(dir).toLowerCase(), root.toLowerCase());
  assert.match(path.basename(dir), /^synthetic-media-drill-/);
  const archive = path.join(dir, 'archive');
  const target = path.join(dir, 'restore', 'synthetic.bin');
  const header = JSON.parse(fs.readFileSync(path.join(archive, 'envelope.json'), 'utf8'));
  const manifest = fs.readFileSync(path.join(archive, 'manifest.bin'));
  const object = fs.readFileSync(path.join(archive, '001.bin'));
  const attempt = (key, h, m, o, hash) => restore(key, h, m, o, hash, target);
  const failClosed = fn => { assert.throws(fn); assert.equal(fs.existsSync(target), false); };
  failClosed(() => attempt(input.wrongPrivatePem, header, manifest, object, input.expectedHash));
  failClosed(() => attempt(input.privatePem, { ...header, manifestHash: '0'.repeat(64) }, manifest, object, input.expectedHash));
  failClosed(() => attempt(input.privatePem, { ...header, manifestHash: '0'.repeat(64) }, manifest, object, '0'.repeat(64)));
  const corruptObject = Buffer.from(object); corruptObject[12] ^= 1;
  failClosed(() => attempt(input.privatePem, header, manifest, corruptObject, input.expectedHash));
  failClosed(() => attempt(input.privatePem, header, manifest, object.subarray(0, 10), input.expectedHash));
  const corruptManifest = Buffer.from(manifest); corruptManifest[12] ^= 1;
  failClosed(() => attempt(input.privatePem, header, corruptManifest, object, input.expectedHash));
  const wrongIdentity = { ...header, recipient: '0'.repeat(64) };
  failClosed(() => attempt(input.privatePem, wrongIdentity, manifest, object, input.expectedHash));
  for (const bad of input.forbiddenNames) {
    failClosed(() => attempt(input.privatePem, bad.header, Buffer.from(bad.manifest, 'base64'),
      Buffer.from(bad.object, 'base64'), bad.header.manifestHash));
  }
  for (const bad of input.badManifests) {
    failClosed(() => attempt(input.privatePem, bad.header, Buffer.from(bad.manifest, 'base64'),
      Buffer.from(bad.object, 'base64'), input.expectedHash));
  }
  attempt(input.privatePem, header, manifest, object, input.expectedHash);
  assert.throws(() => attempt(input.privatePem, header, manifest, object, input.expectedHash));
  return { ok: true, checks: ['round-trip and SHA-256', 'wrong private key', 'wrong trusted manifest hash',
    'wrong associated data', 'corrupted object', 'truncated object', 'corrupted manifest', 'wrong recipient identity',
    'traversal and absolute filenames', 'authenticated malformed manifests and source-manifest binding',
    'no output on failure', 'exclusive-create on existing output'] };
}

if (process.argv[2] === '--restore-synthetic-child') {
  process.once('message', input => {
    try { process.send(childMain(input), () => process.exit(0)); }
    catch { process.exit(1); }
  });
} else if (process.argv.length === 2) {
  main().catch(error => { console.error(`Synthetic drill failed: ${error.message}`); process.exitCode = 1; });
} else {
  console.error('This script only runs its own synthetic fixture.');
  process.exitCode = 1;
}
