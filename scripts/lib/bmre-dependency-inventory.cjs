// Local byte inventory only. This does not establish package provenance,
// lifecycle execution, native compatibility or isolation from native processes.
const crypto = require('node:crypto');
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');

const roots = [
  'node_modules',
  'apps/studio/node_modules',
  'apps/program-audio-worker/node_modules',
  'apps/program-compositor-worker/node_modules',
  'packages/live-program-domain/node_modules',
];
const workspaceLinks = new Map([
  ['node_modules/@betweener/live-program-domain', 'packages/live-program-domain'],
  ['node_modules/@betweener/program-audio-worker', 'apps/program-audio-worker'],
  ['node_modules/@betweener/program-compositor-worker', 'apps/program-compositor-worker'],
  ['node_modules/@betweener/studio', 'apps/studio'],
]);
const slash = (value) => value.split(path.sep).join('/');
const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
// Inventory is synchronous; reuse one buffer across the installed tree.
const buffer = Buffer.allocUnsafe(1024 * 1024);

function digestFile(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile()) throw new Error('Dependency is not a regular file');
    const digest = crypto.createHash('sha256');
    let count = 0;
    for (;;) {
      const n = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      count += n;
      digest.update(buffer.subarray(0, n));
    }
    const after = fs.fstatSync(fd);
    if (count !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino || before.mode !== after.mode) {
      throw new Error('Dependency changed while being read');
    }
    return { size: count, mode: before.mode & 0o777, sha256: digest.digest('hex') };
  } finally { fs.closeSync(fd); }
}

function enumerateDependencies(input, deadline) {
  const source = path.resolve(input);
  if (!fs.lstatSync(source).isDirectory() || !same(source, fs.realpathSync(source))) throw new Error('Execution source must be a real directory');
  const files = [], links = [], rootState = [];
  for (const root of roots) {
    // Do not traverse a substituted workspace directory or dependency root.
    let current = source, present = true;
    for (const part of root.split('/')) {
      current = path.join(current, part);
      let stat;
      try { stat = fs.lstatSync(current); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        present = false;
        break;
      }
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Unsafe dependency root: ${root}`);
    }
    rootState.push({ path: root, present });
    if (!present) {
      if (root === 'node_modules') throw new Error('Root dependencies are missing');
      continue;
    }
    const pending = [current];
    while (pending.length) {
      if (Date.now() > deadline) throw new Error('Dependency inventory exceeded its time limit');
      const directory = pending.pop();
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (Date.now() > deadline) throw new Error('Dependency inventory exceeded its time limit');
        const full = path.join(directory, entry.name);
        const relative = slash(path.relative(source, full));
        if (entry.isSymbolicLink()) {
          const expected = workspaceLinks.get(relative);
          if (!expected) throw new Error(`Unexpected dependency link: ${relative}`);
          const target = fs.realpathSync(full);
          const expectedPath = path.join(source, ...expected.split('/'));
          if (!same(target, expectedPath) || !fs.statSync(full).isDirectory()) throw new Error(`Workspace link escapes or targets another directory: ${relative}`);
          links.push({ path: relative, target: expected });
        } else if (entry.isDirectory()) pending.push(full);
        else if (entry.isFile()) files.push({ path: relative, full });
        else throw new Error(`Unexpected dependency entry: ${relative}`);
      }
    }
  }
  files.sort((a, b) => compare(a.path, b.path));
  links.sort((a, b) => compare(a.path, b.path));
  if (links.length !== workspaceLinks.size) throw new Error('Expected workspace links are incomplete');
  if (!files.length) throw new Error('Dependency trees contain no regular files');
  return { files, rootState, links };
}

function resultOf(files, rootState, links) {
  const inventory = { schema: 'bmre-dependency-inventory-v1', roots: rootState, links, files };
  const digest = crypto.createHash('sha256').update(JSON.stringify(inventory)).digest('hex');
  return { inventory, digest };
}

function inventoryDependencies(input, { deadline = Infinity, onProgress = () => {}, reportEvery = 5000 } = {}) {
  const { files, rootState, links } = enumerateDependencies(input, deadline);
  const entries = files.map((file, index) => {
    if (Date.now() > deadline) throw new Error('Dependency inventory exceeded its time limit');
    const entry = { path: file.path, ...digestFile(file.full) };
    if ((index + 1) % reportEvery === 0) onProgress(index + 1);
    return entry;
  });
  return resultOf(entries, rootState, links);
}

async function digestFileAsync(file, buffer) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw new Error('Dependency is not a regular file');
    const digest = crypto.createHash('sha256');
    let count = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      count += bytesRead;
      digest.update(buffer.subarray(0, bytesRead));
    }
    const after = await handle.stat();
    if (count !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino || before.mode !== after.mode) {
      throw new Error('Dependency changed while being read');
    }
    return { size: count, mode: before.mode & 0o777, sha256: digest.digest('hex') };
  } finally { await handle.close(); }
}

async function inventoryDependenciesConcurrent(input, { deadline = Infinity, onProgress = () => {}, reportEvery = 5000, concurrency = 8 } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('Invalid dependency inventory concurrency');
  const { files, rootState, links } = enumerateDependencies(input, deadline);
  const entries = new Array(files.length);
  let index = 0, complete = 0, failure = null;
  const workers = Array.from({ length: Math.min(concurrency, files.length) }, async () => {
    const readBuffer = Buffer.allocUnsafe(256 * 1024);
    while (!failure && index < files.length) {
      if (Date.now() > deadline) { failure = new Error('Dependency inventory exceeded its time limit'); return; }
      const current = index++;
      try {
        const file = files[current];
        entries[current] = { path: file.path, ...await digestFileAsync(file.full, readBuffer) };
        complete++;
        if (complete % reportEvery === 0) onProgress(complete);
      } catch (error) { failure = failure || error; }
    }
  });
  await Promise.all(workers);
  if (failure) throw failure;
  return resultOf(entries, rootState, links);
}

module.exports = { inventoryDependencies, inventoryDependenciesConcurrent };
