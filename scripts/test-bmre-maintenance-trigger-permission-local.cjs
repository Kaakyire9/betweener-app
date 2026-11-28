const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

// A synthetic managed-owner model, not evidence of hosted Supautils behavior.
// The policy grant is the minimal observed staging-shaped entry for this table.
const { sync: docker } = createDockerRunner();
const command = (args, options) => docker(['--context', 'desktop-linux', ...args], options);
const name = `bmre-maintenance-permission-${randomBytes(8).toString('hex')}`;
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const startup = `unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
export PATH="/nix/var/nix/profiles/default/bin:$PATH"
initdb -D /pbr/data -U supabase_admin --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8 >/dev/null
exec postgres -D /pbr/data -c listen_addresses= -c unix_socket_directories=/pbr -c shared_buffers=32MB -c session_preload_libraries=supautils -c supautils.privileged_role=supabase_privileged_role -c 'supautils.policy_grants={"postgres":["storage.objects"]}'`;
let id;
let cleaned = false;
try {
  id = command(['run', '-d', '--pull=never', '--network=none', '--name', name,
    '--cpus=1', '--memory=512m', '--pids-limit=100', '--read-only', '--no-healthcheck',
    '--tmpfs', '/pbr:rw,nosuid,nodev,size=512m,mode=1777', '--user', 'postgres',
    '--entrypoint', '/bin/sh', image, '-ec', startup], { timeout: 45000 }).trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(JSON.parse(command(['inspect', '--format', '{{json .HostConfig.NetworkMode}}', id])), 'none');
  command(['exec', id, '/bin/sh', '-ec', 'export PATH="/nix/var/nix/profiles/default/bin:$PATH"; for i in $(seq 1 90); do pg_isready -h /pbr -U supabase_admin -d postgres >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1'], { timeout: 100000 });
  const psql = (user, input) => command(['exec', '-i', id, 'psql', '-h', '/pbr', '-U', user,
    '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input, timeout: SQL_TIMEOUT_MS }).trim();
  psql('supabase_admin', `create role supabase_privileged_role nologin;
create role postgres login createrole bypassrls;
create role supabase_storage_admin nologin;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema storage authorization supabase_storage_admin;
create table storage.objects (id integer);
alter table storage.objects owner to supabase_storage_admin;
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated, service_role;
grant insert on storage.objects to authenticated, service_role;
create policy fixture_permissive on storage.objects for insert to authenticated with check (true);
-- Models the DR2 hold's restrictive role scope and closed result, without
-- claiming to reproduce its underlying generation authority or Storage API.
create policy fixture_dr2_closed on storage.objects as restrictive for all to anon, authenticated using (false) with check (false);
grant usage on schema storage to postgres;
grant trigger on storage.objects to postgres;
create function public.fixture_fence() returns trigger language plpgsql as $$begin raise exception 'FIXTURE_MAINTENANCE_HELD'; end$$;`);
  assert.equal(psql('supabase_admin', "select current_setting('session_preload_libraries');"), 'supautils');
  assert.deepEqual(JSON.parse(psql('supabase_admin', "select current_setting('supautils.policy_grants');")),
    { postgres: ['storage.objects'] });
  psql('postgres', 'create trigger fixture_fence before insert on storage.objects for each row execute function public.fixture_fence();');
  assert.throws(() => psql('postgres', 'alter table storage.objects enable always trigger fixture_fence;'),
    /must be owner of table objects/);
  assert.equal(psql('supabase_admin', "select tgenabled from pg_trigger where tgrelid='storage.objects'::regclass and tgname='fixture_fence';"), 'O');
  assert.throws(() => psql('supabase_admin', 'insert into storage.objects values (1);'), /FIXTURE_MAINTENANCE_HELD/);
  assert.throws(() => psql('supabase_admin', 'set session_replication_role=replica; set role authenticated; insert into storage.objects values (1);'), /row-level security policy/);
  psql('supabase_admin', 'set session_replication_role=replica; set role service_role; insert into storage.objects values (1);');
  assert.equal(psql('supabase_admin', 'select count(*) from storage.objects;'), '1');
  psql('supabase_admin', 'set role supabase_storage_admin; alter table storage.objects enable always trigger fixture_fence;');
  assert.equal(psql('supabase_admin', "select tgenabled from pg_trigger where tgrelid='storage.objects'::regclass and tgname='fixture_fence';"), 'A');
  assert.throws(() => psql('supabase_admin', 'set session_replication_role=replica; set role service_role; insert into storage.objects values (2);'), /FIXTURE_MAINTENANCE_HELD/);
  assert.equal(psql('supabase_admin', 'select count(*) from storage.objects;'), '1');
  console.log('PASS: modeled client RLS denied a replica-mode write, but service_role bypassed the ordinary trigger and RLS; ALWAYS blocked the service write.');
} finally {
  if (id) {
    command(['rm', '-f', id], { timeout: 45000 });
    cleaned = true;
  }
  if (cleaned) console.log('Disposable network-disabled container removed.');
}
