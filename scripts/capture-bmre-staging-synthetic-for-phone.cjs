'use strict';

// A one-object, disposable-key drill, not a general or production backup tool.
// The owner controls the corresponding disposable age private key. No secrets,
// source bytes, or URLs are printed; no plaintext is intentionally written.
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { mkdtemp, readFile, writeFile, unlink, rmdir } = require('node:fs/promises');
const path = require('node:path');
const { verifySyntheticRead, readStdin } = require('./verify-bmre-staging-synthetic-read.cjs');
const { collectingFetch } = require('./drill-bmre-staging-synthetic-capture.cjs');

const ROOT = path.resolve(__dirname, '..');
const AGE = path.join(ROOT, '.tmp', 'age-v1.3.2-qualification', 'unpacked', 'age', 'age.exe');
// Pin this local binary to the previously qualified executable; this does not
// itself attest its distribution source or make it suitable for real backups.
const AGE_SHA = '2821a4ed191da07372acd302e5f6feae7a7985e285e1417765ebe74025af45f0';
const RECIPIENT = 'age1agnea0g9h699eac0zqnd9xt4tu6xxccempz9e0npmy8fjjwqqqmq0fkmc2';
const FORMAT = Buffer.from('age-encryption.org/v1\n');
const MAX_CIPHERTEXT = 4096;

async function encryptSynthetic(source) {
  const binary = await readFile(AGE);
  if (createHash('sha256').update(binary).digest('hex') !== AGE_SHA) throw Error('age binary mismatch');
  return new Promise((resolve, reject) => {
    const child = spawn(AGE, ['-r', RECIPIENT], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) { child.kill(); reject(Error('encryption failed')); } else resolve(value);
    };
    const timer = setTimeout(() => finish(true), 10000);
    child.on('error', () => finish(true));
    child.stdin.on('error', () => finish(true));
    child.stdout.on('error', () => finish(true));
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_CIPHERTEXT) return finish(true);
      chunks.push(chunk);
    });
    child.on('close', code => {
      if (code !== 0) return finish(true);
      finish(false, Buffer.concat(chunks));
    });
    child.stdin.end(source);
  });
}

async function captureForPhone(url, fetchImpl = globalThis.fetch, encryptImpl = encryptSynthetic, timeoutMs = 10000) {
  const chunks = [];
  const state = { active: true };
  let source;
  let dir;
  let file;
  let completed = false;
  try {
    if (typeof fetchImpl !== 'function' || typeof encryptImpl !== 'function') return { ok: false, reason: 'invalid_request' };
    const verified = await verifySyntheticRead(url, collectingFetch(fetchImpl, chunks, state), timeoutMs);
    if (!verified.ok) return verified;
    source = Buffer.concat(chunks);
    if (source.length !== verified.bytes || createHash('sha256').update(source).digest('hex') !== verified.sha256) {
      return { ok: false, reason: 'capture_mismatch' };
    }
    const ciphertext = await encryptImpl(source);
    if (!Buffer.isBuffer(ciphertext) || ciphertext.length <= FORMAT.length || ciphertext.length > MAX_CIPHERTEXT ||
        !ciphertext.subarray(0, FORMAT.length).equals(FORMAT)) throw Error('invalid encrypted output');
    dir = await mkdtemp(path.join(ROOT, '.tmp', 'bmre-phone-stage-synthetic-'));
    file = path.join(dir, 'staging-synthetic.age');
    await writeFile(file, ciphertext, { flag: 'wx', mode: 0o600 });
    const diskBytes = await readFile(file);
    const sha256 = createHash('sha256').update(ciphertext).digest('hex');
    if (createHash('sha256').update(diskBytes).digest('hex') !== sha256) throw Error('ciphertext mismatch');
    completed = true;
    return { ok: true, synthetic: true, sourceBytes: verified.bytes, sourceSha256: verified.sha256,
      encryptedFile: file, encryptedSha256: sha256, recovery: 'owner_phone_not_yet_tested' };
  } catch {
    return { ok: false, reason: 'capture_failed' };
  } finally {
    state.active = false;
    for (const chunk of chunks) chunk.fill(0);
    source?.fill(0);
    if (!completed) {
      if (file) await unlink(file).catch(() => {});
      if (dir) await rmdir(dir).catch(() => {});
    }
  }
}

if (require.main === module) {
  (async () => {
    if (process.argv.length !== 2 || process.stdin.isTTY) return { ok: false, reason: 'invalid_request' };
    return captureForPhone(await readStdin());
  })().catch(() => ({ ok: false, reason: 'invalid_request' })).then(result => {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
  });
}

module.exports = { captureForPhone, encryptSynthetic };
