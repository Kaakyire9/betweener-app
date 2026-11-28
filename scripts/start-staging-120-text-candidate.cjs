const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { load } = require('@expo/env');
const { verifyRunningOriginal } = require('./lib/verify-120-running-source.cjs');

const root = path.resolve(__dirname, '..');
const original = path.join(root, '.tmp', 'release-120-isolated-2026-11-25T13-46-04-060Z-a706fc98');
const target = path.join(root, '.tmp', 'release-120-staging-text-20261125');
const changes = new Map([
  ['lib/chat/chat-maintenance.ts', 'b2a79549807b69c749c650374e50633f3a510800ff5702e24d5cb00316d1d2d5'],
  ['lib/chat/outbox/chat-outbox-service.ts', '532acf3b7cb528f897ff48533b390f3ca067ac0db63beb3d756400b7134e97d3'],
]);

function verify() {
  verifyRunningOriginal();
  if (fs.lstatSync(target).isSymbolicLink() || fs.lstatSync(path.join(target, 'source')).isSymbolicLink() ||
    fs.realpathSync(target).toLowerCase() !== target.toLowerCase()) throw Error('Candidate directory mismatch');
  const oldManifest = JSON.parse(fs.readFileSync(path.join(original, 'candidate-manifest.json'), 'utf8'));
  const newManifest = JSON.parse(fs.readFileSync(path.join(target, 'candidate-manifest.json'), 'utf8'));
  const current = new Map(newManifest.files.map((file) => [file.path, file]));
  if (current.size !== oldManifest.files.length || newManifest.files.length !== current.size) throw Error('Candidate file list mismatch');
  for (const file of oldManifest.files) {
    const copy = current.get(file.path);
    if (!copy || copy.sha256 !== (changes.get(file.path) || file.sha256) ||
      (!changes.has(file.path) && copy.size !== file.size)) throw Error(`Candidate differs: ${file.path}`);
  }
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/verify-120-isolated-candidate.cjs'), target, '--allow-expo-runtime-files'],
    { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0 || result.error) throw Error('Candidate integrity verification failed');
  return path.join(target, 'source');
}

if (require.main === module) {
  try {
    const source = verify();
    load(root, { silent: true });
    require(path.join(source, 'scripts/start-staging-120.cjs')).prepareEnvironment(process.env);
    process.env.EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP = 'true';
    if (process.argv[2] === '--check') {
      console.log('Verified staging text candidate; Connect and Live disabled; port 8083.');
    } else if (process.argv.length === 2) {
      const result = spawnSync(process.execPath, [path.join(source, 'node_modules/expo/bin/cli'),
        'start', '--dev-client', '--clear', '--port', '8083'], { cwd: source, env: process.env, stdio: 'inherit' });
      if (result.error) throw result.error;
      process.exit(result.status ?? 1);
    } else throw Error('Usage: node scripts/start-staging-120-text-candidate.cjs [--check]');
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
module.exports = { verify };
