'use strict';

// Synthetic-only rehearsal: the exact URL and 62-byte digest are enforced by
// the existing reader. This is not a production backup or a durable key test.
const { createHash, generateKeyPairSync } = require('node:crypto');
const { mkdtemp, readFile, writeFile, unlink, rmdir } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { verifySyntheticRead, readStdin } = require('./verify-bmre-staging-synthetic-read.cjs');
const { createEnvelope, openEnvelope, recipientFingerprint } = require('./lib/bmre-synthetic-envelope.cjs');

const EXPECTED_SIZE = 62;
const AAD = 'bmre-staging-synthetic-only-v1';
const PREFIX = 'bmre-synthetic-capture-';

// Collect bounded chunks in memory while the audited reader controls the URL,
// status, digest and timeout. Never create a file until verification succeeds.
function collectingFetch(fetchImpl, chunks, captureState) {
  let size = 0;
  return async (url, options) => {
    const response = await fetchImpl(url, options);
    if (!response.body) return response;
    return {
      status: response.status,
      headers: response.headers,
      body: { getReader() {
        const reader = response.body.getReader();
        return {
          async read() {
            const result = await reader.read();
            if (!result.done && result.value instanceof Uint8Array) {
              size += result.value.byteLength;
              if (captureState.active && size <= EXPECTED_SIZE) chunks.push(Buffer.from(result.value));
            }
            return result;
          },
          cancel: (...args) => reader.cancel(...args),
          releaseLock: () => reader.releaseLock(),
        };
      } },
    };
  };
}

async function syntheticCaptureAndRestore(url, fetchImpl = globalThis.fetch, timeoutMs = 10000) {
  const chunks = [];
  const captureState = { active: true };
  let source;
  let restored;
  let envelope;
  let opened;
  let dir;
  let file;
  async function removeArtifacts() {
    if (file) {
      try { await unlink(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      file = undefined;
    }
    if (dir) {
      try { await rmdir(dir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      dir = undefined;
    }
  }
  try {
    if (typeof fetchImpl !== 'function') return { ok: false, reason: 'invalid_request' };
    const checked = await verifySyntheticRead(url, collectingFetch(fetchImpl, chunks, captureState), timeoutMs);
    if (!checked.ok) return checked;
    source = Buffer.concat(chunks);
    if (source.length !== checked.bytes || createHash('sha256').update(source).digest('hex') !== checked.sha256) {
      return { ok: false, reason: 'capture_mismatch' };
    }
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    envelope = createEnvelope(keys.publicKey, recipientFingerprint(keys.publicKey));
    const ciphertext = envelope.encrypt(source, AAD);
    dir = await mkdtemp(path.join(os.tmpdir(), PREFIX));
    file = path.join(dir, 'synthetic-envelope.json');
    await writeFile(file, JSON.stringify({ version: 1, wrappedKey: envelope.wrappedKey,
      ciphertext: ciphertext.toString('base64') }), { flag: 'wx', mode: 0o600 });
    const archive = JSON.parse(await readFile(file, 'utf8'));
    if (archive.version !== 1 || typeof archive.ciphertext !== 'string') throw Error('invalid archive');
    opened = openEnvelope(keys.privateKey, archive.wrappedKey);
    restored = opened.decrypt(Buffer.from(archive.ciphertext, 'base64'), AAD);
    if (restored.length !== checked.bytes || createHash('sha256').update(restored).digest('hex') !== checked.sha256) {
      return { ok: false, reason: 'restore_mismatch' };
    }
    await removeArtifacts();
    return { ok: true, synthetic: true, bytes: checked.bytes, sha256: checked.sha256,
      temporaryArchive: 'removed', key: 'ephemeral_discarded_after_process', restore: 'same_process_only' };
  } catch {
    return { ok: false, reason: 'drill_failed' };
  } finally {
    captureState.active = false;
    for (const chunk of chunks) chunk.fill(0);
    source?.fill(0);
    restored?.fill(0);
    envelope?.dispose();
    opened?.dispose();
    // On failure, best-effort cleanup is confined to the new temp directory.
    await removeArtifacts().catch(() => {});
  }
}

if (require.main === module) {
  (async () => {
    if (process.argv.length !== 2 || process.stdin.isTTY) return { ok: false, reason: 'invalid_request' };
    return syntheticCaptureAndRestore(await readStdin());
  })().catch(() => ({ ok: false, reason: 'invalid_request' })).then(result => {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
  });
}

module.exports = { syntheticCaptureAndRestore, collectingFetch };
