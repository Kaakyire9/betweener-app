/* global __dirname */
// Localhost-only diagnostic probe. It starts and stops only its own Metro child.
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { load } = require('@expo/env');
const { verify } = require('./prepare-bmre-receipt-observation.cjs');

const root = path.resolve(__dirname, '..');
const pinnedTree = 'b1b93d1fe290578a5678a3c6d0776c1ac4d5e2cc73a5415428c91b9bc360621b';
const stageId = 'com.aduboffour.betweener.staging';
const stageProject = '7f38a835-2da7-419b-a20b-e1a12e021547';

function validateConfig(config) {
  if (!config || config.slug !== 'betweener-staging' || config.scheme !== 'betweenerstaging' ||
      config.ios?.bundleIdentifier !== stageId || config.android?.package !== stageId ||
      config.extra?.eas?.projectId !== stageProject) throw new Error('staging_app_config_mismatch');
}

function prepareEnv(source, inherited = process.env) {
  const env = { ...inherited };
  // Validate the full staging origin, require its public key, and force product gates.
  require(path.join(source, 'scripts/start-staging-120.cjs')).prepareEnvironment(env);
  Object.assign(env, { CI: '1', EXPO_OFFLINE: '1', EXPO_NO_TELEMETRY: '1', EXPO_NO_DOTENV: '1',
    EXPO_PUBLIC_STAGING_RECEIPT_DIAGNOSTIC: 'true', EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP: 'false',
    EXPO_PUBLIC_STAGING_OUTBOX_DIAGNOSTIC: 'false' });
  return env;
}

function inspectConfig(source, env) {
  const cli = path.join(source, 'node_modules/expo/bin/cli');
  const result = spawnSync(process.execPath, [cli, 'config', '--json'], {
    cwd: source, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60000,
  });
  if (result.error || result.status !== 0) throw new Error('staging_app_config_unavailable');
  let config;
  try { config = JSON.parse(result.stdout); } catch { throw new Error('staging_app_config_unavailable'); }
  validateConfig(config);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function createMarkerScanner(markers) {
  const found = Object.fromEntries(markers.map((marker) => [marker, false]));
  const tailSize = Math.max(0, ...markers.map((marker) => marker.length - 1));
  let tail = '';
  return {
    push(chunk) {
      const text = tail + chunk.toString('latin1');
      for (const marker of markers) if (text.includes(marker)) found[marker] = true;
      tail = tailSize ? text.slice(-tailSize) : '';
    },
    result: () => ({ ...found }),
  };
}

function get(port, route, timeout, markers = []) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: route, timeout }, (res) => {
      const digest = createHash('sha256');
      const scanner = createMarkerScanner(markers);
      let size = 0;
      let smallText = '';
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 100 * 1024 * 1024) req.destroy(new Error('response_too_large'));
        else { digest.update(chunk); scanner.push(chunk); }
        if (size <= 256) smallText += chunk.toString('utf8');
      });
      res.on('end', () => resolve({ status: res.statusCode, bytes: size, sha256: digest.digest('hex'), smallText,
        isJavascript: /^(application|text)\/(javascript|x-javascript)/i.test(String(res.headers['content-type'] || '')),
        markers: scanner.result() }));
      res.on('error', reject);
    });
    // Bound the entire request, including a slow but continually active stream.
    const deadline = setTimeout(() => req.destroy(new Error('request_timeout')), timeout);
    req.on('close', () => clearTimeout(deadline));
    req.on('timeout', () => req.destroy(new Error('request_timeout')));
    req.on('error', reject);
  });
}

async function terminateChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const reaped = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 10000);
    child.once('exit', () => { clearTimeout(timer); resolve(true); });
  });
  child.kill();
  if (!await reaped) throw new Error('metro_child_not_reaped');
}

