'use strict';

// Synthetic-only qualification. The signer and bearer never leave this API.
const { verifySyntheticRead } = require('../verify-bmre-staging-synthetic-read.cjs');

const ORIGIN = 'https://xsgzxadwuxuziubglvps.supabase.co';
const OBJECT_PATH = '/storage/v1/object/sign/bmre-storage-drill-d0bc73f8/synthetic.txt';
const OTHER_PATH = '/storage/v1/object/sign/bmre-storage-drill-d0bc73f8/bmre-test-occupied-9e7a.txt';
const DENIED = new Set([400, 401, 403, 404]);

async function denied(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const request = async () => {
    const response = await fetchImpl(url, { method: 'GET', redirect: 'manual', signal: controller.signal });
    if (response.body) await response.body.cancel().catch(() => {});
    return DENIED.has(response.status);
  };
  try {
    return await Promise.race([request(), new Promise(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(false); }, timeoutMs);
    })]);
  } catch { return false; }
  finally { clearTimeout(timer); controller.abort(); }
}

async function verifySyntheticCapabilityScope(value, fetchImpl = globalThis.fetch, timeoutMs = 10000) {
  if (typeof value !== 'string' || typeof fetchImpl !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) return { ok: false, reason: 'invalid_request' };
  // The existing helper rejects unexpected origins, paths, query strings,
  // redirects and malformed inputs before making a request.
  const positive = await verifySyntheticRead(value, fetchImpl, timeoutMs);
  if (!positive.ok) return { ok: false, reason: 'positive_read_unverified' };
  let url;
  try { url = new URL(value); } catch { return { ok: false, reason: 'invalid_request' }; }
  if (url.origin !== ORIGIN || url.pathname !== OBJECT_PATH) return { ok: false, reason: 'invalid_request' };
  const withoutToken = `${ORIGIN}${OBJECT_PATH}`;
  const otherObject = `${ORIGIN}${OTHER_PATH}${url.search}`;
  const [missingDenied, otherDenied] = await Promise.all([
    denied(withoutToken, fetchImpl, timeoutMs), denied(otherObject, fetchImpl, timeoutMs),
  ]);
  if (!missingDenied || !otherDenied) return { ok: false, reason: 'negative_read_unverified' };
  return { ok: true, synthetic: true, missingTokenDenied: true, otherObjectDenied: true };
}

module.exports = { verifySyntheticCapabilityScope };
