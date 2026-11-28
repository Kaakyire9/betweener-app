/* global __dirname */
const { Buffer } = require('node:buffer');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { inventory, restricted } = require('./prepare-bmre-scoped-candidate.cjs');

const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
function verifyEnvironment(env) {
  const expected = {
    APP_VARIANT: 'staging', EXPO_PUBLIC_ENVIRONMENT: 'development',
    EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: 'false', EXPO_PUBLIC_LIVE_PRODUCT_ENABLED: 'false',
    EXPO_PUBLIC_CONNECT_NATIVE_INCOMING: 'false', EXPO_PUBLIC_ENABLE_INTERNAL_TOOLS: 'false',
    // The staging text escape hatch bypasses the maintenance preflight and
    // cannot be used as a substitute for qualifying the maintenance fence.
    EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP: 'false',
  };
  if (Object.entries(expected).some(([key, value]) => env[key] !== value)) throw new Error('Staging product gates must be explicitly disabled');
  let backend;
  try { backend = new URL(env.EXPO_PUBLIC_SUPABASE_URL || ''); } catch { /* no secret values in errors */ }
  if (!backend || backend.protocol !== 'https:' || backend.host !== 'xsgzxadwuxuziubglvps.supabase.co'
    || backend.pathname !== '/' || backend.username || backend.password || backend.search || backend.hash
    || !String(env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '').trim()) throw new Error('Staging backend identity is not verified');
}
function verify(root, candidate, expectedManifestSha256, env) {
  verifyEnvironment(env);
  root = fs.realpathSync(root);
  candidate = path.resolve(candidate);
  const tmp = path.join(root, '.tmp');
  if (!/^[a-f0-9]{64}$/.test(expectedManifestSha256 || '') || !samePath(path.dirname(candidate), tmp)
    || fs.lstatSync(tmp).isSymbolicLink() || fs.lstatSync(candidate).isSymbolicLink()
    || !samePath(fs.realpathSync(candidate), candidate)) throw new Error('Invalid candidate location or manifest hash');
  const source = path.join(candidate, 'source');
  const manifestFile = path.join(candidate, 'candidate-manifest.json');
  if (fs.lstatSync(source).isSymbolicLink() || !fs.lstatSync(source).isDirectory()
    || fs.lstatSync(manifestFile).isSymbolicLink() || !fs.lstatSync(manifestFile).isFile()) throw new Error('Invalid candidate structure');
  const manifestBytes = fs.readFileSync(manifestFile);
  if (hash(manifestBytes) !== expectedManifestSha256) throw new Error('Candidate manifest hash mismatch');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.status !== 'LOCAL_ONLY_NOT_RELEASE_QUALIFIED' || !Array.isArray(manifest.files)) throw new Error('Invalid candidate manifest');
  const expected = new Map();
  for (const file of manifest.files) {
    if (restricted(file.path) || expected.has(file.path.toLowerCase()) || !/^[a-f0-9]{64}$/.test(file.sha256)
      || !Number.isSafeInteger(file.size) || file.size < 0) throw new Error('Invalid manifest inventory');
    expected.set(file.path.toLowerCase(), file);
  }
  const files = inventory(source).sort((a, b) => a.path.localeCompare(b.path, 'en'));
  if (files.length !== expected.size || files.some((file) => {
    const wanted = expected.get(file.path.toLowerCase());
    return !wanted || wanted.path !== file.path || wanted.size !== file.size || wanted.sha256 !== file.sha256;
  })) throw new Error('Candidate source differs from its pinned manifest');
  const treeSha256 = hash(Buffer.from(files.map((file) => `${file.sha256}  ${file.path}\n`).join('')));
  if (treeSha256 !== manifest.treeSha256 || files.length !== manifest.fileCount) throw new Error('Candidate tree hash mismatch');
  return { verified: true, treeSha256, manifestSha256: expectedManifestSha256, fileCount: files.length,
    qualification: 'Source integrity only; dependencies, environment, runtime, backend and devices are not attested.' };
}
module.exports = { verify, verifyEnvironment };
if (require.main === module) {
  if (process.argv.length !== 4) {
    console.error('Usage: node scripts/verify-bmre-scoped-candidate.cjs <candidate-dir> <pinned-manifest-sha256>');
    process.exitCode = 1;
  } else {
    try { console.log(JSON.stringify(verify(path.resolve(__dirname, '..'), process.argv[2], process.argv[3], process.env), null, 2)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
