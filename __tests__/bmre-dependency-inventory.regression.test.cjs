/* global __dirname */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { inventoryDependencies, inventoryDependenciesConcurrent } = require('../scripts/lib/bmre-dependency-inventory.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bmre-dependencies-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['node_modules/@betweener', 'packages/live-program-domain', 'apps/program-audio-worker', 'apps/program-compositor-worker', 'apps/studio/node_modules']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  for (const [name, target] of [
    ['live-program-domain', 'packages/live-program-domain'], ['program-audio-worker', 'apps/program-audio-worker'],
    ['program-compositor-worker', 'apps/program-compositor-worker'], ['studio', 'apps/studio'],
  ]) fs.symlinkSync(path.join(root, target), path.join(root, 'node_modules', '@betweener', name), process.platform === 'win32' ? 'junction' : 'dir');
  fs.writeFileSync(path.join(root, 'node_modules', 'dep.js'), 'one');
  fs.writeFileSync(path.join(root, 'apps', 'studio', 'node_modules', 'dep.js'), 'two');
  return root;
}

test('inventory detects same-size edits, additions and optional workspace dependencies', (t) => {
  const root = fixture(t);
  const first = inventoryDependencies(root);
  assert.equal(first.inventory.files.length, 2);
  assert.equal(first.inventory.links.length, 4);
  assert.equal(inventoryDependencies(root).digest, first.digest);
  const progress = [];
  inventoryDependencies(root, { reportEvery: 1, onProgress: (count) => progress.push(count) });
  assert.deepEqual(progress, [1, 2]);
  assert.throws(() => inventoryDependencies(root, { deadline: Date.now() - 1 }), /time limit/);
  fs.writeFileSync(path.join(root, 'node_modules', 'dep.js'), 'new');
  assert.notEqual(inventoryDependencies(root).digest, first.digest);
  fs.writeFileSync(path.join(root, 'node_modules', 'dep.js'), 'one');
  fs.writeFileSync(path.join(root, 'node_modules', 'extra.js'), 'new');
  assert.notEqual(inventoryDependencies(root).digest, first.digest);
  fs.unlinkSync(path.join(root, 'node_modules', 'extra.js'));
  fs.mkdirSync(path.join(root, 'apps', 'program-audio-worker', 'node_modules'));
  assert.notEqual(inventoryDependencies(root).digest, first.digest);
});

test('refuses missing, retargeted or unexpected links', (t) => {
  const root = fixture(t);
  const link = path.join(root, 'node_modules', '@betweener', 'studio');
  fs.unlinkSync(link);
  assert.throws(() => inventoryDependencies(root), /incomplete/);
  fs.symlinkSync(path.join(root, 'apps', 'program-audio-worker'), link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => inventoryDependencies(root), /targets another directory/);
  fs.unlinkSync(link);
  fs.symlinkSync(path.join(root, 'apps', 'studio'), link, process.platform === 'win32' ? 'junction' : 'dir');
  fs.symlinkSync(path.join(root, 'apps', 'studio'), path.join(root, 'node_modules', 'unexpected'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => inventoryDependencies(root), /Unexpected dependency link/);
});

test('refuses an empty dependency tree even when workspace links exist', (t) => {
  const root = fixture(t);
  fs.unlinkSync(path.join(root, 'node_modules', 'dep.js'));
  fs.unlinkSync(path.join(root, 'apps', 'studio', 'node_modules', 'dep.js'));
  assert.throws(() => inventoryDependencies(root), /no regular files/);
});

test('CLI verifies the independently retained inventory digest', (t) => {
  const root = fixture(t);
  const script = path.join(__dirname, '..', 'scripts', 'bmre-dependency-inventory.cjs');
  const run = (expected) => spawnSync(process.execPath, [script, root, ...(expected === undefined ? [] : [expected])], { encoding: 'utf8' });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const digest = JSON.parse(first.stdout).inventorySha256;
  assert.equal(run(digest).status, 0);
  fs.writeFileSync(path.join(root, 'node_modules', 'dep.js'), 'new');
  const changed = run(digest);
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /differs/);
  assert.equal(run('').status, 1);
});

test('bounded concurrent hashing reproduces the serial digest and rejects drift', async (t) => {
  const root = fixture(t);
  const serial = inventoryDependencies(root);
  const parallel = await inventoryDependenciesConcurrent(root, { concurrency: 2 });
  assert.deepEqual(parallel, serial);
  await assert.rejects(() => inventoryDependenciesConcurrent(root, { concurrency: 17 }), /concurrency/);
  await assert.rejects(() => inventoryDependenciesConcurrent(root, { deadline: Date.now() - 1 }), /time limit/);
  fs.writeFileSync(path.join(root, 'node_modules', 'dep.js'), 'new');
  assert.notEqual((await inventoryDependenciesConcurrent(root)).digest, serial.digest);
});

test('concurrent inventory refuses a dependency removed after enumeration', async (t) => {
  const root = fixture(t);
  await assert.rejects(() => inventoryDependenciesConcurrent(root, {
    concurrency: 1,
    reportEvery: 1,
    onProgress: (count) => { if (count === 1) fs.unlinkSync(path.join(root, 'node_modules', 'dep.js')); },
  }), /ENOENT/);
});
