'use strict';

// Strictly one synthetic staging object; not a general Storage reader. This
// never accepts arbitrary paths or media and does not write or print bytes/URL.
const { createHash } = require('node:crypto');
const ORIGIN = 'https://xsgzxadwuxuziubglvps.supabase.co';
const PATH = '/storage/v1/object/sign/bmre-storage-drill-d0bc73f8/synthetic.txt';
const EXPECTED_SHA = '65a54ea39d195a55c7521c7ab452b91747921307cb5383d4ae7db7c4d288d0e8';
const BYTES = 62;
const MAX_URL = 8192;
const INPUT_TIMEOUT_MS = 3000;

function validUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL || /[\r\n]/.test(value)) return false;
  try {
    const url = new URL(value);
    if (value.split('?')[0] !== ORIGIN + PATH || url.origin !== ORIGIN || url.pathname !== PATH ||
        url.username || url.password || url.hash) return false;
    const params = [...url.searchParams.entries()];
    return params.length === 1 && params[0][0] === 'token' && params[0][1].length > 0;
  } catch { return false; }
}

async function verifySyntheticRead(value, fetchImpl = globalThis.fetch, timeoutMs = 10000) {
  if (!validUrl(value) || typeof fetchImpl !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) {
    return { ok: false, reason: 'invalid_request' };
  }
  const controller = new AbortController();
  let timer;
  const operation = async () => {
    const response = await fetchImpl(value, { method: 'GET', redirect: 'manual', signal: controller.signal });
    if (response.status !== 200 || !response.body) return { ok: false, reason: 'http_failure' };
    const sizeHeader = response.headers?.get('content-length');
    if (sizeHeader !== null && sizeHeader !== undefined && sizeHeader !== String(BYTES)) {
      return { ok: false, reason: 'size_mismatch' };
    }
    const reader = response.body.getReader();
    const hash = createHash('sha256');
    let size = 0;
    try {
      for (;;) {
        const { value: chunk, done } = await reader.read();
        if (done) break;
        if (!(chunk instanceof Uint8Array)) return { ok: false, reason: 'read_failure' };
        // Check each chunk after receipt. Fetch and the network stack may have
        // already received more than 62 bytes; this is not a hard egress cap.
        size += chunk.byteLength;
        if (size > BYTES) { await reader.cancel().catch(() => {}); return { ok: false, reason: 'size_mismatch' }; }
        hash.update(chunk);
      }
    } finally { reader.releaseLock(); }
    if (size !== BYTES) return { ok: false, reason: 'size_mismatch' };
    if (hash.digest('hex') !== EXPECTED_SHA) return { ok: false, reason: 'hash_mismatch' };
    return { ok: true, synthetic: true, bytes: BYTES, sha256: EXPECTED_SHA };
  };
  try {
    return await Promise.race([operation(), new Promise(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve({ ok: false, reason: 'timeout' }); }, timeoutMs);
    })]);
  } catch { return { ok: false, reason: 'read_failure' }; }
  finally { clearTimeout(timer); controller.abort(); }
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let value = '';
    let bytes = 0;
    const cleanup = () => {
      clearTimeout(timer);
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      process.stdin.off('error', onError);
    };
    const fail = () => { cleanup(); process.stdin.destroy(); reject(Error('invalid input')); };
    const onData = chunk => {
      bytes += chunk.length;
      if (bytes > MAX_URL + 2) return fail();
      value += chunk.toString('utf8');
    };
    const onEnd = () => { cleanup(); resolve(value.replace(/\r?\n$/, '')); };
    const onError = () => fail();
    const timer = setTimeout(fail, INPUT_TIMEOUT_MS);
    process.stdin.on('data', onData);
    process.stdin.once('end', onEnd);
    process.stdin.once('error', onError);
  });
}

if (require.main === module) {
  (async () => {
    if (process.argv.length !== 2 || process.stdin.isTTY) return { ok: false, reason: 'invalid_request' };
    return verifySyntheticRead(await readStdin());
  })().catch(() => ({ ok: false, reason: 'invalid_request' })).then(result => {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!result.ok) process.exitCode = 1;
  });
}

module.exports = { verifySyntheticRead, readStdin };
