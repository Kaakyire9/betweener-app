/* global __dirname */
// Starts a synthetic, network-isolated disposable Postgres. Never accesses hosted data.
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');
const { sync: docker } = createDockerRunner();
const source = 'supabase_db_betweener-app';
const fixture = `bmre-reader-${process.pid}-${randomBytes(6).toString('hex')}`;
const socket = '/tmp/bmre-reader';
const input = readFileSync(path.join(__dirname, 'fixtures', 'bmre-synthetic-reader-rls.sql'), 'utf8');
async function main() {
  const endpoint = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']).trim();
  if (!/^(?:npipe:\/\/\/\/\.\/pipe\/docker(?:DesktopLinuxEngine|_engine)|unix:\/\/\/var\/run\/docker\.sock)$/.test(endpoint)) throw new Error('Local Docker required');
  const image = docker(['inspect', '--format', '{{.Config.Image}}', source]).trim();
  const bin = docker(['exec', source, 'pg_config', '--bindir']).trim();
  if (!/^public\.ecr\.aws\/supabase\/postgres:[0-9][a-z0-9.]+$/i.test(image) || !/^\/(?:[a-z0-9_-][a-z0-9._-]*\/)*bin$/i.test(bin)) throw new Error('Unexpected image or binary path');
  let started = false;
  try {
    docker(['run', '-d', '--pull=never', '--network', 'none', '--name', fixture, '--user', 'postgres', '--tmpfs', `${socket}:mode=1777`, '--entrypoint', '/bin/sh', image, '-ec', `${bin}/initdb -D ${socket}/data -U postgres -A trust --no-sync --locale=C -E UTF8 && exec ${bin}/postgres -D ${socket}/data -c listen_addresses= -c unix_socket_directories=${socket}`]);
    started = true;
    const args = ['exec', '-i', fixture, 'psql', '-h', socket, '-U', 'postgres', '-d', 'postgres', '-X', '-v', 'ON_ERROR_STOP=1', '-A', '-t'];
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try { ready = docker(args, { input: 'select 1;', timeout: SQL_TIMEOUT_MS }).trim() === '1'; } catch { /* retry startup */ }
      if (ready) break;
      await delay(500);
    }
    if (!ready) throw new Error('Isolated PostgreSQL did not start');
    console.log(docker(args, { input, timeout: SQL_TIMEOUT_MS }).trim());
  } finally {
    if (started) docker(['rm', '-f', fixture]);
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
