/* global __dirname, Buffer */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const readline = require('node:readline');
const { cleanupContainer } = require('./bmre-container-cleanup.cjs');
const ORIGIN = 'https://xsgzxadwuxuziubglvps.supabase.co';
const TARGET = '/storage/v1/object/sign/bmre-storage-drill-d0bc73f8/synthetic.txt';
const OTHER = '/storage/v1/object/sign/bmre-storage-drill-d0bc73f8/bmre-test-occupied-9e7a.txt';
const IMAGE = 'sha256:43b9ba1142b8dcf33fa8f922ca1be85714adc444e0586c7cf7726daaeabc1bea';
const program = fs.readFileSync(path.join(__dirname, 'bmre-container-synthetic-worker.cjs'), 'utf8');

async function brokerGet(url, signed, fetchImpl, timeoutMs = 8000) {
  const controller = new AbortController();
  let timer;
  const operation = async () => {
    const response = await fetchImpl(url, { method: 'GET', redirect: 'manual', signal: controller.signal });
    if (controller.signal.aborted) { if (response.body) void response.body.cancel().catch(() => {}); throw Error('timeout'); }
    if (!signed || response.status !== 200) {
      if (response.body) await response.body.cancel().catch(() => {});
      return { status: response.status };
    }
    const reader = response.body?.getReader();
    if (!reader) throw Error('body');
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 62) { await reader.cancel().catch(() => {}); throw Error('size'); }
        chunks.push(Buffer.from(part.value));
      }
    } finally { reader.releaseLock(); }
    return { status: response.status, body: Buffer.concat(chunks).toString('base64') };
  };
  try {
    return await Promise.race([operation(), new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(Error('timeout')); }, timeoutMs);
    })]);
  } finally { clearTimeout(timer); controller.abort(); }
}

async function runContainerSyntheticRead(signedUrl, fetchImpl = globalThis.fetch) {
  let u;
  try {
    u = new URL(signedUrl);
    if (signedUrl.split('?')[0] !== ORIGIN + TARGET || u.origin !== ORIGIN || u.pathname !== TARGET ||
        u.username || u.password || u.hash || [...u.searchParams].length !== 1 || !u.searchParams.get('token') ||
        signedUrl.length > 8192 || /[\r\n]/.test(signedUrl)) throw Error();
  } catch { return { ok: false, reason: 'invalid_request' }; }
  if (typeof fetchImpl !== 'function') return { ok: false, reason: 'invalid_request' };
  const name = `bmre-reader-${randomBytes(12).toString('hex')}`;
  const args = ['run', '--rm', '-i', '--pull=never', '--name', name, `--label=bmre.synthetic-id=${name}`, '--network=none', '--read-only',
    '--user=65534:65534', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=32',
    '--memory=128m', '--entrypoint=node', IMAGE, '-e', program];
  return new Promise(resolve => {
    let child;
    try { child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
    catch { resolve({ ok: false, reason: 'container_failed' }); return; }
    let stage = 0;
    let success = false;
    let timedOut = false;
    let seenRunning = false;
    let settled = false;
    const reader = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    let timer;
    const finish = async result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const clean = await cleanupContainer(name).catch(() => false);
      resolve(clean ? result : { ok: false, reason: 'cleanup_unconfirmed' });
    };
    // Do not print Docker errors: stdin may have contained a bearer.
    child.stderr.resume();
    child.stdin.on('error', () => {});
    reader.on('line', async line => {
      seenRunning = true;
      if (line.length > 256) { child.kill(); return; }
      let msg;
      try { msg = JSON.parse(line); } catch { child.kill(); return; }
      const expected = ['signed', 'unsigned', 'other'][stage];
      if (stage < 3 && Object.keys(msg).length === 1 && msg.request === expected) {
        stage++;
        const urls = [signedUrl, ORIGIN + TARGET, ORIGIN + OTHER + u.search];
        try { child.stdin.write(`${JSON.stringify(await brokerGet(urls[stage - 1], stage === 1, fetchImpl))}\n`); }
        catch { child.kill(); }
      } else if (stage === 3 && Object.keys(msg).length === 1 && msg.result === 'pass') {
        success = true;
        child.stdin.end();
      } else child.kill();
    });
    child.on('error', () => finish({ ok: false, reason: 'container_failed' }));
    child.on('close', code => finish(code === 0 && success
      ? { ok: true, synthetic: true, missingTokenDenied: true, otherObjectDenied: true }
      : { ok: false, reason: timedOut ? (seenRunning ? 'container_timeout' : 'cleanup_unconfirmed') : 'container_failed' }));
    timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      // A CLI that cannot be stopped leaves an uncertain daemon-side outcome.
      setTimeout(() => finish({ ok: false, reason: 'cleanup_unconfirmed' }), 5000).unref();
    }, 30000);
    child.stdin.write(`${JSON.stringify({ url: signedUrl })}\n`);
  });
}

module.exports = { runContainerSyntheticRead, brokerGet };
