const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

// Synthetic-only PostgreSQL 17 rehearsal. The container has no network and
// does not connect to staging or production.
const migration = readFileSync(path.join(
  __dirname,
  '../supabase/migrations/20261130142510_chat_staging_canonical_push_pilot.sql',
), 'utf8');
const { sync: docker } = createDockerRunner();
const name = `chat-canonical-push-pilot-${randomBytes(8).toString('hex')}`;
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

const iphoneUser = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const androidUser = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const tokenRow = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const installation = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const message = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const event = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const fixture = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;
create schema private;
create extension if not exists pgcrypto;

create function auth.role() returns text language sql stable as $$
  select nullif(current_setting('request.jwt.claim.role', true), '');
$$;

create table public.messages (
  id uuid primary key,
  sender_id uuid not null,
  receiver_id uuid not null,
  deleted_for_all boolean not null default false
);
create table public.push_tokens (
  id uuid primary key,
  user_id uuid not null,
  token text not null,
  platform text not null,
  app_version text,
  last_seen_at timestamptz not null default clock_timestamp(),
  app_environment text,
  application_id text,
  expo_project_id uuid,
  installation_id uuid,
  provenance_status text not null,
  verified_at timestamptz,
  quarantined_at timestamptz,
  quarantine_reason text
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
  expires_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp()
);
create table private.push_notification_delivery_reservations (
  event_id uuid not null,
  canonical_delivery_key text not null,
  token_id uuid not null
);
create table private.chat_staging_push_pilot (
  singleton boolean primary key default true check (singleton),
  enrollment_approval_id uuid not null,
  iphone_user_id uuid not null,
  samsung_user_id uuid not null,
  opened_at timestamptz not null,
  expires_at timestamptz not null,
  delivery_approval_id uuid,
  delivery_approved_at timestamptz,
  delivery_expires_at timestamptz,
  held_at timestamptz
);
create table private.chat_staging_push_pilot_installations (
  platform text primary key,
  user_id uuid not null unique,
  token_row_id uuid not null unique,
  revoked_at timestamptz
);
create table private.chat_staging_push_pilot_events (
  event_id uuid primary key,
  budget_slot smallint not null unique,
  platform text not null,
  approved_at timestamptz not null,
  reserved_at timestamptz,
  handed_off_at timestamptz,
  provider_ticket_id text,
  provider_ticket_recorded_at timestamptz,
  provider_receipt_status text,
  provider_receipt_error_code text,
  provider_receipt_checked_at timestamptz
);

create function private.chat_staging_push_pilot_lock()
returns boolean language plpgsql set search_path=pg_catalog as $$
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'CHAT_PUSH_PILOT_REQUIRES_READ_COMMITTED' using errcode='25000';
  end if;
  perform 1 from private.chat_staging_push_pilot where singleton for update;
  return found;
end;
$$;
create function private.chat_staging_push_pilot_token(p_platform text)
returns text language sql set search_path=pg_catalog as $$
  select token.token
  from private.chat_staging_push_pilot_installations installation
  join public.push_tokens token on token.id=installation.token_row_id
  where installation.platform=p_platform
    and installation.revoked_at is null
    and token.provenance_status='verified'
    and token.quarantined_at is null;
$$;

insert into public.push_tokens (
  id,user_id,token,platform,app_version,app_environment,application_id,
  expo_project_id,installation_id,provenance_status,verified_at
) values (
  '${tokenRow}','${androidUser}','ExponentPushToken[synthetic-android]','android','1.2.0',
  'staging','com.aduboffour.betweener.staging',
  '7f38a835-2da7-419b-a20b-e1a12e021547','${installation}','verified',clock_timestamp()
);
insert into private.chat_staging_push_pilot values (
  true,'11111111-1111-4111-8111-111111111111','${iphoneUser}','${androidUser}',
  clock_timestamp()-interval '30 minutes',clock_timestamp()+interval '1 hour',
  '22222222-2222-4222-8222-222222222222',clock_timestamp()-interval '1 minute',
  clock_timestamp()+interval '30 minutes',null
);
insert into private.chat_staging_push_pilot_installations values
  ('android','${androidUser}','${tokenRow}',null);
