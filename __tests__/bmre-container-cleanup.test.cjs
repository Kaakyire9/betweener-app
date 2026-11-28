'use strict';
require('../test/offline-network-guard.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { cleanupContainer } = require('../scripts/lib/bmre-container-cleanup.cjs');
const { brokerGet } = require('../scripts/lib/bmre-container-synthetic-read.cjs');
const IMAGE = 'sha256:43b9ba1142b8dcf33fa8f922ca1be85714adc444e0586c7cf7726daaeabc1bea';

test('network broker deadline returns even if fetch ignores abort', async () => {
  let signal;
  await assert.rejects(brokerGet('https://invalid.test', true, (_url, options) => {
    signal = options.signal;
    return new Promise(() => {});
  }, 20), /timeout/);
  assert.equal(signal.aborted, true);
});

test('cleanup never removes an unlabelled container and reports uncertain state', async () => {
  const name = `bmre-reader-${'a'.repeat(24)}`;
  const calls = [];
  const result = await cleanupContainer(name, async args => {
    calls.push(args);
    return { ok: true, output: args[0] === 'ps' ? 'a'.repeat(64) : 'wrong-label' };
  });
  assert.equal(result, false);
  assert.equal(calls.some(args => args[0] === 'rm'), false);
  assert.equal(await cleanupContainer(name, async () => ({ ok: false })), false);
});

test('removes one known-labelled hung network-disabled container and confirms absence', async () => {
  const name = `bmre-reader-${randomBytes(12).toString('hex')}`;
  try {
    execFileSync('docker', ['run', '-d', '--rm', '--pull=never', '--name', name,
      `--label=bmre.synthetic-id=${name}`, '--network=none', '--read-only', '--user=65534:65534',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=32', '--memory=128m',
      '--entrypoint=node', IMAGE, '-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', timeout: 30000 });
    assert.equal(await cleanupContainer(name), true);
    const remaining = execFileSync('docker', ['ps', '-a', '--filter', `name=^/${name}$`, '--format', '{{.ID}}'], { encoding: 'utf8', timeout: 10000 });
    assert.equal(remaining.trim(), '');
  } finally {
    assert.equal(await cleanupContainer(name), true);
  }
});
