/* global __dirname */
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const {
  createDockerRunner,
  SQL_TIMEOUT_MS,
} = require('./lib/connect-test-runtime.cjs');

const { sync: docker } = createDockerRunner();
const command = (args, options) =>
  docker(['--context', 'desktop-linux', ...args], options);
const name = `bmre-receipt-acl-${randomBytes(8).toString('hex')}`;
const image =
  'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const migration = readFileSync(
  path.join(
    __dirname,
    '../supabase/migrations/20261129114706_chat_receipt_inner_acl_grantor_containment.sql',
  ),
  'utf8',
);
const startup = `unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
export PATH="/nix/var/nix/profiles/default/bin:$PATH"
initdb -D /pbr/data -U supabase_admin --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8 >/dev/null
exec postgres -D /pbr/data -c listen_addresses= -c unix_socket_directories=/pbr -c shared_buffers=32MB`;
let id;
const psqlArgs = () => [
  'exec',
  '-i',
  id,
  'psql',
  '-h',
  '/pbr',
  '-U',
  'supabase_admin',
  '-d',
  'postgres',
  '-X',
  '-q',
  '-A',
  '-t',
  '-v',
  'ON_ERROR_STOP=1',
];
const psql = (sql) =>
  command(psqlArgs(), { input: sql, timeout: SQL_TIMEOUT_MS });
const setup = `
create role postgres login createrole inherit bypassrls;
create role chat_receipt_writer nologin;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
grant chat_receipt_writer to postgres with admin true, inherit false, set false;
create schema private authorization postgres;
grant usage on schema private to authenticated, service_role;
create function private.rpc_ack_chat_receipts(uuid,uuid[],boolean)
returns integer language sql security definer set search_path = pg_catalog
as $$ select 42 $$;
alter function private.rpc_ack_chat_receipts(uuid,uuid[],boolean)
owner to chat_receipt_writer;
grant execute on function private.rpc_ack_chat_receipts(uuid,uuid[],boolean)
to public, anon, authenticated, service_role;
create function public.fixture_receipt_wrapper()
returns integer language sql security definer set search_path = pg_catalog
as $$ select private.rpc_ack_chat_receipts(null,null,false) $$;
alter function public.fixture_receipt_wrapper() owner to postgres;
`;
const privilege = (role) =>
  psql(
    `select has_function_privilege('${role}','private.rpc_ack_chat_receipts(uuid,uuid[],boolean)','EXECUTE');`,
  ).trim();

try {
  id = command(
    [
      'run',
      '-d',
      '--pull=never',
      '--network=none',
      '--name',
      name,
      '--cpus=1',
      '--memory=512m',
      '--pids-limit=100',
      '--read-only',
      '--no-healthcheck',
      '--tmpfs',
      '/pbr:rw,nosuid,nodev,size=512m,mode=1777',
      '--user',
      'postgres',
      '--entrypoint',
      '/bin/sh',
      image,
      '-ec',
      startup,
    ],
    { timeout: 45000 },
  ).trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(
    JSON.parse(
      command(['inspect', '--format', '{{json .HostConfig.NetworkMode}}', id]),
    ),
    'none',
  );
  command(
    [
      'exec',
      id,
      '/bin/sh',
      '-ec',
      'export PATH="/nix/var/nix/profiles/default/bin:$PATH"; for i in $(seq 1 90); do pg_isready -h /pbr -U supabase_admin -d postgres >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1',
    ],
    { timeout: 100000 },
  );
  psql(setup);

  const baseline = psql(
    "select json_build_array(proowner,prosrc,proconfig,prosecdef) from pg_proc where oid='private.rpc_ack_chat_receipts(uuid,uuid[],boolean)'::regprocedure;",
  ).trim();
  assert.equal(privilege('authenticated'), 't');
  assert.equal(privilege('service_role'), 't');

  psql('create role bmre_receipt_acl_revoke_v1 nologin;');
  assert.throws(
    () => psql(`begin; set role postgres; ${migration} commit;`),
    /CHAT_RECEIPT_ACL_REVOKE_ROLE_EXISTS/,
  );
  assert.equal(privilege('authenticated'), 't');
  psql('drop role bmre_receipt_acl_revoke_v1;');

  psql(`begin; set role postgres; ${migration} rollback;`);
  assert.equal(privilege('authenticated'), 't');
  assert.equal(
    psql(
      "select exists(select 1 from pg_roles where rolname='bmre_receipt_acl_revoke_v1');",
    ).trim(),
    'f',
  );

  psql(`begin; set role postgres; ${migration} commit;`);
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(privilege(role), 'f', `${role} must lose direct EXECUTE`);
  }
  assert.equal(privilege('postgres'), 't');
  assert.equal(psql('select public.fixture_receipt_wrapper();').trim(), '42');
  assert.equal(
    psql(
      "select json_build_array(proowner,prosrc,proconfig,prosecdef) from pg_proc where oid='private.rpc_ack_chat_receipts(uuid,uuid[],boolean)'::regprocedure;",
    ).trim(),
    baseline,
  );
  assert.equal(
    psql(
      "select exists(select 1 from pg_roles where rolname='bmre_receipt_acl_revoke_v1');",
    ).trim(),
    'f',
  );

  console.log(
    JSON.stringify({
      isolatedNetwork: 'none',
      collisionFailsClosed: true,
      rollbackRestoresAcl: true,
      directClientAndServiceAccessRemoved: true,
      postgresWrapperPreserved: true,
      functionDefinitionPreserved: true,
      temporaryRoleRemoved: true,
      hostedApplied: false,
    }),
  );
} finally {
  if (id && /^[a-f0-9]{64}$/.test(id)) {
    command(['rm', '-f', id], { timeout: 30000 });
    console.log('fixtureStopped: true');
  }
}