insert into private.chat_staging_push_pilot_events (
  event_id,budget_slot,platform,approved_at,reserved_at,handed_off_at
) select gen_random_uuid(),slot,'android',clock_timestamp(),clock_timestamp(),clock_timestamp()
from generate_series(1,3) slot;
insert into public.messages values ('${message}','${iphoneUser}','${androidUser}',false);
insert into private.push_notification_events values (
  '${event}','unicast','${androidUser}','${iphoneUser}','message',
  jsonb_build_object('type','message','message_id','${message}','peer_user_id','${iphoneUser}'),
  'pending',null,null,clock_timestamp()+interval '10 minutes',clock_timestamp()
);
`;

const asService = (sql) => `set role service_role;
set request.jwt.claim.role='service_role';
${sql}
reset role;`;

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

  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(psql(`select has_function_privilege('${role}','private.chat_approve_staging_canonical_push_v1(uuid,text)','EXECUTE')::text;`), 'false');
  }
  for (const role of ['anon', 'authenticated']) {
    for (const signature of [
      'public.rpc_service_validate_chat_staging_canonical_push_v1(uuid)',
      'public.rpc_service_get_chat_staging_canonical_push_token_v1(uuid,uuid)',
      'public.rpc_service_take_chat_staging_canonical_push_v1(uuid,uuid)',
    ]) {
      assert.equal(psql(`select has_function_privilege('${role}','${signature}','EXECUTE')::text;`), 'false');
      assert.equal(psql(`select has_function_privilege('service_role','${signature}','EXECUTE')::text;`), 'true');
    }
  }

  psql(`select private.chat_approve_staging_canonical_push_v1('${event}','android');`);
  assert.deepEqual(JSON.parse(psql(`select json_build_object(
    'slot',budget_slot,'kind',event_kind,'message',canonical_message_id,
    'recipient',canonical_recipient_user_id,'sender',canonical_sender_user_id
  ) from private.chat_staging_push_pilot_events where event_id='${event}';`)), {
    slot: 4,
    kind: 'canonical_message',
    message,
    recipient: androidUser,
    sender: iphoneUser,
  });
  assert.equal(psql(asService(`select public.rpc_service_validate_chat_staging_canonical_push_v1('${event}')::text;`)), 'true');

  psql(`update private.push_notification_events set status='processing',claimed_at=clock_timestamp() where id='${event}';`);
  const token = JSON.parse(psql(asService(`select public.rpc_service_get_chat_staging_canonical_push_token_v1('${event}','${androidUser}')::text;`)));
  assert.equal(token.id, tokenRow);
  assert.equal(token.token, 'ExponentPushToken[synthetic-android]');
  assert.equal(psql(asService(`select public.rpc_service_get_chat_staging_canonical_push_token_v1('${event}','${iphoneUser}') is null;`)), 't');

  psql(`insert into private.push_notification_delivery_reservations values ('${event}','event:${event}','${tokenRow}');`);
  assert.equal(psql(asService(`select public.rpc_service_take_chat_staging_canonical_push_v1('${event}','${androidUser}');`)), 'ExponentPushToken[synthetic-android]');
  assert.equal(psql(asService(`select public.rpc_service_take_chat_staging_canonical_push_v1('${event}','${androidUser}') is null;`)), 't');
  assert.equal(psql(`select (reserved_at is not null and handed_off_at is not null)::text from private.chat_staging_push_pilot_events where event_id='${event}';`), 'true');

  const rejectedEvent = '99999999-9999-4999-8999-999999999999';
  psql(`insert into private.push_notification_events values (
    '${rejectedEvent}','unicast','${iphoneUser}','${androidUser}','message',
    jsonb_build_object('type','message','message_id','${message}','peer_user_id','${androidUser}'),
    'pending',null,null,clock_timestamp()+interval '10 minutes',clock_timestamp()
  );`);
  assert.throws(
    () => psql(`select private.chat_approve_staging_canonical_push_v1('${rejectedEvent}','android');`),
    /CHAT_PUSH_PILOT_CANONICAL_EVENT_DENIED/,
  );

  const heldEvent = '88888888-8888-4888-8888-888888888888';
  psql(`update private.chat_staging_push_pilot set held_at=clock_timestamp();
    insert into public.messages values ('77777777-7777-4777-8777-777777777777','${iphoneUser}','${androidUser}',false);
    insert into private.push_notification_events values (
      '${heldEvent}','unicast','${androidUser}','${iphoneUser}','message',
      jsonb_build_object('type','message','message_id','77777777-7777-4777-8777-777777777777','peer_user_id','${iphoneUser}'),
      'pending',null,null,clock_timestamp()+interval '10 minutes',clock_timestamp()
    );`);
  assert.throws(
    () => psql(`select private.chat_approve_staging_canonical_push_v1('${heldEvent}','android');`),
    /CHAT_PUSH_PILOT_DELIVERY_DENIED/,
  );

  console.log('chat staging canonical push pilot: 24/24 checks passed');
} finally {
  if (id) command(['rm', '-f', id], { timeout: 30_000 });
}
