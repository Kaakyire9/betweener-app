const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

// Synthetic-only PostgreSQL 17 rehearsal. The container has no network and
// never connects to staging or production.
const migration = readFileSync(path.join(
  __dirname,
  '../supabase/migrations/20261201065135_chat_staging_persistent_delivery.sql',
), 'utf8');
const { sync: docker } = createDockerRunner();
const name = `chat-staging-persistent-${randomBytes(8).toString('hex')}`;
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const startup = `unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
export PATH="/nix/var/nix/profiles/default/bin:$PATH"
initdb -D /pbr/data -U supabase_admin --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8 >/dev/null
exec postgres -D /pbr/data -c listen_addresses= -c unix_socket_directories=/pbr -c shared_buffers=32MB`;
let id;
const command = (args, options) => docker(['--context', 'desktop-linux', ...args], options);
const psql = (sql) => command(
  ['exec', '-i', id, 'psql', '-h', '/pbr', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, timeout: SQL_TIMEOUT_MS },
).trim();

const sender = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const recipient = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const message = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const event = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const token = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

const fixture = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema private;
create table public.messages (
  id uuid primary key,
  sender_id uuid not null,
  receiver_id uuid not null,
  deleted_for_all boolean not null default false
);
create table public.push_tokens (
  id uuid primary key,
  user_id uuid not null,
  app_environment text,
  application_id text,
  expo_project_id uuid,
  provenance_status text not null,
  quarantined_at timestamptz
);
create table private.push_notification_events (
  id uuid primary key,
  delivery_kind text not null,
  recipient_user_id uuid,
  actor_user_id uuid,
  event_type text not null,
  data jsonb not null,
  status text not null,
  claimed_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz not null
);
create table private.push_notification_delivery_reservations (
  event_id uuid not null,
  token_id uuid not null
);
insert into public.messages values ('${message}','${sender}','${recipient}',false);
insert into public.push_tokens values (
  '${token}','${recipient}','staging','com.aduboffour.betweener.staging',
  '7f38a835-2da7-419b-a20b-e1a12e021547','verified',null
);
insert into private.push_notification_events values (
  '${event}','unicast','${recipient}','${sender}','message',
  jsonb_build_object('type','message','message_id','${message}','peer_user_id','${sender}'),
  'pending',null,null,clock_timestamp()+interval '10 minutes'
);
`;

const asRole = (role, sql) => `set role ${role}; ${sql} reset role;`;

try {
  id = command([
    'run', '-d', '--pull=never', '--network=none', '--name', name,
    '--cpus=1', '--memory=512m', '--pids-limit=100', '--read-only', '--no-healthcheck',
    '--tmpfs', '/pbr:rw,nosuid,nodev,size=512m,mode=1777', '--user', 'postgres',
    '--entrypoint', '/bin/sh', image, '-ec', startup,
  ], { timeout: 45_000 }).trim();
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if (psql('select 1;') === '1') break;
    } catch (error) {
      if (attempt === 59) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }

  psql(fixture);
  psql(migration);

  const signatures = [
    'public.rpc_service_validate_chat_staging_delivery_v1(uuid)',
    'public.rpc_service_revalidate_chat_staging_delivery_v1(uuid,uuid)',
  ];
  for (const signature of signatures) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal(psql(`select has_function_privilege('${role}','${signature}','EXECUTE')::text;`), 'false');
    }
    assert.equal(psql(`select has_function_privilege('service_role','${signature}','EXECUTE')::text;`), 'true');
  }

  const validate = `select public.rpc_service_validate_chat_staging_delivery_v1('${event}')::text;`;
  assert.equal(psql(asRole('service_role', validate)), 'true');
  assert.throws(() => psql(asRole('authenticated', validate)), /permission denied for function/);

  psql(`update public.push_tokens set application_id='com.aduboffour.betweener' where id='${token}';`);
  assert.equal(psql(asRole('service_role', validate)), 'false');
  psql(`update public.push_tokens set application_id='com.aduboffour.betweener.staging' where id='${token}';`);

  psql(`update public.messages set deleted_for_all=true where id='${message}';`);
  assert.equal(psql(asRole('service_role', validate)), 'false');
  psql(`update public.messages set deleted_for_all=false where id='${message}';`);

  psql(`insert into private.push_notification_delivery_reservations values ('${event}','${token}');`);
  assert.equal(psql(asRole('service_role', validate)), 'false');
  psql(`delete from private.push_notification_delivery_reservations where event_id='${event}';`);

  psql(`update private.push_notification_events set status='processing',claimed_at=clock_timestamp() where id='${event}';`);
  const revalidate = `select public.rpc_service_revalidate_chat_staging_delivery_v1('${event}','${recipient}')::text;`;
  assert.equal(psql(asRole('service_role', revalidate)), 'true');
  assert.equal(psql(asRole('service_role', `select public.rpc_service_revalidate_chat_staging_delivery_v1('${event}','${sender}')::text;`)), 'false');

  psql(`update public.push_tokens set quarantined_at=clock_timestamp() where id='${token}';`);
  assert.equal(psql(asRole('service_role', revalidate)), 'false');
  psql(`update public.push_tokens set quarantined_at=null where id='${token}';`);

  psql(`update private.push_notification_events set expires_at=clock_timestamp()-interval '1 second' where id='${event}';`);
  assert.equal(psql(asRole('service_role', revalidate)), 'false');

  console.log('chat staging persistent delivery: 20/20 checks passed');
} finally {
  if (id) command(['rm', '-f', id], { timeout: 30_000 });
}
