/* global __dirname */
// Executes the research harness's ownership block in a disposable cluster.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');
const { adapt } = require('./test-bmre-target-executor-probe-local.cjs');

const runner = createDockerRunner();
const docker = (args, options) => runner.sync(['--context', 'desktop-linux', ...args], options);
const name = `bmre-owner-model-${randomBytes(6).toString('hex')}`;
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const startup = `unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
export PATH="/nix/var/nix/profiles/default/bin:$PATH"
initdb -D /pbr/data -U supabase_admin --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8 >/dev/null
exec postgres -D /pbr/data -c listen_addresses= -c unix_socket_directories=/pbr -c shared_buffers=32MB`;
const source = readFileSync(path.join(__dirname, 'test-bmre-repo-baseline-feasibility.cjs'), 'utf8');
const modeled = adapt(source);
const first = modeled.indexOf('do $owners$ declare item record; begin');
const last = modeled.indexOf('end $owners$;', first);
assert.ok(first >= 0 && last > first, 'Expected the actual ownership block');
const ownershipSql = modeled.slice(first, last + 'end $owners$;'.length);
let id;
try {
  id = docker(['run', '-d', '--pull=never', '--network=none', '--name', name,
    '--cpus=1', '--memory=512m', '--pids-limit=100', '--read-only', '--no-healthcheck',
    '--tmpfs', '/pbr:rw,nosuid,nodev,size=512m,mode=1777', '--user', 'postgres',
    '--entrypoint', '/bin/sh', image, '-ec', startup], { timeout: 45000 }).trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(JSON.parse(docker(['inspect', '--format', '{{json .HostConfig.NetworkMode}}', id])), 'none');
  docker(['exec', id, '/bin/sh', '-ec', 'export PATH="/nix/var/nix/profiles/default/bin:$PATH"; for i in $(seq 1 90); do pg_isready -h /pbr -U supabase_admin -d postgres >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1'], { timeout: 100000 });
  const psql = (sql) => docker(['exec', '-i', id, 'psql', '-h', '/pbr', '-U', 'supabase_admin',
    '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, timeout: SQL_TIMEOUT_MS }).trim();
  psql(`create role postgres login; create role chat_receipt_writer nologin;
    create schema private;
    create table private.chat_recovery_traversals(id uuid primary key);
    create function private.fixture_private() returns integer language sql as $$ select 1 $$;
    create function public.rpc_claim_view_once_attachment(uuid) returns integer language sql as $$ select 1 $$;
    create function public.fixture_writer() returns integer language sql as $$ select 1 $$;
    alter function public.fixture_writer() owner to chat_receipt_writer;
    create extension pgcrypto with schema public;`);
  psql(ownershipSql);
  const owners = JSON.parse(psql(`select json_build_object(
    'tableOwner',pg_get_userbyid((select relowner from pg_class where oid='private.chat_recovery_traversals'::regclass)),
    'privateOwner',pg_get_userbyid((select proowner from pg_proc where oid='private.fixture_private()'::regprocedure)),
    'viewOnceOwner',pg_get_userbyid((select proowner from pg_proc where oid='public.rpc_claim_view_once_attachment(uuid)'::regprocedure)),
    'writerOwner',pg_get_userbyid((select proowner from pg_proc where oid='public.fixture_writer()'::regprocedure)),
    'extensionOwner',pg_get_userbyid((select proowner from pg_proc where oid='public.gen_random_bytes(integer)'::regprocedure)));`));
  assert.deepEqual(owners, { tableOwner: 'postgres', privateOwner: 'postgres', viewOnceOwner: 'postgres',
    writerOwner: 'chat_receipt_writer', extensionOwner: 'supabase_admin' });
  console.log('PASS: actual research ownership block covers view-once and private objects while preserving writer and extension owners.');
  console.log('Scope: synthetic PostgreSQL owners only; no full-chain, Supautils or hosted qualification.');
} finally {
  if (id) {
    docker(['rm', '-f', id], { timeout: 45000 });
    console.log('Disposable network-disabled fixture removed.');
  }
}
