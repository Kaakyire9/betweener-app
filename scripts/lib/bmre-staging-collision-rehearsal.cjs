'use strict';

// Fixed synthetic staging fixture only. A caller must independently establish
// the identity's effective privileges before invoking this rehearsal.
const { createHash, randomBytes } = require('node:crypto');
const { Buffer } = require('node:buffer');
const ORIGIN = 'https://xsgzxadwuxuziubglvps.supabase.co';
const BUCKET = 'bmre-storage-drill-d0bc73f8';
const TARGET = 'bmre-test-occupied-9e7a.txt';
const TARGET_SHA = 'cc9ae05fe1fde7b760268884d4fb77b7abf76051e10780f960803b9b4e305b20';
const PAYLOAD = Buffer.from('Synthetic collision rehearsal; no user media.\n');
const HASH = b => createHash('sha256').update(b).digest('hex');

async function bounded(response, max) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const parts = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(parts, length);
      length += value.length;
      if (length > max) { await reader.cancel().catch(() => {}); return null; }
      parts.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
}

// Credentials and bytes are never included in returned results. No retry or
// delete: an ambiguous create/upload must be examined instead of repeated.
async function rehearseCollision({ apiKey, token, controlName, fetchImpl = globalThis.fetch, random = randomBytes, timeoutMs = 10000 }) {
  if (typeof apiKey !== 'string' || !apiKey || /[\r\n]/.test(apiKey) ||
      typeof token !== 'string' || !token || /[\r\n]/.test(token) || typeof fetchImpl !== 'function' ||
      typeof controlName !== 'string' || !/^bmre-collision-control-[0-9a-f]{32}\.txt$/.test(controlName) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) {
    return { ok: false, stage: 'invalid_input' };
  }
  const suffix = random(16).toString('hex');
  if (!/^[0-9a-f]{32}$/.test(suffix)) return { ok: false, stage: 'invalid_input' };
  // The caller must authorize this exact name before obtaining its identity.
  const control = controlName;
  const headers = { apikey: apiKey, authorization: `Bearer ${token}` };
  const url = (kind, name) => `${ORIGIN}/storage/v1/object/${kind}${BUCKET}/${name}`;
  let readNumber = 0;
  async function request(path, options) {
    const controller = new AbortController();
    let timer;
    try {
      const work = async () => {
        const response = await fetchImpl(path, { ...options, redirect: 'manual', signal: controller.signal });
        return { status: response.status, body: await bounded(response, 4096) };
      };
      return await Promise.race([work(), new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, timeoutMs);
      })]);
    } finally { clearTimeout(timer); controller.abort(); }
  }
  async function read(name) {
    // A distinct URL reduces stale-cache risk but is not proof of origin freshness.
    const nonce = `${suffix}-${++readNumber}`;
    const r = await request(`${url('authenticated/', name)}?bmre_nonce=${nonce}`, { method: 'GET', headers: { ...headers, 'cache-control': 'no-cache' } });
    return r.status === 200 && r.body ? HASH(r.body) : null;
  }
  const post = name => request(url('', name), { method: 'POST', headers: { ...headers, 'content-type': 'text/plain', 'x-upsert': 'false' }, body: PAYLOAD });
  let before;
  try { before = await read(TARGET); } catch { return { ok: false, stage: 'before_read_failed' }; }
  if (before !== TARGET_SHA) return { ok: false, stage: 'before_mismatch' };
  try {
    const created = await post(control);
    if (created.status < 200 || created.status >= 300) return { ok: false, stage: 'control_create_failed', status: created.status };
    if (await read(control) !== HASH(PAYLOAD)) return { ok: false, stage: 'control_read_failed', control };
  } catch { return { ok: false, stage: 'control_uncertain', control }; }
  let collision;
  try { collision = await post(TARGET); } catch { collision = null; }
  let after;
  try { after = await read(TARGET); } catch { after = null; }
  const same = after === TARGET_SHA;
  let duplicate = false;
  if (collision && [400, 409].includes(collision.status) && collision.body) {
    try {
      const value = JSON.parse(collision.body.toString('utf8'));
      duplicate = /^(Duplicate|Asset Already Exists)$/i.test(value.error || value.code || '') ||
        /^(The resource already exists|The resource already exists\.|Asset Already Exists)$/i.test(value.message || '');
    } catch { /* Unexpected response is not proof of collision. */ }
  }
  return { ok: !!collision && duplicate && same, stage: !same ? 'after_mismatch_or_unavailable' : !collision ? 'collision_uncertain' : duplicate ? 'collision_rejected' : 'unexpected_collision_response', status: collision?.status ?? null, beforeMatches: true, afterMatches: same, control };
}

module.exports = { rehearseCollision };