async function probe(source, env, platform) {
  const port = await freePort(); // Expo is noninteractive if another process claims the port.
  const cli = path.join(source, 'node_modules/expo/bin/cli');
  const child = spawn(process.execPath, [cli, 'start', '--dev-client', '--localhost', '--port', String(port)],
    { cwd: source, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  // Classify a few fixed patterns without retaining or printing Metro output.
  const hints = new Set();
  const classify = (chunk) => {
    const line = String(chunk);
    if (/EADDRINUSE|address already in use/i.test(line)) hints.add('port_in_use');
    if (/EACCES|EPERM|access denied/i.test(line)) hints.add('permission_denied');
    if (/Cannot find module|MODULE_NOT_FOUND/i.test(line)) hints.add('module_missing');
    if (/offline mode/i.test(line)) hints.add('offline_mode');
    if (/Starting Metro Bundler/i.test(line)) hints.add('metro_starting');
    if (/Waiting on/i.test(line)) hints.add('metro_waiting');
  };
  child.stdout.on('data', classify);
  child.stderr.on('data', classify);
  let exited = false;
  let spawnFailed = false;
  child.on('exit', () => { exited = true; });
  child.on('error', () => { spawnFailed = true; });
  try {
    const deadline = Date.now() + 45000;
    let ready = false;
    while (Date.now() < deadline && !exited && !spawnFailed) {
      try {
        const status = await get(port, '/status', 2000);
        if (status.status === 200 && status.smallText.trim() === 'packager-status:running' && !exited) {
          ready = true;
          break;
        }
      } catch { /* wait */ }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!ready) return { ready: false, reason: spawnFailed ? 'metro_spawn_failed' : exited ? 'metro_exited' : 'metro_start_timeout', hints: [...hints] };
    try {
      const bundle = await get(port, `/index.bundle?platform=${platform}&dev=true&minify=false`, 120000,
        ['sender_readback_read', 'sender_projection_read_input', 'sender_text_gold_commit']);
      return { ready: true, bundleStatus: bundle.status, bundleBytes: bundle.bytes, javascriptContentType: bundle.isJavascript,
        bundleSha256: bundle.status === 200 && bundle.isJavascript ? bundle.sha256 : undefined, diagnosticMarkers: bundle.markers };
    } catch (error) {
      const reason = error?.message === 'request_timeout' ? 'timeout'
        : error?.message === 'response_too_large' ? 'response_too_large'
          : error?.code === 'ECONNRESET' ? 'connection_reset'
            : error?.code === 'ECONNREFUSED' ? 'connection_refused' : 'request_error';
      return { ready: true, bundleStatus: reason, hints: [...hints] };
    }
  } finally {
    if (!exited && !spawnFailed) await terminateChild(child);
  }
}

function parseArgs(args) {
  if (args.length === 2 && args[0] === '--check') return { mode: 'check', candidate: args[1] };
  if (args.length === 3 && args[0] === '--probe' && ['android', 'ios'].includes(args[1])) {
    return { mode: 'probe', platform: args[1], candidate: args[2] };
  }
  throw new Error('invalid_probe_arguments');
}

async function main() {
  const request = parseArgs(process.argv.slice(2));
  const candidate = path.resolve(request.candidate);
  const check = verify(candidate);
  if (!check.passed || check.actualTreeSha256 !== pinnedTree) throw new Error('diagnostic_tree_mismatch');
  load(root, { silent: true });
  const source = path.join(candidate, 'source');
  const env = prepareEnv(source);
  inspectConfig(source, env);
  const result = { sourceTree: pinnedTree, stagingAppConfig: 'verified', diagnosticOptIn: true,
    connectAndLive: 'disabled_by_environment', maintenanceException: false, outboxDiagnostic: false,
    sharedDependenciesAndNativeBinaries: 'unverified', devicesConnected: false };
  if (request.mode === 'probe') {
    result.platform = request.platform;
    result.probe = await probe(source, env, request.platform);
  }
  console.log(JSON.stringify(result));
}
if (require.main === module) main().catch((error) => {
  // Known errors contain no values; external errors are reduced to a fixed category.
  const allowed = new Set(['diagnostic_tree_mismatch', 'staging_app_config_mismatch', 'staging_app_config_unavailable']);
  console.error(allowed.has(error.message) ? error.message : 'diagnostic_probe_preflight_failed');
  process.exitCode = 1;
});
module.exports = { createMarkerScanner, parseArgs, prepareEnv, terminateChild, validateConfig };
