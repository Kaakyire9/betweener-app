const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makePlan, renderConfig, availablePorts } = require('../scripts/prepare-bmre-isolated-storage-stack.cjs');

test('isolated plan uses exact project and network boundaries', () => {
  const p = makePlan(path.resolve('synthetic'), '0123456789abcdef', [55001,55002,55003,55004,55005,55006,55007]);
  assert.equal(p.projectId, 'bmrestorage0123456789abcdef');
  assert.equal(path.basename(p.workdir), p.projectId);
  assert.deepEqual(p.commands.stop.slice(-3), ['--project-id', p.projectId, '--no-backup']);
  assert.deepEqual(p.commands.networkRemove, ['docker','network','rm',p.network]);
  assert.equal(Object.values(p.commands).flat().includes('--all'), false);
  assert.ok(p.commands.start.includes(p.workdir));
  assert.ok(p.commands.start.includes(p.network));
  assert.match(p.commands.networkCreate.join(' '), /host_binding_ipv4=127\.0\.0\.1/);
});

test('generated configuration uses only synthetic scope and disables seeds', () => {
  const p = makePlan(path.resolve('synthetic'), '0123456789abcdef', [55001,55002,55003,55004,55005,55006,55007]);
  const config = renderConfig(p);
  assert.match(config, /\[db\.seed\]\nenabled = false/);
  assert.match(config, /\[storage\]\nenabled = true/);
  assert.match(config, /\[storage\.vector\]\nenabled = false/);
  assert.doesNotMatch(config, /secret|service_role|xsgzxadwuxuziubglvps|jbyblhithbqwojhwlenv/);
  for (const port of Object.values(p.ports)) assert.ok(config.includes(String(port)));
});

test('rejects malformed IDs and repeated or unsafe ports', () => {
  assert.throws(() => makePlan('x', '../invalid', [1,2,3,4,5,6,7]));
  assert.throws(() => makePlan('x', '0123456789abcdef', [55001,55001,55003,55004,55005,55006,55007]));
  assert.throws(() => makePlan('x', '0123456789abcdef', [1,55002,55003,55004,55005,55006,55007]));
});

test('loopback preflight returns distinct currently available ports', async () => {
  const ports = await availablePorts();
  assert.equal(ports.length, 7);
  assert.equal(new Set(ports).size, 7);
  assert.ok(ports.every(p => p >= 1024 && p <= 65535));
});
