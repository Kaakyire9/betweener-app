/* global __dirname */
// Synthetic-only PostgreSQL 17 rehearsal for the standalone production hotfix.
// No hosted project or application row is read or changed.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

const migration = readFileSync(path.join(
  __dirname,
  '../supabase/migrations/20261128143303_phone_verifications_production_containment.sql',
), 'utf8');
const verification = readFileSync(path.join(
  __dirname,
  '../supabase/verification/phone_verifications_production_containment.sql',
), 'utf8');
const { sync: docker } = createDockerRunner();
const name = `phone-verification-containment-${randomBytes(8).toString('hex')}`;
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
const socket = '/pbr';
const startup = `unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
export PATH="/nix/var/nix/profiles/default/bin:$PATH"
initdb -D /pbr/data -U supabase_admin --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8 >/dev/null
exec postgres -D /pbr/data -c listen_addresses= -c unix_socket_directories=/pbr -c shared_buffers=32MB`;
let id;

const command = (args, options) => docker(['--context', 'desktop-linux', ...args], options);
const psql = (sql, role = 'supabase_admin') => command([
  'exec', '-i', id, 'psql', '-h', socket, '-U', role, '-d', 'postgres',
  '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
], { input: sql, timeout: SQL_TIMEOUT_MS });
const denied = (sql, pattern) => assert.throws(() => psql(sql), pattern);

const userA = '10000000-0000-4000-8000-000000000001';
const userB = '10000000-0000-4000-8000-000000000002';

const setup = `
create role postgres login inherit bypassrls;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth authorization postgres;
grant create on schema public to postgres;
grant usage on schema public, auth to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
alter function auth.uid() owner to postgres;
grant execute on function auth.uid() to public;

set role postgres;
create table public.phone_verifications (
  id uuid primary key,
  user_id uuid,
  phone_number text not null,
  status text not null default 'pending',
  is_verified boolean not null default false,
  verified_at timestamptz,
  verification_sid text,
  request_ip inet,
  request_user_agent text,
  confidence_score integer
);
alter table public.phone_verifications enable row level security;
grant all on table public.phone_verifications to anon, authenticated, service_role;

create policy "Admins can update phone verifications" on public.phone_verifications for update to public using (true);
create policy "Admins can view all phone verifications" on public.phone_verifications for select to public using (true);
create policy "Users can insert their own phone verifications" on public.phone_verifications for insert to public with check (auth.uid() = user_id);
create policy "Users can update their own phone verifications" on public.phone_verifications for update to public using (auth.uid() = user_id);
create policy "Users can view their own phone verifications" on public.phone_verifications for select to public using (auth.uid() = user_id);
create policy phone_verifications_select_owner on public.phone_verifications for select to authenticated using (auth.uid() = user_id);

create function public.cleanup_phone_verifications_orphans() returns integer
language sql security definer set search_path=public as $$ select 0 $$;
create function public.rpc_get_phone_verification_status() returns jsonb
language sql security definer set search_path=public set row_security=off as $$
  select jsonb_build_object('verified', coalesce(bool_or(status='verified'), false))
  from public.phone_verifications where user_id=auth.uid()
$$;
create function public.rpc_link_phone_verification(p_signup_session_id text) returns boolean
language plpgsql security definer set search_path=public set row_security=off as $$
begin
  update public.phone_verifications
  set user_id=auth.uid()
  where verification_sid=p_signup_session_id and status='verified' and user_id is null;
  return found;
end $$;
grant execute on function public.cleanup_phone_verifications_orphans(),
  public.rpc_get_phone_verification_status(),
  public.rpc_link_phone_verification(text) to public, anon, authenticated, service_role;
reset role;
`;

const asRole = (role, userId, statement) => `begin;
set local role ${role};
select set_config('request.jwt.claim.sub','${userId ?? ''}',true);
${statement}
rollback;`;
const asRoleCommit = (role, userId, statement) => `begin;
set local role ${role};
select set_config('request.jwt.claim.sub','${userId ?? ''}',true);
${statement}
commit;`;

