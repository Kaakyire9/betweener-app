const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { load } = require('@expo/env');

const root = path.resolve(__dirname, '..');
const expoStartArgs = [
  path.join(root, 'node_modules', 'expo', 'bin', 'cli'),
  'start',
  '--dev-client',
  '--offline',
  '--clear',
  '--port',
  '8082',
];

// A development client loads its JavaScript from Metro, so its public switches
// must be set in this process as well as in the EAS build profile.
function prepareEnvironment(env) {
  Object.assign(env, {
  APP_VARIANT: 'staging',
  EXPO_PUBLIC_ENVIRONMENT: 'development',
  EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: 'false',
  EXPO_PUBLIC_LIVE_PRODUCT_ENABLED: 'false',
  EXPO_PUBLIC_CONNECT_NATIVE_INCOMING: 'false',
  EXPO_PUBLIC_CHAT_PUBLIC_READ_REPLAY_ENABLED: 'true',
  EXPO_PUBLIC_ENABLE_INTERNAL_TOOLS: 'false',
  });

  let backend;
  try {
    backend = new URL(env.EXPO_PUBLIC_SUPABASE_URL || '');
  } catch {
    // Report only the failed condition, never environment contents.
  }
  if (!backend || backend.protocol !== 'https:' || backend.host !== 'xsgzxadwuxuziubglvps.supabase.co'
    || backend.pathname !== '/' || backend.username || backend.password || backend.search || backend.hash) {
    throw new Error('Staging 1.2.0 requires the staging Supabase URL. Metro was not started.');
  }
  if (!String(env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '').trim()) {
    throw new Error('Staging 1.2.0 requires its public Supabase key. Metro was not started.');
  }
}

module.exports = { expoStartArgs, prepareEnvironment };
if (require.main !== module) return;

load(root, { silent: true });
try {
  prepareEnvironment(process.env);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

if (process.argv.length === 3 && process.argv[2] === '--check') {
  console.log('Staging 1.2.0 Metro configuration is valid. Connect and Live are disabled.');
} else if (process.argv.length === 2) {
  const result = spawnSync(process.execPath, expoStartArgs,
  { cwd: root, env: process.env, stdio: 'inherit' });
  if (result.error) {
    console.error('Could not start the staging 1.2.0 Metro server.');
    process.exit(1);
  }
  process.exit(result.status ?? 1);
} else {
  console.error('Usage: node scripts/start-staging-120.cjs [--check]');
  process.exit(1);
}
