/* global __dirname */
'use strict';

// Explicitly staging-only and synthetic-only. The publishable issuer has
// other project permissions; the worker receives only the signed object URL.
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { runReadWorker } = require('./lib/bmre-synthetic-scope-process.cjs');

const ORIGIN = 'https://xsgzxadwuxuziubglvps.supabase.co';
const OBJECT = '/object/sign/bmre-storage-drill-d0bc73f8/synthetic.txt';

async function main() {
  const env = parseEnv(fs.readFileSync(path.join(__dirname, '..', '.env.local'), 'utf8'));
  if (env.EXPO_PUBLIC_SUPABASE_URL?.replace(/\/$/, '') !== ORIGIN || !env.EXPO_PUBLIC_SUPABASE_ANON_KEY) throw Error('issuer_unavailable');
  const response = await fetch(`${ORIGIN}/storage/v1${OBJECT}`, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: { 'content-type': 'application/json', apikey: env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
      authorization: `Bearer ${env.EXPO_PUBLIC_SUPABASE_ANON_KEY}` },
    body: JSON.stringify({ expiresIn: 60 }),
  });
  if ([400, 401, 403, 404].includes(response.status)) throw Error('signing_denied');
  if (response.status !== 200) throw Error('signing_failed');
  const body = await response.json();
  const signed = body.signedURL;
  if (typeof signed !== 'string' || !signed.startsWith(`${OBJECT}?token=`)) throw Error('unexpected_signed_path');
  const result = await runReadWorker(`${ORIGIN}/storage/v1${signed}`);
  if (!result.ok) throw Error(result.reason);
  return result;
}

main().then(result => process.stdout.write(`${JSON.stringify(result)}\n`)).catch(error => {
  const reason = error.message === 'signing_denied' ? 'signing_denied' : 'check_failed';
  process.stderr.write(`${JSON.stringify({ ok: false, reason })}\n`);
  process.exitCode = 1;
});