async function main() {
  try {
    id = command([
      'run', '-d', '--pull=never', '--network=none', '--name', name,
      '--cpus=1', '--memory=512m', '--pids-limit=100', '--read-only', '--no-healthcheck',
      '--tmpfs', '/pbr:rw,nosuid,nodev,size=512m,mode=1777', '--user', 'postgres',
      '--entrypoint', '/bin/sh', image, '-ec', startup,
    ], { timeout: 45_000 }).trim();
    assert.match(id, /^[a-f0-9]{64}$/);
    assert.equal(JSON.parse(command(['inspect', '--format', '{{json .HostConfig.NetworkMode}}', id])), 'none');
    command(['exec', id, '/bin/sh', '-ec',
      'export PATH="/nix/var/nix/profiles/default/bin:$PATH"; for i in $(seq 1 90); do pg_isready -h /pbr -U supabase_admin -d postgres >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1'],
    { timeout: 100_000 });

    psql(setup);
    psql('set role postgres; create policy unexpected_fixture_policy on public.phone_verifications for select to authenticated using (true);');
    assert.throws(() => psql(migration, 'postgres'), /PHONE_VERIFICATIONS_POLICY_DRIFT/);
    psql('set role postgres; drop policy unexpected_fixture_policy on public.phone_verifications;');
    psql(migration, 'postgres');

    assert.equal(psql("select count(*) from pg_policies where schemaname='public' and tablename='phone_verifications';").trim(), '1');
    assert.equal(psql("select policyname||':'||cmd||':'||array_to_string(roles,',') from pg_policies where schemaname='public' and tablename='phone_verifications';").trim(), 'phone_verifications_select_owner:SELECT:authenticated');
    assert.equal(psql("select has_table_privilege('anon','public.phone_verifications','select,insert,update,delete,truncate');").trim(), 'f');
    assert.equal(psql("select has_table_privilege('authenticated','public.phone_verifications','insert,update,delete,truncate');").trim(), 'f');
    assert.equal(psql("select has_column_privilege('authenticated','public.phone_verifications','phone_number','select') and not has_column_privilege('authenticated','public.phone_verifications','verification_sid','select');").trim(), 't');
    assert.equal(psql("select has_table_privilege('service_role','public.phone_verifications','select,insert,update,delete,truncate');").trim(), 't');

    assert.equal(psql(asRoleCommit('service_role', null, `
      insert into public.phone_verifications(id,user_id,phone_number,status,verification_sid,request_ip,request_user_agent)
      values ('20000000-0000-4000-8000-000000000001','${userA}','+15550000001','pending','sid-a','192.0.2.1','synthetic');
      insert into public.phone_verifications(id,user_id,phone_number,status,verification_sid)
      values ('20000000-0000-4000-8000-000000000002','${userB}','+15550000002','verified','sid-b');
      update public.phone_verifications set status='verified',is_verified=true,verified_at=now()
      where id='20000000-0000-4000-8000-000000000001';
      select count(*) from public.phone_verifications where status='verified';
    `)).trim().split(/\r?\n/).at(-1), '2');

    const ownerRead = psql(asRole('authenticated', userA, `
      select user_id||'|'||phone_number||'|'||status||'|'||is_verified
      from public.phone_verifications where user_id='${userA}' and status='verified';
    `));
    assert.match(ownerRead, new RegExp(`^${userA}\\|\\+15550000001\\|verified\\|true$`, 'm'));
    assert.equal(psql(asRole('authenticated', userA,
      'select count(*) from public.phone_verifications;')).trim().split(/\r?\n/).at(-1), '1');
    denied(asRole('authenticated', userA, 'select verification_sid from public.phone_verifications;'), /permission denied/);
    denied(asRole('authenticated', userA, "update public.phone_verifications set status='pending';"), /permission denied/);
    denied(asRole('authenticated', userA, `insert into public.phone_verifications(id,user_id,phone_number) values ('20000000-0000-4000-8000-000000000003','${userA}','+15550000003');`), /permission denied/);
    denied(asRole('authenticated', userA, 'delete from public.phone_verifications;'), /permission denied/);
    denied(asRole('authenticated', userA, 'truncate public.phone_verifications;'), /permission denied/);
    denied(asRole('anon', null, 'select phone_number from public.phone_verifications;'), /permission denied/);

    assert.match(psql(asRole('authenticated', userA,
      'select public.rpc_get_phone_verification_status();')), /"verified": true/);
    assert.equal(psql(asRole('authenticated', userA,
      "select public.rpc_link_phone_verification('missing');")).trim().split(/\r?\n/).at(-1), 'f');
    denied(asRole('anon', null, 'select public.rpc_get_phone_verification_status();'), /permission denied/);
    denied(asRole('anon', null, "select public.rpc_link_phone_verification('sid-a');"), /permission denied/);
    denied(asRole('authenticated', userA, 'select public.cleanup_phone_verifications_orphans();'), /permission denied/);
    assert.equal(psql(asRole('service_role', null,
      'select public.cleanup_phone_verifications_orphans();')).trim().split(/\r?\n/).at(-1), '0');

    const catalogChecks = psql(verification).trim().split(/\r?\n/);
    assert.equal(catalogChecks.length, 9);
    assert.ok(catalogChecks.every((line) => line.endsWith('|t')), catalogChecks.join('\n'));

    console.log('PASS phone verification containment (27 assertions, 9 catalog post-checks)');
    console.log('fixtureNetwork: none');
  } finally {
    if (id && /^[a-f0-9]{64}$/.test(id)) {
      command(['rm', '-f', id], { timeout: 30_000 });
      console.log('fixtureStopped: true');
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
