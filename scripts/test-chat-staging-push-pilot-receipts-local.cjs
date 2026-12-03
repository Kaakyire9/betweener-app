const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

// Synthetic-only PostgreSQL 17 rehearsal. The container has no network and
// never connects to staging, production, Expo, FCM, or APNs.
const migration = readFileSync(path.join(
  __dirname,
  '../supabase/migrations/20261130133212_chat_staging_push_pilot_receipt_observability.sql',
), 'utf8');
const { sync: docker } = createDockerRunner();
const name = `chat-push-pilot-receipts-${randomBytes(8).toString('hex')}`;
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

const eventOne = '11111111-1111-4111-8111-111111111111';
const eventTwo = '22222222-2222-4222-8222-222222222222';
const ticketOne = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ticketTwo = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const callAsService = (sql) => psql(`set role service_role; ${sql}; reset role;`);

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

  psql(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create schema private;
    create table private.chat_staging_push_pilot (
      singleton boolean primary key default true check (singleton),
      held_at timestamptz
    );
    create table private.chat_staging_push_pilot_events (
      event_id uuid primary key,
      handed_off_at timestamptz
    );
    alter table private.chat_staging_push_pilot enable row level security;
    alter table private.chat_staging_push_pilot_events enable row level security;
    revoke all on private.chat_staging_push_pilot,
      private.chat_staging_push_pilot_events from public, anon, authenticated, service_role;
    insert into private.chat_staging_push_pilot(singleton, held_at) values (true, null);
    insert into private.chat_staging_push_pilot_events(event_id, handed_off_at)
    values ('${eventOne}', clock_timestamp()), ('${eventTwo}', clock_timestamp());
  `);
  psql(migration);

  assert.equal(psql(`select count(*) from information_schema.columns
    where table_schema='private' and table_name='chat_staging_push_pilot_events'
      and column_name like 'provider_%';`), '5');
  for (const role of ['anon', 'authenticated']) {
    for (const signature of [
      'public.rpc_service_record_chat_staging_push_ticket_v1(uuid,text)',
      'public.rpc_service_get_chat_staging_push_ticket_v1(uuid)',
      'public.rpc_service_record_chat_staging_push_receipt_v1(uuid,text,text)',
    ]) {
      assert.equal(psql(`select has_function_privilege('${role}','${signature}','EXECUTE')::text;`), 'false');
    }
  }
  assert.equal(psql(`select has_table_privilege('service_role',
    'private.chat_staging_push_pilot_events','SELECT,INSERT,UPDATE,DELETE')::text;`), 'false');

  assert.equal(callAsService(`select public.rpc_service_record_chat_staging_push_ticket_v1(
    '${eventOne}', '${ticketOne}')::text`), 'true');
  assert.equal(callAsService(`select (public.rpc_service_get_chat_staging_push_ticket_v1(
    '${eventOne}') is null)::text`), 'true');
  assert.equal(callAsService(`select public.rpc_service_record_chat_staging_push_receipt_v1(
    '${eventOne}', 'provider_accepted', null)::text`), 'false');

  psql(`update private.chat_staging_push_pilot set held_at=clock_timestamp() where singleton;`);
  assert.equal(callAsService(`select public.rpc_service_get_chat_staging_push_ticket_v1(
    '${eventOne}')`), ticketOne);
  assert.equal(callAsService(`select public.rpc_service_record_chat_staging_push_receipt_v1(
    '${eventOne}', 'rejected', 'PrivateProviderDetail')::text`), 'false');
  assert.equal(callAsService(`select public.rpc_service_record_chat_staging_push_receipt_v1(
    '${eventOne}', 'provider_accepted', null)::text`), 'true');
  assert.equal(callAsService(`select (public.rpc_service_get_chat_staging_push_ticket_v1(
    '${eventOne}') is null)::text`), 'true');
  assert.equal(callAsService(`select public.rpc_service_record_chat_staging_push_receipt_v1(
    '${eventOne}', 'rejected', 'DeviceNotRegistered')::text`), 'false');

  assert.equal(callAsService(`select public.rpc_service_record_chat_staging_push_ticket_v1(
    '${eventTwo}', '${ticketTwo}')::text`), 'true');
  assert.equal(callAsService(`select public.rpc_service_record_chat_staging_push_receipt_v1(
    '${eventTwo}', 'pending', null)::text`), 'true');
  assert.equal(callAsService(`select public.rpc_service_record_chat_staging_push_receipt_v1(
    '${eventTwo}', 'rejected', 'MismatchSenderId')::text`), 'true');
  assert.deepEqual(JSON.parse(psql(`select json_build_object(
    'terminal', count(*) filter (where provider_receipt_status in ('provider_accepted','rejected')),
    'accepted', count(*) filter (where provider_receipt_status='provider_accepted'),
    'rejected', count(*) filter (where provider_receipt_status='rejected'),
    'tickets', count(provider_ticket_id)
  ) from private.chat_staging_push_pilot_events;`)), {
    terminal: 2,
    accepted: 1,
    rejected: 1,
    tickets: 2,
  });

  console.log('chat staging push pilot receipt observability: 24/24 checks passed');
} finally {
  if (id) command(['rm', '-f', id], { timeout: 30_000 });
}
