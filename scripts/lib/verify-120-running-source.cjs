const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { assertLinkedPackage } = require('../start-staging-120-candidate.cjs');
const root = path.resolve(__dirname, '../..');
const original = path.join(root, '.tmp', 'release-120-isolated-2026-11-25T13-46-04-060Z-a706fc98');
const allowed = new Set(['.expo/dev/logs/start.log', '.expo/devices.json', '.expo/README.md']);
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

function verifyRunningOriginal() {
  const source = path.join(original, 'source');
  const raw = fs.readFileSync(path.join(original, 'candidate-manifest.json'));
  if (sha(raw) !== '0c56a929e5647af2cb10480970f21635a2f4b0d1347550bbd22be79abdfee628') throw Error('Original manifest mismatch');
  const manifest = JSON.parse(raw);
  const remaining = new Map(manifest.files.map((f) => [f.path, f]));
  function walk(dir, prefix = '') {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = path.join(dir, entry.name);
      if (name === 'node_modules') {
        if (!entry.isSymbolicLink() || fs.realpathSync(absolute).toLowerCase() !== fs.realpathSync(path.join(root, 'node_modules')).toLowerCase()) throw Error('Dependency link mismatch');
      } else if (entry.isDirectory()) walk(absolute, name);
      else if (entry.isFile()) {
        if (allowed.has(name)) continue;
        const expected = remaining.get(name);
        if (!expected) throw Error(`Unexpected file: ${name}`);
        const bytes = fs.readFileSync(absolute);
        if (sha(bytes) !== expected.sha256 || bytes.length !== expected.size) throw Error(`Original file mismatch: ${name}`);
        remaining.delete(name);
      } else throw Error(`Unexpected filesystem entry: ${name}`);
    }
  }
  walk(source);
  if (remaining.size) throw Error('Original candidate files missing');
  const linked = fs.realpathSync(path.join(source, 'node_modules', '@betweener', 'live-program-domain'));
  if (linked.toLowerCase() !== path.join(fs.realpathSync(root), 'packages/live-program-domain').toLowerCase()) throw Error('Linked package path mismatch');
  assertLinkedPackage(path.join(source, 'packages/live-program-domain'), linked);
  return { source, manifest };
}
module.exports = { verifyRunningOriginal };
