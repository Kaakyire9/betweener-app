/* global __dirname */
// Research fixture only: this is not an installation payload or a hosted test.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

const runner = createDockerRunner();
const docker = (args, options) => runner.sync(['--context', 'desktop-linux', ...args], options);
const name = `bmre-seen-fence-${randomBytes(6).toString('hex')}`;
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const startup = `unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
export PATH="/nix/var/nix/profiles/default/bin:$PATH"
initdb -D /pbr/data -U supabase_admin --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8 >/dev/null
exec postgres -D /pbr/data -c listen_addresses= -c unix_socket_directories=/pbr -c shared_buffers=32MB`;
const args = (user = 'supabase_admin') => ['exec', '-i', name, 'psql', '-h', '/pbr', '-U', user,
  '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
const psql = (sql, user) => docker(args(user), { input: sql, timeout: SQL_TIMEOUT_MS }).trim();
const concurrent = (sql, user) => runner.concurrent(['--context', 'desktop-linux', ...args(user)], sql, 45000);

async function waitFor(sql, label) {
  for (let i = 0; i < 100; i += 1) {
    if (psql(sql) === 't') return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function main() {
  const source = readFileSync(path.join(__dirname, '..', 'supabase/operations/chat-maintenance-bootstrap.sql'), 'utf8');
  const start = source.indexOf('create function private.chat_maintenance_fence_write()');
  const end = source.indexOf('\nrevoke all on function private.chat_maintenance_fence_write()', start);
  assert.ok(start >= 0 && end > start, 'Expected original fence function in bootstrap');
  const originalFence = source.slice(start, end);
  let id;
  try {
    id = docker(['run', '-d', '--pull=never', '--network=none', '--name', name,
      '--cpus=1', '--memory=512m', '--pids-limit=100', '--read-only', '--no-healthcheck',
      '--tmpfs', '/pbr:rw,nosuid,nodev,size=512m,mode=1777', '--user', 'postgres',
      '--entrypoint', '/bin/sh', image, '-ec', startup], { timeout: 45000 }).trim();
    assert.match(id, /^[a-f0-9]{64}$/);
    assert.equal(JSON.parse(docker(['inspect', '--format', '{{json .HostConfig.NetworkMode}}', id])), 'none');
    docker(['exec', id, '/bin/sh', '-ec', 'export PATH="/nix/var/nix/profiles/default/bin:$PATH"; for i in $(seq 1 90); do pg_isready -h /pbr -U supabase_admin -d postgres >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1'], { timeout: 100000 });
    psql(`create role postgres login bypassrls;
create schema private authorization postgres;
create schema storage;
create table storage.objects(bucket_id text);
grant usage on schema storage to postgres;
create table public.chat_conversation_summaries(id integer);
set role postgres;
create table private.chat_private_message_seen(owner_user_id uuid not null, message_id uuid not null, seen_at timestamptz not null);
alter table private.chat_private_message_seen enable row level security;
create table private.chat_maintenance_control(singleton boolean primary key, held boolean not null, revision bigint not null, operator_login name not null, database_name name not null, system_identifier text not null);
insert into private.chat_maintenance_control values (true, false, 0, 'postgres', 'postgres', 'synthetic');
create table private.chat_maintenance_summary_rebuild(revision bigint, transaction_id xid8, operator_login name);
create table private.bmre_fixture_barrier(released boolean not null);
insert into private.bmre_fixture_barrier values (false);
${originalFence}
reset role;`);
    psql(`begin;
create trigger a_chat_maintenance_fence_write before insert or update or delete on private.chat_private_message_seen for each row execute function private.chat_maintenance_fence_write();
rollback;`, 'postgres');
    assert.equal(psql("select count(*) from pg_trigger where tgrelid='private.chat_private_message_seen'::regclass and not tgisinternal;"), '0');
    const writer = concurrent(`set application_name='bmre_seen_old_writer'; begin;
insert into private.chat_private_message_seen values ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',now());
do $$ declare deadline timestamptz := clock_timestamp()+interval '90 seconds'; begin
  loop
    exit when (select released from private.bmre_fixture_barrier);
    if clock_timestamp() >= deadline then raise exception 'fixture barrier timeout'; end if;
    perform pg_sleep(0.1);
  end loop;
end $$; commit;`, 'postgres');
    await waitFor("select exists(select 1 from pg_stat_activity where application_name='bmre_seen_old_writer' and wait_event='PgSleep');", 'admitted writer');
    const attach = concurrent(`set application_name='bmre_seen_attach'; begin;
create trigger a_chat_maintenance_fence_write before insert or update or delete on private.chat_private_message_seen for each row execute function private.chat_maintenance_fence_write();
create trigger a_chat_maintenance_fence_truncate before truncate on private.chat_private_message_seen for each statement execute function private.chat_maintenance_fence_write();
alter table private.chat_private_message_seen enable always trigger a_chat_maintenance_fence_write;
alter table private.chat_private_message_seen enable always trigger a_chat_maintenance_fence_truncate;
update private.chat_maintenance_control set held=true,revision=1 where singleton;
commit;`, 'postgres');
    try {
      await waitFor("select exists(select 1 from pg_stat_activity where application_name='bmre_seen_attach' and wait_event_type='Lock');", 'attachment waiting for the old writer');
    } finally {
      psql('update private.bmre_fixture_barrier set released=true;', 'postgres');
      await Promise.all([writer, attach]);
    }
    assert.equal(psql("select string_agg(tgenabled::text,',' order by tgname) from pg_trigger where tgrelid='private.chat_private_message_seen'::regclass and not tgisinternal;"), 'A,A');
    assert.equal(psql('select count(*) from private.chat_private_message_seen;'), '1');
    assert.throws(() => psql("insert into private.chat_private_message_seen values ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003',now());", 'postgres'), /CHAT_MAINTENANCE_HELD/);
    assert.throws(() => psql('truncate private.chat_private_message_seen;', 'postgres'), /CHAT_MAINTENANCE_HELD/);
    assert.throws(() => psql("set session_replication_role=replica; insert into private.chat_private_message_seen values ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000004',now());"), /CHAT_MAINTENANCE_HELD/);
    psql('update private.chat_maintenance_control set held=false,revision=2 where singleton;', 'postgres');
    psql("insert into private.chat_private_message_seen values ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003',now());", 'postgres');
    assert.equal(psql('select count(*) from private.chat_private_message_seen;'), '2');
    console.log('PASS: synthetic existing seen table rolls back an attachment, drains an existing writer, attaches atomically, rejects held and replica writes and truncation, and reopens.');
    console.log('Scope: local modeled table and original fence function only; no Storage fence or hosted execution.');
  } finally {
    if (id) {
      docker(['rm', '-f', id], { timeout: 45000 });
      console.log('Disposable network-disabled fixture removed.');
    }
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
