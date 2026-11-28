const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

const runner = createDockerRunner();
const context = ['--context', 'desktop-linux'];
const docker = (args, options) => runner.sync([...context, ...args], options);
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const fixture = `bmre-supported-fence-${process.pid}-${randomBytes(4).toString('hex')}`;
const database = 'bmre_supported_fence';
const startup = readFileSync('.tmp/chat-package-b-local-recovery-rehearsal/verified-harness-retry/planned-bootstrap.sh', 'utf8');
const bootstrap = readFileSync('supabase/operations/chat-maintenance-supported-bootstrap.sql', 'utf8');
const psql = (sql, actor = 'postgres', db = database) => docker([
  'exec', '-i', fixture, 'psql', '-h', '/pbr', '-U', actor, '-d', db,
  '-X', '-qAt', '-v', 'ON_ERROR_STOP=1',
], { input: sql, timeout: SQL_TIMEOUT_MS }).trim();
const service = (sql) => `set role service_role;
set request.jwt.claim.role = 'service_role';
${sql}`;
const authenticated = (sql) => `set role authenticated;
set request.jwt.claim.role = 'authenticated';
${sql}`;
const rejected = (sql, pattern) => assert.throws(
  () => psql(`\\set VERBOSITY verbose\n${sql}`),
  (error) => pattern.test(error.stderr || ''),
);

async function run() {
  let fixtureId;
  try {
    fixtureId = docker(['run', '-d', '--pull=never', '--network', 'none', '--name', fixture,
      '--user', 'postgres', '--tmpfs', '/pbr:rw,nosuid,nodev,size=512m,mode=1777', '--read-only',
      '--cpus', '1', '--memory', '768m', '--memory-swap', '768m', '--pids-limit', '128', '--no-healthcheck',
      '--entrypoint', '/bin/sh', image, '-ec', startup]).trim();
    assert.match(fixtureId, /^[a-f0-9]{64}$/);
    for (let attempt = 0; ; attempt += 1) {
      try {
        assert.equal(psql('select 1;', 'supabase_admin', 'postgres'), '1');
        break;
      } catch (error) {
        if (attempt >= 45) throw error;
        await delay(500);
      }
    }
    psql(`do $$ begin
      if not exists (select 1 from pg_roles where rolname='postgres') then create role postgres superuser login; end if;
      if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
      if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls nologin; end if;
    end $$;
    create database ${database} owner postgres template template0;`, 'supabase_admin', 'postgres');
    psql(`
create schema auth;
create function auth.role() returns text language sql stable as
  'select nullif(current_setting(''request.jwt.claim.role'', true), '''')';
create schema private;
create schema storage;
create table private.push_config(id integer primary key, webhook_url text not null);
create table private.push_application_config(
  id boolean primary key, app_environment text, application_id text, expo_project_id uuid
);
insert into private.push_config values
  (1,'https://xsgzxadwuxuziubglvps.supabase.co/functions/v1/push-notifications');
insert into private.push_application_config values
  (true,'staging','com.aduboffour.betweener.staging','7f38a835-2da7-419b-a20b-e1a12e021547');
create table public.messages(id bigint generated always as identity primary key, body text);
create table public.chat_conversation_summaries(id bigint generated always as identity primary key, body text);
create table storage.objects(bucket_id text not null, name text not null, primary key(bucket_id,name));
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated, service_role;
grant insert, update, delete, select on storage.objects to authenticated, service_role;
create policy fixture_storage_access on storage.objects for all to authenticated using (true) with check (true);
`, 'postgres');
    psql(bootstrap);

    psql(authenticated("insert into storage.objects values ('chat-media','open.jpg');"));
    psql(service(`select public.rpc_service_chat_storage_begin(
      '10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',
      0,'mark_viewonce_viewed','upload','chat-media',repeat('a',64),30);`));
    psql("select private.chat_maintenance_transition(0,true,'30000000-0000-4000-8000-000000000001');");
    rejected(authenticated("insert into storage.objects values ('chat-media','held.jpg');"), /CHAT_MAINTENANCE_HELD/);
    rejected("set session_replication_role=replica; insert into public.messages(body) values ('held');", /CHAT_MAINTENANCE_HELD/);
    psql('create table private.chat_private_unread_revision(id bigint primary key); select private.chat_maintenance_attach_candidate_tables(1);');
    rejected("set session_replication_role=replica; insert into private.chat_private_unread_revision values (1);", /CHAT_MAINTENANCE_HELD/);
    assert.equal(JSON.parse(psql('select private.chat_maintenance_storage_drain_state();')).active, 1);
    psql(service(`select public.rpc_service_chat_storage_finish(
      '10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',
      'succeeded',null);`));
    psql("update private.chat_maintenance_control set legacy_storage_ingress_until=clock_timestamp()-interval '1 second';");
    assert.equal(JSON.parse(psql('select private.chat_maintenance_storage_drain_state();')).ready, true);
    psql("select private.chat_maintenance_transition(1,false,'30000000-0000-4000-8000-000000000002');");

    psql(service(`select public.rpc_service_chat_storage_begin(
      '10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002',
      2,'get_signed_viewonce_url','remove','chat-media',repeat('b',64),30);`));
    psql("select private.chat_maintenance_transition(2,true,'30000000-0000-4000-8000-000000000003');");
    psql(service(`select public.rpc_service_chat_storage_finish(
      '10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002',
      'uncertain',null);`));
    psql("update private.chat_maintenance_control set legacy_storage_ingress_until=clock_timestamp()-interval '1 second';");
    rejected("select private.chat_maintenance_transition(3,false,'30000000-0000-4000-8000-000000000004');", /CHAT_MAINTENANCE_STORAGE_NOT_DRAINED/);
    psql(`select private.chat_maintenance_reconcile_storage_operation(
      '10000000-0000-4000-8000-000000000002','verified absent',repeat('c',64));`);
    psql("select private.chat_maintenance_transition(3,false,'30000000-0000-4000-8000-000000000005');");

    psql(service(`select public.rpc_service_chat_storage_begin(
      '10000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000003',
      4,'fixture','signed_read','chat-media',repeat('d',64),30);`));
    psql(service(`select public.rpc_service_chat_storage_finish(
      '10000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000003',
      'grant_issued',clock_timestamp()+interval '10 minutes');`));
    psql("select private.chat_maintenance_transition(4,true,'30000000-0000-4000-8000-000000000006');");
    psql("update private.chat_maintenance_control set legacy_storage_ingress_until=clock_timestamp()-interval '1 second';");
    assert.equal(JSON.parse(psql('select private.chat_maintenance_storage_drain_state();')).unexpiredGrants, 1);
    rejected("select private.chat_maintenance_transition(5,false,'30000000-0000-4000-8000-000000000007');", /CHAT_MAINTENANCE_STORAGE_NOT_DRAINED/);
    psql("update private.chat_maintenance_storage_operations set safe_after=clock_timestamp()-interval '1 second' where state='grant_issued';");
    psql("select private.chat_maintenance_transition(5,false,'30000000-0000-4000-8000-000000000008');");

    assert.equal(psql("select count(*) from pg_trigger where tgrelid in ('storage.objects'::regclass) and not tgisinternal;"), '0');
    console.log('PASS supported Storage RLS, ALWAYS app fence, durable admission, uncertainty and grant drain');
  } finally {
    if (fixtureId) docker(['rm', '-f', fixture]);
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
