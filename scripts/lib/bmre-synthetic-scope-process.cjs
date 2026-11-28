/* global __dirname */
'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');

const DEFAULT_WORKER = path.join(__dirname, '..', 'bmre-synthetic-scope-worker.cjs');

// Empty child environment and stdin transport prevent accidental credential
// inheritance and process-argument disclosure. This is not an OS sandbox: the
// child has the current user's filesystem privileges.
function runReadWorker(signedUrl, options = {}) {
  const workerPath = options.workerPath || DEFAULT_WORKER;
  if (typeof signedUrl !== 'string' || signedUrl.length > 8192 || /[\r\n]/.test(signedUrl)) {
    return Promise.resolve({ ok: false, reason: 'invalid_request' });
  }
  return new Promise(resolve => {
    let child;
    try {
      child = spawn(process.execPath, [workerPath], {
        env: {}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      });
    } catch { resolve({ ok: false, reason: 'worker_failed' }); return; }
    let output = '';
    let settled = false;
    let timer;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    child.stdout.on('data', chunk => {
      output += chunk.toString('utf8');
      if (output.length > 1024) { child.kill(); finish({ ok: false, reason: 'worker_failed' }); }
    });
    // Never forward child error text: it could contain the bearer.
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.on('error', () => finish({ ok: false, reason: 'worker_failed' }));
    child.on('close', code => {
      try {
        const result = JSON.parse(output);
        if (code === 0 && result.ok === true && result.synthetic === true &&
            result.missingTokenDenied === true && result.otherObjectDenied === true &&
            Object.keys(result).length === 4) {
          finish({ ok: true, synthetic: true, missingTokenDenied: true, otherObjectDenied: true });
          return;
        }
      } catch { /* malformed or non-success output */ }
      finish({ ok: false, reason: 'worker_failed' });
    });
    timer = setTimeout(() => { child.kill(); finish({ ok: false, reason: 'worker_timeout' }); }, 30000);
    child.stdin.end(signedUrl);
  });
}

module.exports = { runReadWorker };
