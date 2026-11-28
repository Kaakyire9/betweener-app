/* global Buffer */
'use strict';

// Runs only in a disposable Docker container with no network or host mounts.
// The host broker performs three fixed GETs; this worker cannot choose URLs.
const readline = require('node:readline');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const ORIGIN = 'https://xsgzxadwuxuziubglvps.supabase.co';
const PATH = '/storage/v1/object/sign/bmre-storage-drill-d0bc73f8/synthetic.txt';
const SHA = '65a54ea39d195a55c7521c7ab452b91747921307cb5383d4ae7db7c4d288d0e8';
const denied = new Set([400, 401, 403, 404]);
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let phase = 0;
function fail() { process.stdout.write('{"result":"failure"}\n'); process.exitCode = 1; lines.close(); }
lines.on('line', line => {
  let msg;
  try { msg = JSON.parse(line); } catch { fail(); return; }
  if (phase === 0) {
    try {
      const u = new URL(msg.url);
      const routes = fs.readFileSync('/proc/net/route', 'utf8').trim().split('\n').slice(1);
      if (u.origin !== ORIGIN || u.pathname !== PATH || u.username || u.password || u.hash ||
          [...u.searchParams].length !== 1 || !u.searchParams.get('token') ||
          process.env.BMRE_TEST_ISSUER_SECRET || process.getuid() !== 65534 ||
          routes.some(route => /^\S+\s+00000000\s/.test(route)) ||
          fs.existsSync('/var/run/docker.sock') || fs.existsSync('/workspace/.env.local')) throw Error();
    } catch { fail(); return; }
    phase = 1;
    process.stdout.write('{"request":"signed"}\n');
  } else if (phase === 1) {
    if (msg.status !== 200 || typeof msg.body !== 'string') { fail(); return; }
    const b = Buffer.from(msg.body, 'base64');
    if (b.length !== 62 || createHash('sha256').update(b).digest('hex') !== SHA) { fail(); return; }
    phase = 2;
    process.stdout.write('{"request":"unsigned"}\n');
  } else if (phase === 2) {
    if (!denied.has(msg.status)) { fail(); return; }
    phase = 3;
    process.stdout.write('{"request":"other"}\n');
  } else if (phase === 3) {
    if (!denied.has(msg.status)) { fail(); return; }
    phase = 4;
    process.stdout.write('{"result":"pass"}\n');
    lines.close();
  } else fail();
});
