/* global __dirname */
// Materialize a provisional local source tree without changing Git or the worktree.
const crypto = require('node:crypto');
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const expectedHead = 'efc49b4d058de10e49955975fb8dfa9b871858a3';
const excluded = new Map([
  ['.github/workflows/quality.yml', 'Unrelated pre-existing workflow change'],
  ['features/connect/components/VideoCallScreen.tsx', 'Pre-existing Connect work'],
  ['features/connect/components/VoiceCallScreen.tsx', 'Pre-existing Connect work'],
  ['features/connect/voice/call-presentation.ts', 'Pre-existing Connect work'],
  ['features/connect/voice/voice-controller.ts', 'Pre-existing Connect work'],
  ['features/connect/components/CallInterruptionNotice.tsx', 'Pre-existing Connect work'],
  ['__tests__/connect-call-interruption.interaction.test.tsx', 'Pre-existing Connect work'],
  ['__tests__/connect-remote-end-order.regression.test.cjs', 'Pre-existing Connect work'],
  ['__tests__/connect-remote-end-receiver.regression.test.cjs', 'Pre-existing Connect work'],
  ['docs/betweener-connect/connect-e2ee-terminal-packet-origin-audit-20261120.md', 'Pre-existing Connect evidence'],
  ['scripts/prepare-120-isolated-candidate.cjs', 'Candidate materializer, retained outside candidate'],
  ['scripts/verify-120-isolated-candidate.cjs', 'Candidate verifier, retained outside candidate'],
]);

const run = (program, args) => execFileSync(program, args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const head = run('git', ['rev-parse', 'HEAD']).trim();
if (head !== expectedHead) throw Error(`Unexpected HEAD: ${head}`);
const rawStatus = run('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
const entries = rawStatus.split('\0').filter(Boolean).map(line => {
  const status = line.slice(0, 2), file = line.slice(3).replaceAll('\\', '/');
  if (![' M', ' D', '??'].includes(status)) throw Error(`Unsupported status ${status}: ${file}`);
  return { path: file, status };
});
const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
const output = path.join(root, '.tmp', `release-120-isolated-${stamp}-${crypto.randomBytes(4).toString('hex')}`);
const source = path.join(output, 'source');
fs.mkdirSync(source, { recursive: true });
const archive = path.join(output, 'base.tar');
run('git', ['archive', '--format=tar', `--output=${archive}`, head]);
execFileSync('tar', ['-xf', archive, '-C', source], { cwd: root, stdio: 'pipe' });

const sha = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const overlay = [];
for (const entry of entries) {
  const reason = excluded.get(entry.path);
  if (reason) { overlay.push({ ...entry, disposition: 'excluded', reason }); continue; }
  const from = path.resolve(root, entry.path), to = path.resolve(source, entry.path);
  if (!from.startsWith(root + path.sep) || !to.startsWith(source + path.sep)) throw Error(`Path escapes candidate: ${entry.path}`);
  if (entry.status === ' D') {
    if (!fs.existsSync(to) || !fs.statSync(to).isFile()) throw Error(`Expected tracked file missing: ${entry.path}`);
    fs.unlinkSync(to);
    overlay.push({ ...entry, disposition: 'included-deletion' });
    continue;
  }
  const stat = fs.lstatSync(from);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error(`Not a regular source file: ${entry.path}`);
  const bytes = fs.readFileSync(from);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, bytes, { flag: 'w' });
  overlay.push({ ...entry, disposition: 'included', sha256: sha(bytes) });
}

function inventory(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(item => {
    const relative = prefix ? `${prefix}/${item.name}` : item.name;
    const full = path.join(directory, item.name);
    if (item.isDirectory()) return inventory(full, relative);
    if (!item.isFile()) throw Error(`Unexpected non-file in candidate: ${relative}`);
    return [{ path: relative, size: fs.statSync(full).size, sha256: sha(fs.readFileSync(full)) }];
  });
}
const files = inventory(source).sort((a, b) => a.path.localeCompare(b.path, 'en'));
const treeSha256 = sha(Buffer.from(files.map(file => `${file.sha256}  ${file.path}\n`).join('')));
const manifest = {
  status: 'PROVISIONAL_NOT_A_RELEASE', capturedUtc: new Date().toISOString(),
  baseline: head, reference111: 'ac672bd796c5e42f174e5be5a736af5eee85c66f',
  reportedStoreBuilds: { ios: '1.1.1 (46)', android: '1.1.1 (12)' },
  productionOtaAndStoreSource: 'UNVERIFIED',
  connectAndLive: 'Source and SDK remain; production access and provider use must be disabled and device-qualified',
  dependencies: 'Source tree excludes node_modules, secrets and generated native builds; local checks may use shared installed dependencies and require separate integrity qualification',
  overlay, fileCount: files.length, treeSha256, files,
};
const manifestPath = path.join(output, 'candidate-manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
const after = run('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
if (after !== rawStatus) throw Error('Workspace status changed during materialization; investigate before using this candidate');
console.log(JSON.stringify({ output, source, manifestPath, treeSha256, fileCount: files.length,
  included: overlay.filter(x => x.disposition !== 'excluded').length,
  excluded: overlay.filter(x => x.disposition === 'excluded').length }, null, 2));
