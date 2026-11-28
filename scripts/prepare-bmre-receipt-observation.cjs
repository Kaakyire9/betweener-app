/* global __dirname */
// Builds a new diagnostic-only source tree; never modifies or starts the base.
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { FILES, hash, makeObservationOverlay } = require('./lib/bmre-receipt-observation-overlay.cjs');

const root = path.resolve(__dirname, '..');
const base = path.join(root, '.tmp/release-120-staging-receipt-diagnostic-20261125');
const baseManifestHash = 'd3d526e1e1d432ab4dda0538e0ddecfdf535ced8526de3d61fc86aaa1845f7cb';
const baseTree = '3b096dabf011e904d2f0209fe1c0bc1247fcc445b774a122630c8ba01680fc16';
const status = 'STAGING_RECEIPT_OBSERVATION_DERIVATIVE_NOT_A_RELEASE';
const names = Object.values(FILES);

function verifyTree(candidate, allowExpoRuntimeFiles = false) {
  const args = [path.join(root, 'scripts/verify-120-isolated-candidate.cjs'), candidate];
  if (allowExpoRuntimeFiles) args.push('--allow-expo-runtime-files');
  const result = spawnSync(process.execPath, args,
    { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error('Source tree verification failed');
  return JSON.parse(result.stdout);
}
function getBase() {
  const raw = fs.readFileSync(path.join(base, 'candidate-manifest.json'));
  if (hash(raw) !== baseManifestHash) throw new Error('Base manifest identity changed');
  const manifest = JSON.parse(raw);
  if (manifest.treeSha256 !== baseTree || verifyTree(base, true).actualTreeSha256 !== baseTree) {
    throw new Error('Base source identity changed');
  }
  const entries = new Map();
  for (const entry of manifest.files) {
    if (typeof entry.path !== 'string' || path.isAbsolute(entry.path) ||
        entry.path.split('/').some((part) => !part || part === '.' || part === '..') ||
        entry.path.includes('\\') || entries.has(entry.path)) throw new Error('Unsafe base manifest');
    entries.set(entry.path, entry);
  }
  if (names.some((name) => !entries.has(name))) throw new Error('Missing diagnostic source');
  const originals = Object.fromEntries(names.map((name) => [name, fs.readFileSync(path.join(base, 'source', name), 'utf8')]));
  return { manifest, overlay: makeObservationOverlay(originals) };
}
function prepare() {
  const { manifest, overlay } = getBase();
  const target = path.join(root, '.tmp', `bmre-receipt-observation-${Date.now()}`);
  fs.mkdirSync(target); // Refuse an existing path.
  const source = path.join(target, 'source');
  fs.mkdirSync(source);
  for (const entry of manifest.files) {
    const original = fs.readFileSync(path.join(base, 'source', entry.path));
    if (hash(original) !== entry.sha256 || original.length !== entry.size) throw new Error('Base changed during copy');
    const bytes = Object.hasOwn(overlay, entry.path) ? Buffer.from(overlay[entry.path]) : original;
    const dest = path.join(source, entry.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes, { flag: 'wx' });
    entry.sha256 = hash(bytes);
    entry.size = bytes.length;
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(source, 'node_modules'), 'junction');
  manifest.derivedFromTreeSha256 = baseTree;
  manifest.derivedChanges = names;
  manifest.status = status;
  manifest.treeSha256 = hash(Buffer.from([...manifest.files].sort((a, b) => a.path.localeCompare(b.path, 'en'))
    .map((file) => `${file.sha256}  ${file.path}\n`).join('')));
  fs.writeFileSync(path.join(target, 'candidate-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  verify(target);
  console.log(JSON.stringify({ target, treeSha256: manifest.treeSha256, files: manifest.files.length,
    status, startOrDeployPerformed: false }, null, 2));
}
function verify(target) {
  const resolved = path.resolve(target);
  const prefix = path.join(root, '.tmp') + path.sep;
  if (!resolved.startsWith(prefix) || !path.basename(resolved).startsWith('bmre-receipt-observation-') ||
      fs.lstatSync(resolved).isSymbolicLink() || fs.realpathSync(resolved).toLowerCase() !== resolved.toLowerCase()) {
    throw new Error('Unexpected candidate path');
  }
  const { manifest: baseManifest, overlay } = getBase();
  const candidate = JSON.parse(fs.readFileSync(path.join(resolved, 'candidate-manifest.json'), 'utf8'));
  if (candidate.status !== status || candidate.derivedFromTreeSha256 !== baseTree ||
      JSON.stringify(candidate.derivedChanges) !== JSON.stringify(names) ||
      candidate.files.length !== baseManifest.files.length) throw new Error('Unexpected candidate manifest');
  const expected = new Map(baseManifest.files.map((entry) => [entry.path, entry]));
  const seen = new Set();
  for (const entry of candidate.files) {
    const original = expected.get(entry.path);
    if (!original || seen.has(entry.path)) throw new Error('Unexpected candidate file');
    seen.add(entry.path);
    const bytes = Object.hasOwn(overlay, entry.path) ? Buffer.from(overlay[entry.path]) : null;
    if (entry.sha256 !== (bytes ? hash(bytes) : original.sha256) ||
        entry.size !== (bytes ? bytes.length : original.size)) throw new Error('Unexpected candidate overlay');
  }
  // Expo may create its narrowly enumerated runtime files after the tree is built.
  return verifyTree(resolved, true);
}
if (require.main === module) {
  try {
    if (process.argv.length === 3 && process.argv[2] === '--prepare') prepare();
    else if (process.argv.length === 4 && process.argv[2] === '--check') console.log(JSON.stringify(verify(process.argv[3])));
    else throw new Error('Usage: node scripts/prepare-bmre-receipt-observation.cjs --prepare | --check <candidate>');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { getBase, verify };
