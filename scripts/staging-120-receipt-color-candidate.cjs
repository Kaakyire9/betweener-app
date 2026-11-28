const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { load } = require('@expo/env');
const { verify: verifyBase } = require('./start-staging-120-realtime-candidate.cjs');

const root = path.resolve(__dirname, '..');
const base = path.join(root, '.tmp', 'release-120-staging-realtime-20261125');
const target = path.join(root, '.tmp', 'release-120-staging-receipt-color-20261125');
const baseManifestHash = '8dfdc5c4b703f5bcbebc25a19410be149260eafe6e53af0505417cb64c8f5b7f';
const realtimeHash = '3f6a1014bf1f0b85d90ad644daa1189abe3d341fe9763580cfa3598dcfe9185b';
const changes = new Map([
  ['components/chat/message-variants/shared.ts', '6b8653cf75ce411b4e713608d66f6043a9337c2fbd93fb4d472f09c002c94c3b'],
  ['components/chat/MessageRowItem.tsx', 'cd444fde2f3ea2e7e75e17449fcfac2d2c3d21b2eec0aa605b0c13dd8b0c9b71'],
  ['components/chat/message-variants/MediaMessageContent.tsx', 'b975309086d62dc883a2b00eb1bfceddc1fa17d09622ec83e163ec8be2951894'],
  ['components/chat/ChatQuickReactionsBar.tsx', 'a003939ce15cc447f33cd97a609cce3100ed1cfe082db818adf130aed20db46e'],
  ['components/chat/ChatConversationRow.tsx', '7a5debcc303911e4a7aa75472afd7d908ee1603a75f9c2da89ffced874152934'],
  ['lib/chat/hooks/use-chat-list-row-presentation.ts', '64f0589d35164c824b93f77e0e9ee4b9be77e3fceb2c959c0c763d962e4c9979'],
]);
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function baseline() {
  verifyBase(realtimeHash);
  const raw = fs.readFileSync(path.join(base, 'candidate-manifest.json'));
  if (hash(raw) !== baseManifestHash) throw Error('Realtime baseline manifest changed.');
  return JSON.parse(raw);
}

function prepare() {
  if (fs.existsSync(target)) throw Error('Target exists; refusing to overwrite it.');
  const manifest = baseline();
  for (const [file, expected] of changes) {
    if (manifest.files.filter((entry) => entry.path === file).length !== 1 ||
        hash(fs.readFileSync(path.join(root, file))) !== expected) {
      throw Error(`Reviewed change missing or changed: ${file}`);
    }
  }
  const source = path.join(target, 'source');
  fs.mkdirSync(source, { recursive: true });
  for (const entry of manifest.files) {
    if (path.isAbsolute(entry.path) || entry.path.split('/').includes('..')) throw Error('Invalid manifest path.');
    const original = fs.readFileSync(path.join(base, 'source', entry.path));
    if (hash(original) !== entry.sha256 || original.length !== entry.size) throw Error(`Baseline changed: ${entry.path}`);
    const bytes = changes.has(entry.path) ? fs.readFileSync(path.join(root, entry.path)) : original;
    if (changes.has(entry.path) && hash(bytes) !== changes.get(entry.path)) throw Error(`Change changed: ${entry.path}`);
    const destination = path.join(source, entry.path);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, bytes, { flag: 'wx' });
    entry.sha256 = hash(bytes);
    entry.size = bytes.length;
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(source, 'node_modules'), 'junction');
  manifest.derivedFromTreeSha256 = manifest.treeSha256;
  manifest.derivedChanges = [...changes.keys()];
  manifest.treeSha256 = hash(Buffer.from([...manifest.files].sort((a, b) => a.path.localeCompare(b.path, 'en'))
    .map((file) => `${file.sha256}  ${file.path}\n`).join('')));
  manifest.status = 'STAGING_DEVELOPMENT_RECEIPT_COLOR_TEST_NOT_A_RELEASE';
  fs.writeFileSync(path.join(target, 'candidate-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  console.log(`Prepared receipt-color candidate: ${manifest.treeSha256}`);
}

function verify() {
  const old = baseline();
  if (fs.lstatSync(target).isSymbolicLink() || fs.lstatSync(path.join(target, 'source')).isSymbolicLink() ||
      fs.realpathSync(target).toLowerCase() !== target.toLowerCase()) throw Error('Candidate directory mismatch.');
  const current = JSON.parse(fs.readFileSync(path.join(target, 'candidate-manifest.json'), 'utf8'));
  const files = new Map(current.files.map((entry) => [entry.path, entry]));
  if (files.size !== old.files.length || current.files.length !== files.size ||
      current.derivedFromTreeSha256 !== old.treeSha256 ||
      JSON.stringify(current.derivedChanges) !== JSON.stringify([...changes.keys()])) throw Error('Candidate manifest mismatch.');
  for (const entry of old.files) {
    const copy = files.get(entry.path);
    if (!copy || copy.sha256 !== (changes.get(entry.path) || entry.sha256) ||
        (!changes.has(entry.path) && copy.size !== entry.size)) throw Error(`Unexpected candidate change: ${entry.path}`);
  }
  const check = spawnSync(process.execPath, [path.join(root, 'scripts/verify-120-isolated-candidate.cjs'), target,
    '--allow-expo-runtime-files'], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (check.status !== 0 || check.error) throw Error('Candidate integrity verification failed.');
  return path.join(target, 'source');
}

try {
  if (process.argv.length !== 3 || !['--prepare', '--check', '--start'].includes(process.argv[2])) {
    throw Error('Usage: node scripts/staging-120-receipt-color-candidate.cjs <--prepare|--check|--start>');
  }
  if (process.argv[2] === '--prepare') prepare();
  else {
    const source = verify();
    load(root, { silent: true });
    require(path.join(source, 'scripts/start-staging-120.cjs')).prepareEnvironment(process.env);
    process.env.EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP = 'true';
    for (const key of ['EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED', 'EXPO_PUBLIC_LIVE_PRODUCT_ENABLED', 'EXPO_PUBLIC_CONNECT_NATIVE_INCOMING']) {
      if (process.env[key] !== 'false') throw Error('A disabled product gate is not set.');
    }
    if (process.argv[2] === '--check') console.log('Verified staging receipt-color candidate; Connect and Live disabled; port 8085.');
    else {
      const result = spawnSync(process.execPath, [path.join(source, 'node_modules/expo/bin/cli'),
        'start', '--dev-client', '--clear', '--port', '8085'], { cwd: source, env: process.env, stdio: 'inherit' });
      if (result.error) throw result.error;
      process.exit(result.status ?? 1);
    }
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
