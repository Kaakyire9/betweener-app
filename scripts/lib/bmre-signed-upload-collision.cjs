'use strict';

// Supplemental signed-upload experiment, restricted to two synthetic fixtures.
// This does not test the ordinary POST upload endpoint or establish identity scope.
const { createHash, randomBytes } = require('node:crypto');
const { Buffer } = require('node:buffer');
const ORIGIN = 'https://xsgzxadwuxuziubglvps.supabase.co';
const BUCKET = 'bmre-storage-drill-d0bc73f8';
const TARGET = 'bmre-test-occupied-9e7a.txt';
const CONTROL = 'bmre-collision-control-aacb46a57883eeb87afd67899f0a01b2.txt';
const TARGET_SHA = 'cc9ae05fe1fde7b760268884d4fb77b7abf76051e10780f960803b9b4e305b20';
const PAYLOAD = Buffer.from('Synthetic signed-upload collision rehearsal.\n');
const hash = data => createHash('sha256').update(data).digest('hex');

async function readBounded(response) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.length;
      if (length > 4096) { await reader.cancel().catch(() => {}); return null; }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
}

// No caller-controlled path or origin, retries, deletion, token logging or CLI.
// Callers must independently review issuance and cache freshness before live use.
async function rehearseSignedUpload({ apiKey, issuerToken, fetchImpl = globalThis.fetch, random = randomBytes, timeoutMs = 10000 }) {
  if (typeof apiKey !== 'string' || !apiKey || /[\r\n]/.test(apiKey) ||
      typeof issuerToken !== 'string' || !issuerToken || /[\r\n]/.test(issuerToken) ||
      typeof fetchImpl !== 'function' || typeof random !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) return { ok: false, stage: 'invalid_input' };
  let suffix;
  try { suffix = random(16).toString('hex'); } catch { return { ok: false, stage: 'invalid_input' }; }
  if (!/^[0-9a-f]{32}$/.test(suffix)) return { ok: false, stage: 'invalid_input' };

  let readNumber = 0;
  async function request(url, options) {
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url, { ...options, redirect: 'manual', signal: controller.signal });
          return { status: response.status, body: await readBounded(response) };
        })(),
        new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('deadline')); }, timeoutMs); }),
      ]);
    } finally { clearTimeout(timer); controller.abort(); }
  }
  const base = `${ORIGIN}/storage/v1/object`;
  const signPath = name => `/storage/v1/object/upload/sign/${BUCKET}/${name}`;
  const auth = { apikey: apiKey, authorization: `Bearer ${issuerToken}` };
  async function read(name) {
    // Unique query strings reduce stale-cache risk; they do not prove freshness.
    const r = await request(`${base}/authenticated/${BUCKET}/${name}?bmre_nonce=${suffix}-${++readNumber}`, {
      method: 'GET', headers: { ...auth, 'cache-control': 'no-cache' },
    });
    return r.status === 200 && r.body ? hash(r.body) : null;
  }
  async function sign(name) {
    const r = await request(`${ORIGIN}${signPath(name)}`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json', 'x-upsert': 'false' }, body: '{}',
    });
    if (r.status < 200 || r.status >= 300 || !r.body) return null;
    try {
      const data = JSON.parse(r.body.toString('utf8'));
      // The official SDK prefixes its storage base URL to data.url.
      if (typeof data.url !== 'string' || !data.url.startsWith('/object/upload/sign/')) return null;
      const url = new URL(`${ORIGIN}/storage/v1${data.url}`);
      if (url.origin !== ORIGIN || url.pathname !== signPath(name) || url.username || url.password || url.hash ||
          [...url.searchParams.keys()].length !== 1 || !url.searchParams.get('token')) return null;
      return url.toString();
    } catch { return null; }
  }
  const put = url => request(url, { method: 'PUT', headers: { apikey: apiKey, 'content-type': 'text/plain', 'x-upsert': 'false' }, body: PAYLOAD });
  let before;
  try { before = await read(TARGET); } catch { return { ok: false, stage: 'before_read_failed' }; }
  if (before !== TARGET_SHA) return { ok: false, stage: 'before_mismatch' };
  let controlUrl;
  try { controlUrl = await sign(CONTROL); } catch { return { ok: false, stage: 'control_sign_uncertain' }; }
  if (!controlUrl) return { ok: false, stage: 'control_sign_failed' };
  try {
    const r = await put(controlUrl);
    if (r.status < 200 || r.status >= 300) return { ok: false, stage: 'control_upload_failed', status: r.status };
    if (await read(CONTROL) !== hash(PAYLOAD)) return { ok: false, stage: 'control_read_failed' };
  } catch { return { ok: false, stage: 'control_upload_uncertain' }; }
  let targetUrl;
  try { targetUrl = await sign(TARGET); } catch { targetUrl = null; }
  let collision = null;
  if (targetUrl) { try { collision = await put(targetUrl); } catch { /* outcome uncertain */ } }
  let after;
  try { after = await read(TARGET); } catch { after = null; }
  const same = after === TARGET_SHA;
  let duplicate = false;
  if (collision && [400, 409].includes(collision.status) && collision.body) {
    try {
      const value = JSON.parse(collision.body.toString('utf8'));
      duplicate = /^(Duplicate|Asset Already Exists)$/i.test(value.error || value.code || '') ||
        /^(The resource already exists\.?|Asset Already Exists)$/i.test(value.message || '');
    } catch { /* No recognized duplicate result. */ }
  }
  const stage = !same ? 'after_mismatch_or_unavailable' : !targetUrl ? 'target_sign_unavailable' :
    !collision ? 'collision_uncertain' : duplicate ? 'collision_rejected' : 'unexpected_collision_response';
  return { ok: same && duplicate, stage, status: collision?.status ?? null, beforeMatches: true, afterMatches: same };
}

module.exports = { rehearseSignedUpload };
