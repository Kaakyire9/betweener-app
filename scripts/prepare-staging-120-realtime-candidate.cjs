const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { verify } = require('./start-staging-120-text-candidate.cjs');

const root = path.resolve(__dirname, '..');
const base = path.join(root, '.tmp', 'release-120-staging-text-20261125');
const target = path.join(root, '.tmp', 'release-120-staging-realtime-20261125');
const baseManifestHash = 'd1b0f8335d75544206304f152c8b775422ce3224e2076304e1f8390d0f03e6fc';
const changed = 'lib/realtime/user-chat-broadcast.ts';
const approvedHash = (process.argv[2] || '').toLowerCase();
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
if (!/^[a-f0-9]{64}$/.test(approvedHash) || process.argv.length !== 3) throw Error('Provide the reviewed Realtime file SHA-256.');
if (fs.existsSync(target)) throw Error('Target exists; refusing to overwrite it.');
verify();
const rawManifest = fs.readFileSync(path.join(base, 'candidate-manifest.json'));
if (hash(rawManifest) !== baseManifestHash) throw Error('Baseline manifest changed.');
const manifest = JSON.parse(rawManifest);
const reviewed = fs.readFileSync(path.join(root, changed));
if (hash(reviewed) !== approvedHash) throw Error('Workspace Realtime file does not match the reviewed hash.');
if (manifest.files.filter((file) => file.path === changed).length !== 1) throw Error('Realtime file missing from baseline.');

const source = path.join(target, 'source');
fs.mkdirSync(source, { recursive: true });
for (const entry of manifest.files) {
  if (path.isAbsolute(entry.path) || entry.path.split('/').includes('..')) throw Error('Invalid manifest path.');
  const bytes = fs.readFileSync(path.join(base, 'source', entry.path));
  if (hash(bytes) !== entry.sha256 || bytes.length !== entry.size) throw Error(`Baseline changed: ${entry.path}`);
  const destination = path.join(source, entry.path);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, entry.path === changed ? reviewed : bytes, { flag: 'wx' });
}
fs.symlinkSync(path.join(root, 'node_modules'), path.join(source, 'node_modules'), 'junction');
const entry = manifest.files.find((file) => file.path === changed);
entry.sha256 = approvedHash;
entry.size = reviewed.length;
manifest.derivedFromTreeSha256 = manifest.treeSha256;
manifest.derivedChanges = [changed];
manifest.treeSha256 = hash(Buffer.from([...manifest.files].sort((a, b) => a.path.localeCompare(b.path, 'en'))
  .map((file) => `${file.sha256}  ${file.path}\n`).join('')));
manifest.status = 'STAGING_DEVELOPMENT_REALTIME_TEST_NOT_A_RELEASE';
fs.writeFileSync(path.join(target, 'candidate-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ target, approvedHash, treeSha256: manifest.treeSha256, changed: [changed] }, null, 2));
