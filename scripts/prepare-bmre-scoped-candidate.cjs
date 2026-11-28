/* global __dirname */
// Local source snapshot only. This script never builds, starts Metro or deploys.
const { execFileSync, spawnSync } = require('node:child_process');
const { Buffer } = require('node:buffer');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
function rejectKnownCredentialContent(bytes) {
  const text = bytes.toString('latin1');
  if (/-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/.test(text)
    || /["']type["']\s*:\s*["']service_account["']/.test(text)) {
    throw new Error('Candidate contains a known credential-content signature');
  }
}
const normalize = (name) => {
  if (typeof name !== 'string' || !name || name.includes('\\') || name.includes('\0') || name.startsWith('/')
    || /[<>:"|?*]/.test(name) || name.split('/').some((part) => !part || part === '.' || part === '..'
      || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error('Candidate paths must be relative, normalized forward-slash paths');
  }
  return name;
};
function restricted(name) {
  const parts = normalize(name).toLowerCase().split('/');
  const leaf = parts[parts.length - 1];
  return parts.some((part) => ['.git', '.expo', '.codex', '.agents', 'node_modules', '.tmp'].includes(part))
    || /^\.env(?:\.|$)/.test(leaf) || /\.(?:jks|keystore|p8|p12|key|pem|mobileprovision)$/.test(leaf)
    || leaf === 'credentials.json' || /^google-services.*\.json$/.test(leaf)
    || /^googleservice-info.*\.plist$/.test(leaf) || /service-account.*\.json$/.test(leaf);
}
function git(root, args, encoding = 'utf8') {
  return execFileSync('git', args, { cwd: root, encoding, maxBuffer: 256 * 1024 * 1024 });
}
function listTree(root, head) {
  return git(root, ['ls-tree', '-rz', '--full-tree', head]).split('\0').filter(Boolean).map((entry) => {
    const match = /^(\d+) (blob|commit) ([a-f0-9]+)\t([\s\S]+)$/.exec(entry);
    if (!match || !['100644', '100755'].includes(match[1]) || match[2] !== 'blob') {
      throw new Error('Candidate baseline must contain only regular files');
    }
    return normalize(match[4]);
  });
}
function currentStatus(root) {
  return git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).split('\0').filter(Boolean).map((entry) => {
    const status = entry.slice(0, 2);
    if (![' M', ' D', '??'].includes(status)) throw new Error('Resolve staged, renamed or conflicted entries before snapshotting');
    return { status, path: normalize(entry.slice(3)) };
  });
}
function resolveFile(root, name) {
  let current = root;
  const parts = normalize(name).split('/');
  for (const part of parts) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`Symlink in selected path: ${name}`);
  }
  if (!fs.lstatSync(current).isFile()) throw new Error(`Selected path is not a regular file: ${name}`);
  return current;
}
function inventory(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return inventory(full, name);
    if (!entry.isFile()) throw new Error(`Unexpected candidate file type: ${name}`);
    const bytes = fs.readFileSync(full);
    return [{ path: name, size: bytes.length, sha256: hash(bytes) }];
  });
}
function prepare(root, planBytes, { exploratory = false } = {}) {
  root = fs.realpathSync(root);
  const plan = JSON.parse(planBytes.toString('utf8'));
  const permittedReview = exploratory ? plan.reviewStatus === 'draft-unreviewed' : plan.reviewStatus === 'reviewed-for-local-rehearsal';
  if (plan.schema !== 'bmre-scoped-overlay-v1' || !permittedReview
    || !/^[a-f0-9]{40}$/.test(plan.baseHead || '')
    || !Array.isArray(plan.overlay) || !plan.overlay.length) throw new Error('Invalid or empty candidate plan');
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  if (head !== plan.baseHead) throw new Error('Candidate plan does not match the current Git HEAD');
  const status = currentStatus(root);
  const changes = new Map(status.map((entry) => [entry.path, entry.status]));
  const selected = new Map();
  for (const item of plan.overlay) {
    const name = normalize(item.path);
    if (restricted(name)) throw new Error(`Restricted candidate path: ${name}`);
    if (selected.has(name.toLowerCase())) throw new Error(`Duplicate selected path: ${name}`);
    if (![' M', ' D', '??'].includes(item.status) || changes.get(name) !== item.status) throw new Error(`Working-tree status changed: ${name}`);
    if (item.status === ' D') {
      if (item.sha256 !== null) throw new Error(`Deletion must have null hash: ${name}`);
      selected.set(name.toLowerCase(), { path: name, status: item.status, sha256: null });
    } else {
      if (!/^[a-f0-9]{64}$/.test(item.sha256 || '')) throw new Error(`Missing content hash: ${name}`);
      const bytes = fs.readFileSync(resolveFile(root, name));
      if (hash(bytes) !== item.sha256) throw new Error(`Working-tree content changed: ${name}`);
      rejectKnownCredentialContent(bytes);
      selected.set(name.toLowerCase(), { path: name, status: item.status, sha256: item.sha256, bytes });
    }
  }
  const tracked = listTree(root, head);
  const omitted = tracked.filter(restricted);
  const temporary = path.join(root, '.tmp');
  fs.mkdirSync(temporary, { recursive: true });
  if (fs.lstatSync(temporary).isSymbolicLink() || !samePath(fs.realpathSync(temporary), temporary)) {
    throw new Error('Workspace temporary directory must be a real directory');
  }
  const output = fs.mkdtempSync(path.join(temporary, 'bmre-scoped-'));
  const source = path.join(output, 'source');
  fs.mkdirSync(source);
  // Keep the archive in memory; forbidden tracked names are never extracted.
  const archive = git(root, ['archive', '--format=tar', head], null);
  rejectKnownCredentialContent(archive);
  const tar = spawnSync('tar', [...omitted.map((name) => `--exclude=${name}`), '-xf', '-', '-C', source], { input: archive, maxBuffer: 1024 * 1024 });
  if (tar.error || tar.status !== 0) throw new Error('Could not extract the clean baseline');
  const expected = new Set(tracked.filter((name) => !restricted(name)));
  for (const item of selected.values()) {
    const destination = path.join(source, ...item.path.split('/'));
    if (item.status === ' D') {
      if (!expected.has(item.path)) throw new Error(`Deleted file absent from baseline: ${item.path}`);
      fs.unlinkSync(destination);
      expected.delete(item.path);
    } else {
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, item.bytes);
      expected.add(item.path);
    }
  }
  const files = inventory(source).sort((a, b) => a.path.localeCompare(b.path, 'en'));
  if (files.length !== expected.size || files.some((file) => !expected.has(file.path) || restricted(file.path))) {
    throw new Error('Candidate inventory differs from the allowed baseline and explicit overlay');
  }
  // Recheck exact source bytes and statuses after copying; a same-status edit is significant.
  if (JSON.stringify(status) !== JSON.stringify(currentStatus(root))) throw new Error('Working-tree status changed during snapshot');
  for (const item of selected.values()) {
    if (item.status !== ' D' && hash(fs.readFileSync(resolveFile(root, item.path))) !== item.sha256) {
      throw new Error(`Working-tree content changed during snapshot: ${item.path}`);
    }
  }
  const treeSha256 = hash(Buffer.from(files.map((file) => `${file.sha256}  ${file.path}\n`).join('')));
  const manifest = {
    status: exploratory ? 'EXPLORATORY_UNREVIEWED_NOT_FOR_RELEASE' : 'LOCAL_ONLY_NOT_RELEASE_QUALIFIED', capturedUtc: new Date().toISOString(), baseHead: head,
    planSha256: hash(planBytes), treeSha256, fileCount: files.length, files,
    selectedOverlay: [...selected.values()].map(({ bytes, ...entry }) => entry),
    unselectedChanges: status.filter((entry) => !selected.has(entry.path.toLowerCase())),
    omittedTrackedPaths: omitted,
    qualification: exploratory ? 'UNREVIEWED EXPLORATION ONLY; not permitted for staging or release.' : 'Source only; dependencies, environment, native binary, provider gates, backend and devices are not attested.',
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(output, 'candidate-manifest.json'), manifestBytes, { flag: 'wx' });
  return { output, source, status: manifest.status, treeSha256, manifestSha256: hash(manifestBytes), fileCount: files.length,
    selectedCount: selected.size, unselectedCount: manifest.unselectedChanges.length };
}
module.exports = { prepare, restricted, inventory, rejectKnownCredentialContent };
if (require.main === module) {
  if (process.argv.length !== 3 && !(process.argv.length === 4 && process.argv[3] === '--exploratory')) {
    console.error('Usage: node scripts/prepare-bmre-scoped-candidate.cjs <overlay-plan.json> [--exploratory]');
    process.exitCode = 1;
  } else {
    try { console.log(JSON.stringify(prepare(path.resolve(__dirname, '..'), fs.readFileSync(process.argv[2]), { exploratory: process.argv[3] === '--exploratory' }), null, 2)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
