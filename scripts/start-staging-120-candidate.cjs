const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { load } = require('@expo/env');

const root = path.resolve(__dirname, '..');
const candidateName = 'release-120-isolated-2026-11-25T13-46-04-060Z-a706fc98';
const manifestSha256 = '0c56a929e5647af2cb10480970f21635a2f4b0d1347550bbd22be79abdfee628';
const treeSha256 = '243abe5bba6c18928bf47847f3bb60b4ab9d4df38bb0f3de1b823ea532df1358';
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

function packageFiles(dir, relative = '') {
  if (!relative && (!fs.lstatSync(dir).isDirectory() || fs.lstatSync(dir).isSymbolicLink())) {
    throw new Error('The package source must be a real directory.');
  }
  return fs.readdirSync(path.join(dir, relative), { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(relative, entry.name);
    if (entry.isDirectory()) return packageFiles(dir, name);
    if (!entry.isFile()) throw new Error('The linked package contains a non-file entry.');
    return [name.replaceAll('\\', '/')];
  }).sort();
}

function assertLinkedPackage(frozen, linked) {
  const expected = packageFiles(path.join(frozen, 'src')).map((name) => `src/${name}`);
  const actual = packageFiles(path.join(linked, 'src')).map((name) => `src/${name}`);
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('The linked package source files differ from the candidate.');
  for (const name of ['package.json', ...expected]) {
    if (!fs.lstatSync(path.join(frozen, name)).isFile() || !fs.lstatSync(path.join(linked, name)).isFile()) {
      throw new Error('The linked package contains a non-file entry.');
    }
    if (sha(fs.readFileSync(path.join(frozen, name))) !== sha(fs.readFileSync(path.join(linked, name)))) {
      throw new Error('The linked package differs from the candidate.');
    }
  }
}

function checkCandidate(candidateArg) {
  const expected = path.join(root, '.tmp', candidateName);
  const selected = path.resolve(root, candidateArg);
  if (!samePath(selected, expected)) {
    throw new Error('Select the approved isolated 1.2.0 candidate directory.');
  }
  const physicalRoot = fs.realpathSync(root);
  if (!samePath(fs.realpathSync(expected), path.join(physicalRoot, '.tmp', candidateName))
    || !samePath(fs.realpathSync(path.join(expected, 'source')), path.join(physicalRoot, '.tmp', candidateName, 'source'))) {
    throw new Error('The candidate must remain inside the workspace temporary directory.');
  }
  if (fs.lstatSync(expected).isSymbolicLink() || fs.lstatSync(path.join(expected, 'source')).isSymbolicLink()) {
    throw new Error('The candidate and source must be real directories.');
  }
  const bytes = fs.readFileSync(path.join(expected, 'candidate-manifest.json'));
  if (sha(bytes) !== manifestSha256 || JSON.parse(bytes).treeSha256 !== treeSha256) {
    throw new Error('The approved candidate manifest does not match.');
  }
  const verification = spawnSync(process.execPath,
    [path.join(root, 'scripts', 'verify-120-isolated-candidate.cjs'), expected, '--allow-expo-runtime-files'],
    { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (verification.error || verification.status !== 0) throw new Error('Candidate integrity verification failed.');
  const source = path.join(expected, 'source');
  const linked = fs.realpathSync(path.join(source, 'node_modules', '@betweener', 'live-program-domain'));
  if (!samePath(linked, path.join(physicalRoot, 'packages', 'live-program-domain'))) {
    throw new Error('The linked package resolves outside its workspace location.');
  }
  assertLinkedPackage(path.join(source, 'packages', 'live-program-domain'), linked);
  return source;
}

module.exports = { assertLinkedPackage, checkCandidate };
if (require.main !== module) return;

const args = process.argv.slice(2);
if (args.length < 1 || args.length > 2 || (args.length === 2 && args[1] !== '--check')) {
  console.error('Usage: node scripts/start-staging-120-candidate.cjs <candidate-directory> [--check]');
  process.exit(1);
}
try {
  const source = checkCandidate(args[0]);
  // Load the workspace local environment before starting the candidate launcher.
  // It enforces the staging URL and disabled feature switches before Metro starts.
  load(root, { silent: true });
  console.log('Candidate source and linked app package verified. Shared third-party dependencies are not attested.');
  const childArgs = [path.join(source, 'scripts', 'start-staging-120.cjs')];
  if (args[1] === '--check') childArgs.push('--check');
  const result = spawnSync(process.execPath, childArgs, { cwd: source, env: process.env, stdio: 'inherit' });
  if (result.error) throw new Error('Could not start the candidate launcher.');
  process.exit(result.status ?? 1);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
