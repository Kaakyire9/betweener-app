const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { load } = require('@expo/env');
const { verify: verifyBase } = require('./start-staging-120-text-candidate.cjs');

const root = path.resolve(__dirname, '..');
const base = path.join(root, '.tmp', 'release-120-staging-text-20261125');
const target = path.join(root, '.tmp', 'release-120-staging-realtime-20261125');
const baseManifestHash = 'd1b0f8335d75544206304f152c8b775422ce3224e2076304e1f8390d0f03e6fc';
const changed = 'lib/realtime/user-chat-broadcast.ts';
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function verify(approvedHash) {
  if (!/^[a-f0-9]{64}$/.test(approvedHash)) throw Error('Provide the reviewed Realtime file SHA-256.');
  verifyBase();
  if (fs.lstatSync(target).isSymbolicLink() || fs.lstatSync(path.join(target, 'source')).isSymbolicLink() ||
    fs.realpathSync(target).toLowerCase() !== target.toLowerCase()) throw Error('Candidate directory mismatch.');
  const baseRaw = fs.readFileSync(path.join(base, 'candidate-manifest.json'));
  if (hash(baseRaw) !== baseManifestHash) throw Error('Baseline manifest changed.');
  const oldManifest = JSON.parse(baseRaw);
  const manifest = JSON.parse(fs.readFileSync(path.join(target, 'candidate-manifest.json'), 'utf8'));
  const current = new Map(manifest.files.map((file) => [file.path, file]));
  if (current.size !== oldManifest.files.length || manifest.files.length !== current.size ||
    manifest.derivedFromTreeSha256 !== oldManifest.treeSha256 ||
    JSON.stringify(manifest.derivedChanges) !== JSON.stringify([changed])) throw Error('Candidate manifest mismatch.');
  for (const file of oldManifest.files) {
    const copy = current.get(file.path);
    if (!copy || copy.sha256 !== (file.path === changed ? approvedHash : file.sha256) ||
      (file.path !== changed && copy.size !== file.size)) throw Error(`Candidate differs: ${file.path}`);
  }
  const check = spawnSync(process.execPath, [path.join(root, 'scripts/verify-120-isolated-candidate.cjs'), target,
    '--allow-expo-runtime-files'], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (check.status !== 0 || check.error) throw Error('Candidate integrity verification failed.');
  return path.join(target, 'source');
}

if (require.main === module) {
  try {
    if (process.argv.length !== 4 || !['--check', '--start'].includes(process.argv[2])) {
      throw Error('Usage: node scripts/start-staging-120-realtime-candidate.cjs <--check|--start> <reviewed-sha256>');
    }
    const source = verify(process.argv[3].toLowerCase());
    load(root, { silent: true });
    require(path.join(source, 'scripts/start-staging-120.cjs')).prepareEnvironment(process.env);
    process.env.EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP = 'true';
    for (const key of ['EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED', 'EXPO_PUBLIC_LIVE_PRODUCT_ENABLED', 'EXPO_PUBLIC_CONNECT_NATIVE_INCOMING']) {
      if (process.env[key] !== 'false') throw Error('A disabled product gate is not set.');
    }
    if (process.argv[2] === '--check') {
      console.log('Verified staging Realtime candidate; Connect and Live disabled; port 8084.');
    } else {
      const result = spawnSync(process.execPath, [path.join(source, 'node_modules/expo/bin/cli'),
        'start', '--dev-client', '--clear', '--port', '8084'], { cwd: source, env: process.env, stdio: 'inherit' });
      if (result.error) throw result.error;
      process.exit(result.status ?? 1);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
module.exports = { verify };
