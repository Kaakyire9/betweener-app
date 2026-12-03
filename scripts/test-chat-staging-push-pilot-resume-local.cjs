const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

// Synthetic-only PostgreSQL 17 rehearsal. The container has no network and
// does not connect to staging or production.
const migration = readFileSync(path.join(
  __dirname,
  '../supabase/migrations/20261130030337_chat_staging_push_pilot_resume.sql',
), 'utf8');
const { sync: docker } = createDockerRunner();
const name = `chat-push-pilot-resume-${randomBytes(8).toString('hex')}`;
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
const approvalOne = '33333333-3333-4333-8333-333333333333';
const approvalTwo = '44444444-4444-4444-8444-444444444444';
const approvalThree = '55555555-5555-4555-8555-555555555555';

const fixture = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema private;

create table private.chat_staging_push_pilot (
  singleton boolean primary key default true check (singleton),
  enrollment_approval_id uuid not null,
  iphone_user_id uuid not null,
  samsung_user_id uuid not null,
  opened_at timestamptz not null,
  expires_at timestamptz not null,
  delivery_approval_id uuid unique,
  delivery_approved_at timestamptz,
  delivery_expires_at timestamptz,
  held_at timestamptz
);
create table private.chat_staging_push_pilot_installations (
  platform text primary key,
  valid boolean not null,
  revoked_at timestamptz
);
create table private.chat_staging_push_pilot_events (
  event_id uuid primary key,
  budget_slot smallint not null unique,
  platform text not null,
  approved_at timestamptz not null,
  reserved_at timestamptz,
  handed_off_at timestamptz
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
  select 'token-' || platform
  from private.chat_staging_push_pilot_installations
  where platform=p_platform and valid and revoked_at is null;
$$;

insert into private.chat_staging_push_pilot values (
  true,
  '11111111-1111-4111-8111-111111111111',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  clock_timestamp() - interval '30 minutes',
  clock_timestamp() + interval '15 minutes',
  '22222222-2222-4222-8222-222222222222',
  clock_timestamp() - interval '20 minutes',
  clock_timestamp() + interval '5 minutes',
  clock_timestamp() - interval '10 minutes'
);
insert into private.chat_staging_push_pilot_installations values
  ('ios', true, null), ('android', true, null);
insert into private.chat_staging_push_pilot_events values (
  'aaaaaaaa-0000-4000-8000-000000000001', 1, 'ios', clock_timestamp(),
  clock_timestamp(), clock_timestamp()
);
`;

const resume = (approval) => `select private.chat_resume_staging_push_pilot_delivery_v1(
  '${approval}', clock_timestamp() + interval '45 minutes', clock_timestamp() + interval '30 minutes'
);`;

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

  assert.equal(psql(`select relrowsecurity::text from pg_class where oid='private.chat_staging_push_pilot_resumes'::regclass;`), 'true');
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(psql(`select has_table_privilege('${role}','private.chat_staging_push_pilot_resumes','SELECT,INSERT,UPDATE,DELETE')::text;`), 'false');
    assert.equal(psql(`select has_function_privilege('${role}','private.chat_resume_staging_push_pilot_delivery_v1(uuid,timestamptz,timestamptz)','EXECUTE')::text;`), 'false');
  }

  psql(`insert into private.chat_staging_push_pilot_events values (
    'aaaaaaaa-0000-4000-8000-000000000002', 2, 'android', clock_timestamp(), clock_timestamp(), null
  );`);
  assert.throws(() => psql(resume(approvalOne)), /CHAT_PUSH_PILOT_RESUME_DENIED/);
  psql(`delete from private.chat_staging_push_pilot_events where budget_slot=2;`);

  psql(`update private.chat_staging_push_pilot_installations set valid=false where platform='android';`);
  assert.throws(() => psql(resume(approvalOne)), /CHAT_PUSH_PILOT_RESUME_DENIED/);
  psql(`update private.chat_staging_push_pilot_installations set valid=true where platform='android';`);

  psql(resume(approvalOne));
  assert.deepEqual(JSON.parse(psql(`select json_build_object(
    'held', held_at is not null,
    'approval', delivery_approval_id,
    'events', (select count(*) from private.chat_staging_push_pilot_events),
    'audit', (select count(*) from private.chat_staging_push_pilot_resumes),
    'priorEvents', (select prior_event_count from private.chat_staging_push_pilot_resumes)
  ) from private.chat_staging_push_pilot where singleton;`)), {
    held: false,
    approval: approvalOne,
    events: 1,
    audit: 1,
    priorEvents: 1,
  });
  assert.throws(() => psql(resume(approvalTwo)), /CHAT_PUSH_PILOT_RESUME_DENIED/);

  psql(`update private.chat_staging_push_pilot set held_at=clock_timestamp();
    insert into private.chat_staging_push_pilot_events
    select gen_random_uuid(), slot, case when slot % 2=0 then 'android' else 'ios' end,
      clock_timestamp(), null, null
    from generate_series(2,5) slot;`);
  psql(resume(approvalTwo));
  assert.equal(psql(`select count(*) from private.chat_staging_push_pilot_resumes;`), '2');
  assert.equal(psql(`select previous_delivery_approval_id::text from private.chat_staging_push_pilot_resumes where resume_approval_id='${approvalTwo}';`), approvalOne);

  psql(`update private.chat_staging_push_pilot set held_at=clock_timestamp();
    insert into private.chat_staging_push_pilot_events values (
      'aaaaaaaa-0000-4000-8000-000000000006', 6, 'android', clock_timestamp(), null, null
    );`);
  assert.throws(() => psql(resume(approvalThree)), /CHAT_PUSH_PILOT_RESUME_DENIED/);
  assert.equal(psql(`select count(*) from private.chat_staging_push_pilot_resumes;`), '2');
  assert.equal(psql(`select count(*) from private.chat_staging_push_pilot_events;`), '6');

  console.log('chat staging push pilot resume: 15/15 checks passed');
} finally {
  if (id) command(['rm', '-f', id], { timeout: 30_000 });
}
