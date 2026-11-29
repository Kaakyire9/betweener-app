/* global __dirname */
// Synthetic-only PostgreSQL 17 rehearsal for trigger-function containment.
// No hosted project or application row is read or changed.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

const tableContainment = readFileSync(path.join(
  __dirname,
  '../supabase/migrations/20261128143303_phone_verifications_production_containment.sql',
), 'utf8');
const triggerContainment = readFileSync(path.join(
  __dirname,
  '../supabase/migrations/20261128163356_phone_verification_trigger_function_containment.sql',
), 'utf8');
const verification = readFileSync(path.join(
  __dirname,
  '../supabase/verification/phone_verification_trigger_function_containment.sql',
), 'utf8');
const { sync: docker } = createDockerRunner();
const name = `phone-verification-trigger-containment-${randomBytes(8).toString('hex')}`;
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
  confidence_score integer,
  updated_at timestamptz not null default now()
);
alter table public.phone_verifications enable row level security;
grant all on table public.phone_verifications to anon, authenticated, service_role;

create policy "Admins can update phone verifications" on public.phone_verifications for update to public using (true);
create policy "Admins can view all phone verifications" on public.phone_verifications for select to public using (true);
create policy "Users can insert their own phone verifications" on public.phone_verifications for insert to public with check (auth.uid() = user_id);
create policy "Users can update their own phone verifications" on public.phone_verifications for update to public using (auth.uid() = user_id);
create policy "Users can view their own phone verifications" on public.phone_verifications for select to public using (auth.uid() = user_id);
create policy phone_verifications_select_owner on public.phone_verifications for select to authenticated using (auth.uid() = user_id);

create function public.bump_phone_verifications_updated_at() returns trigger
language plpgsql as $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
alter function public.bump_phone_verifications_updated_at() owner to postgres;

create function public.phone_verifications_set_verified_flag() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if new.status = 'verified' then
    new.is_verified = true;
    if new.verified_at is null then
      new.verified_at = now();
    end if;
  end if;
  return new;
end;
$$;
alter function public.phone_verifications_set_verified_flag() owner to postgres;

create trigger phone_verifications_set_verified_flag
before insert or update of status, verified_at on public.phone_verifications
for each row execute function public.phone_verifications_set_verified_flag();
create trigger set_timestamp_phone_verifications
before update on public.phone_verifications
for each row execute function public.bump_phone_verifications_updated_at();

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

const asRole = (role, userId, statement, commit = false) => `begin;
set local role ${role};
select set_config('request.jwt.claim.sub','${userId ?? ''}',true);
${statement}
${commit ? 'commit' : 'rollback'};`;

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
    psql(tableContainment, 'postgres');

    psql('set role postgres; alter table public.phone_verifications disable trigger set_timestamp_phone_verifications;');
    assert.throws(() => psql(triggerContainment, 'postgres'), /PHONE_VERIFICATION_TRIGGER_WIRING_DRIFT/);
    psql('set role postgres; alter table public.phone_verifications enable trigger set_timestamp_phone_verifications;');

    const before = psql(`
      select p.oid||'|'||md5(p.prosrc)||'|'||p.prosecdef
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public'
        and p.proname in ('bump_phone_verifications_updated_at','phone_verifications_set_verified_flag')
      order by p.proname;
    `).trim();
    psql(triggerContainment, 'postgres');
    const after = psql(`
      select p.oid||'|'||md5(p.prosrc)||'|'||p.prosecdef
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public'
        and p.proname in ('bump_phone_verifications_updated_at','phone_verifications_set_verified_flag')
      order by p.proname;
    `).trim();
    assert.equal(after, before);

    assert.equal(psql(asRole('service_role', null, `
      insert into public.phone_verifications(id,user_id,phone_number,status,verification_sid)
      values ('20000000-0000-4000-8000-000000000001',null,'+15550000001','verified','sid-a');
      select is_verified and verified_at is not null
      from public.phone_verifications where id='20000000-0000-4000-8000-000000000001';
    `, true)).trim().split(/\r?\n/).at(-1), 't');

    const firstUpdatedAt = psql("select updated_at from public.phone_verifications where id='20000000-0000-4000-8000-000000000001';").trim();
    assert.equal(psql(asRole('authenticated', userA,
      "select public.rpc_link_phone_verification('sid-a');", true)).trim().split(/\r?\n/).at(-1), 't');
    assert.equal(psql("select user_id::text from public.phone_verifications where id='20000000-0000-4000-8000-000000000001';").trim(), userA);
    assert.equal(psql(`select updated_at > '${firstUpdatedAt}'::timestamptz from public.phone_verifications where id='20000000-0000-4000-8000-000000000001';`).trim(), 't');

    denied(asRole('anon', null, 'select public.bump_phone_verifications_updated_at();'), /permission denied/);
    denied(asRole('authenticated', userA, 'select public.phone_verifications_set_verified_flag();'), /permission denied/);

    const catalogChecks = psql(verification).trim().split(/\r?\n/);
    assert.equal(catalogChecks.length, 8);
    assert.ok(catalogChecks.every((line) => line.endsWith('|t')), catalogChecks.join('\n'));

    console.log('PASS phone verification trigger-function containment (10 assertions, 8 catalog post-checks)');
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
