/* global __dirname */
const crypto = require('node:crypto');
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = path.resolve(process.argv[2] || '');
if (!output.startsWith(path.join(root, '.tmp') + path.sep)) throw Error('Candidate must be inside this workspace temporary directory');
const source = path.join(output, 'source');
const manifest = JSON.parse(fs.readFileSync(path.join(output, 'candidate-manifest.json'), 'utf8'));
const expected = new Map(manifest.files.map(file => [file.path, file]));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const supportPath = path.join(output, 'verification', 'test-support.json');
const support = fs.existsSync(supportPath) ? JSON.parse(fs.readFileSync(supportPath, 'utf8')) : { files: [] };
const supportFiles = new Map(support.files.map(file => [file.path, file.sha256]));
const allowExpoRuntimeFiles = process.argv.slice(3).includes('--allow-expo-runtime-files');
const expoRuntimeFiles = new Set(['.expo/dev/logs/start.log', '.expo/devices.json', '.expo/README.md']);
const actual = new Map();
const supportSeen = new Set();
function walk(directory, prefix = '') {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(directory, entry.name);
    if (name === 'node_modules') {
      if (!entry.isSymbolicLink() || fs.realpathSync(full).toLowerCase() !== fs.realpathSync(path.join(root, 'node_modules')).toLowerCase()) {
        throw Error('Unexpected candidate dependency link');
      }
      continue;
    }
    if (entry.isDirectory()) walk(full, name);
    else if (entry.isFile()) {
      if (allowExpoRuntimeFiles && !expected.has(name) && expoRuntimeFiles.has(name)) continue;
      const bytes = fs.readFileSync(full);
      if (supportFiles.has(name)) {
        if (hash(bytes) !== supportFiles.get(name)) throw Error(`Test-support hash mismatch: ${name}`);
        supportSeen.add(name);
        continue;
      }
      actual.set(name, { sha256: hash(bytes), size: bytes.length });
    } else throw Error(`Unexpected non-file in candidate: ${name}`);
  }
}
walk(source);
for (const name of supportFiles.keys()) if (!supportSeen.has(name)) throw Error(`Missing test support: ${name}`);
const missing = [], changed = [], additional = [];
for (const [name, file] of expected) {
  const now = actual.get(name);
  if (!now) missing.push(name);
  else if (now.sha256 !== file.sha256 || now.size !== file.size) changed.push(name);
}
for (const name of actual.keys()) if (!expected.has(name)) additional.push(name);
const treeSha256 = hash(Buffer.from([...actual].sort(([a], [b]) => a.localeCompare(b, 'en'))
  .map(([name, file]) => `${file.sha256}  ${name}\n`).join('')));
const passed = !missing.length && !changed.length && !additional.length && treeSha256 === manifest.treeSha256;
console.log(JSON.stringify({ passed, expectedTreeSha256: manifest.treeSha256, actualTreeSha256: treeSha256,
  expectedFiles: expected.size, actualFiles: actual.size, testSupportFiles: supportSeen.size,
  dependencies: fs.existsSync(path.join(source, 'node_modules')) ? 'shared local installation, not part of source hash' : 'not linked',
  missing, changed, additional }, null, 2));
if (!passed) process.exitCode = 1;
