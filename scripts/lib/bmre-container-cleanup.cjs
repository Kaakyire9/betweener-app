'use strict';
const { spawn } = require('node:child_process');

function dockerCommand(args) {
  return new Promise(resolve => {
    let child;
    try { child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); }
    catch { resolve({ ok: false }); return; }
    let output = '';
    let done = false;
    let timer;
    const finish = result => { if (!done) { done = true; clearTimeout(timer); resolve(result); } };
    child.stdout.on('data', chunk => { output += chunk.toString(); if (output.length > 1024) child.kill(); });
    child.on('error', () => finish({ ok: false }));
    child.on('close', code => finish(code === 0 && output.length <= 1024 ? { ok: true, output: output.trim() } : { ok: false }));
    timer = setTimeout(() => { child.kill(); finish({ ok: false }); }, 10000);
  });
}

// Never remove an unlabelled or merely similarly named container.
async function cleanupContainer(name, command = dockerCommand) {
  if (!/^bmre-reader-[0-9a-f]{24}$/.test(name)) return false;
  const list = () => command(['ps', '-a', '--no-trunc', '--filter', `name=^/${name}$`, '--format', '{{.ID}}']);
  for (let attempt = 0; attempt < 4; attempt++) {
    const existing = await list();
    if (!existing.ok) return false;
    if (!existing.output) return true;
    if (!/^[a-f0-9]{64}$/.test(existing.output)) return false;
    const id = existing.output;
    const inspect = await command(['inspect', '--format', '{{ index .Config.Labels "bmre.synthetic-id" }}', id]);
    if (inspect.ok) {
      if (inspect.output !== name) return false;
      await command(['rm', '-f', id]);
    }
    // Docker may already be auto-removing the container when inspect or rm
    // runs; recheck the exact name instead of assuming either outcome.
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const final = await list();
  return final.ok && !final.output;
}

module.exports = { cleanupContainer };
