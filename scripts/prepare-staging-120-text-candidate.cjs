const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { verifyRunningOriginal } = require('./lib/verify-120-running-source.cjs');

const root = path.resolve(__dirname, '..');
const original = path.join(root, '.tmp', 'release-120-isolated-2026-11-25T13-46-04-060Z-a706fc98');
const target = path.join(root, '.tmp', 'release-120-staging-text-20261125');
const changed = ['lib/chat/chat-maintenance.ts', 'lib/chat/outbox/chat-outbox-service.ts'];
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

const { manifest } = verifyRunningOriginal();
const finish = process.argv[2] === '--finish-existing';
if (fs.existsSync(target) && !finish) throw Error('Text candidate already exists; refusing to overwrite it.');
if (finish && (!fs.existsSync(path.join(target, 'source')) || fs.existsSync(path.join(target, 'candidate-manifest.json')))) {
  throw Error('No incomplete candidate to finish.');
}
if (!finish) {
  fs.mkdirSync(path.join(target, 'source'), { recursive: true });
  for (const entry of manifest.files) {
    const dest = path.join(target, 'source', entry.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(original, 'source', entry.path), dest);
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(target, 'source', 'node_modules'), 'junction');
  for (const name of changed) fs.copyFileSync(path.join(root, name), path.join(target, 'source', name));
}
if (fs.existsSync(path.join(original, 'verification'))) {
  fs.cpSync(path.join(original, 'verification'), path.join(target, 'verification'), { recursive: true });
}
for (const name of changed) {
  const file = manifest.files.find((entry) => entry.path === name);
  if (!file) throw Error(`Missing original file ${name}`);
  const bytes = fs.readFileSync(path.join(target, 'source', name));
  file.sha256 = sha(bytes);
  file.size = bytes.length;
}
manifest.treeSha256 = sha(Buffer.from([...manifest.files].sort((a, b) => a.path.localeCompare(b.path, 'en'))
  .map((entry) => `${entry.sha256}  ${entry.path}\n`).join('')));
manifest.status = 'STAGING_DEVELOPMENT_TEXT_ONLY_NOT_A_RELEASE';
manifest.derivedFromTreeSha256 = '243abe5bba6c18928bf47847f3bb60b4ab9d4df38bb0f3de1b823ea532df1358';
manifest.derivedChanges = changed;
const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
fs.writeFileSync(path.join(target, 'candidate-manifest.json'), manifestBytes);
console.log(JSON.stringify({ target, tree: manifest.treeSha256, manifest: sha(manifestBytes),
  changes: changed.map((name) => ({ name, sha256: sha(fs.readFileSync(path.join(target, 'source', name))) })) }, null, 2));
