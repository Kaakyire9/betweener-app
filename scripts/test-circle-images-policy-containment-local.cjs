/* global __dirname */
// Synthetic-only PostgreSQL 17 rehearsal for circle-images Storage policies.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createDockerRunner, SQL_TIMEOUT_MS } = require('./lib/connect-test-runtime.cjs');

const migration = readFileSync(path.join(
  __dirname,
  '../supabase/migrations/20261128173114_circle_images_production_containment.sql',
), 'utf8');
const verifier = readFileSync(path.join(
  __dirname,
  '../supabase/verification/circle_images_production_containment.sql',
), 'utf8');
const { sync: docker } = createDockerRunner();
const name = `circle-images-containment-${randomBytes(8).toString('hex')}`;
const image = 'sha256:4a4ed8cb814876a1726eb389ddfe2b1c3459e998e0468f0ac6b58aef45e8ebd9';
let id;
const command = (args, options) => docker(['--context', 'desktop-linux', ...args], options);
const psql = (sql, role = 'supabase_admin') => command([
  'exec', '-i', id, 'psql', '-h', '/pbr', '-U', role, '-d', 'postgres',
  '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
], { input: sql, timeout: SQL_TIMEOUT_MS });
const denied = (sql) => assert.throws(() => psql(sql), /row-level security|permission denied/);

const owner = '10000000-0000-4000-8000-000000000001';
const member = '10000000-0000-4000-8000-000000000002';
const invitee = '10000000-0000-4000-8000-000000000003';
const outsider = '10000000-0000-4000-8000-000000000004';
const admin = '10000000-0000-4000-8000-000000000005';
const publicCircle = '20000000-0000-4000-8000-000000000001';
const privateCircle = '20000000-0000-4000-8000-000000000002';
const otherCircle = '20000000-0000-4000-8000-000000000003';

const setup = `
create role postgres login inherit bypassrls;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth authorization postgres;
create schema storage authorization postgres;
create schema extensions authorization postgres;
create extension pgcrypto with schema extensions;
grant create on schema public to postgres;
grant usage on schema public, auth, storage, extensions to anon, authenticated, service_role;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant execute on function auth.uid() to public;

set role postgres;
create table public.profiles (id uuid primary key, user_id uuid not null unique, deleted_at timestamptz);
create table public.internal_admins (user_id uuid primary key);
create table public.circles (
  id uuid primary key,
  created_by_user_id uuid,
  created_by_profile_id uuid references public.profiles(id),
  status text not null,
  archived_at timestamptz,
  visibility_scope text not null,
  visibility text not null,
  image_path text,
  image_updated_at timestamptz,
  updated_at timestamptz not null default now()
);
create table public.circle_members (
  id uuid primary key,
  circle_id uuid not null references public.circles(id),
  profile_id uuid not null references public.profiles(id),
  user_id uuid,
  status text not null
);
create table public.circle_invitations (
  id uuid primary key,
  circle_id uuid not null references public.circles(id),
  invited_profile_id uuid not null references public.profiles(id),
  status text not null,
  expires_at timestamptz not null
);
alter table public.circles enable row level security;
grant select,update on public.circles to authenticated;
grant select on public.profiles to authenticated;
create policy circles_select_owner on public.circles for select to authenticated
using (exists (
  select 1 from public.profiles creator
  where creator.id=circles.created_by_profile_id and creator.user_id=auth.uid()
));
create policy circles_update_owner on public.circles for update to authenticated
using (exists (
  select 1 from public.profiles creator
  where creator.id=circles.created_by_profile_id and creator.user_id=auth.uid()
))
with check (exists (
  select 1 from public.profiles creator
  where creator.id=circles.created_by_profile_id and creator.user_id=auth.uid()
));
create table storage.buckets (id text primary key, name text not null, public boolean not null default false);
create table storage.objects (id uuid primary key, bucket_id text not null, name text not null, owner_id text);
alter table storage.objects enable row level security;
grant select,insert,update,delete on storage.objects to authenticated;
grant all on storage.objects to service_role;

create function public.is_admin_user(p_user_id uuid default auth.uid()) returns boolean
language sql
stable security definer
set search_path=public
as $$
  select coalesce(
    exists (
      select 1
      from public.internal_admins ia
      where ia.user_id = p_user_id
    ),
    false
  );
$$;
revoke all on function public.is_admin_user(uuid) from public;
grant execute on function public.is_admin_user(uuid) to anon,authenticated,service_role;

insert into public.profiles(id,user_id) values
 ('30000000-0000-4000-8000-000000000001','${owner}'),
 ('30000000-0000-4000-8000-000000000002','${member}'),
 ('30000000-0000-4000-8000-000000000003','${invitee}'),
 ('30000000-0000-4000-8000-000000000004','${outsider}'),
 ('30000000-0000-4000-8000-000000000005','${admin}');
insert into public.internal_admins(user_id) values ('${admin}');
insert into public.circles(id,created_by_user_id,created_by_profile_id,status,visibility_scope,visibility) values
 ('${publicCircle}','${owner}','30000000-0000-4000-8000-000000000001','approved','discoverable','public'),
 ('${privateCircle}','${owner}','30000000-0000-4000-8000-000000000001','approved','invite_only','private'),
 ('${otherCircle}','${outsider}','30000000-0000-4000-8000-000000000004','approved','invite_only','private');
insert into public.circle_members(id,circle_id,profile_id,user_id,status) values
 ('40000000-0000-4000-8000-000000000001','${privateCircle}','30000000-0000-4000-8000-000000000002','${member}','active');
insert into public.circle_invitations(id,circle_id,invited_profile_id,status,expires_at) values
 ('50000000-0000-4000-8000-000000000001','${privateCircle}','30000000-0000-4000-8000-000000000003','pending',now()+interval '1 day');
insert into storage.buckets(id,name,public) values ('circle-images','circle-images',false);
insert into storage.objects(id,bucket_id,name,owner_id) values
 ('60000000-0000-4000-8000-000000000001','circle-images','${publicCircle}/cover.jpg','${owner}'),
 ('60000000-0000-4000-8000-000000000002','circle-images','${privateCircle}/cover.jpg','${owner}'),
 ('60000000-0000-4000-8000-000000000003','circle-images','${otherCircle}/cover.jpg','${outsider}');

create function public.rpc_update_circle_image(
  p_circle_id uuid,
  p_actor_profile_id uuid,
  p_image_path text
) returns public.circles
language plpgsql
security definer
set search_path=public,pg_catalog
set row_security=off
as $$
declare
  v_circle public.circles%rowtype;
  v_image_path text := nullif(btrim(coalesce(p_image_path, '')), '');
begin
  if auth.uid() is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;

  if v_image_path is null or split_part(v_image_path, '/', 1) <> p_circle_id::text then
    raise exception 'invalid_circle_image_path';
  end if;

  if not exists (
    select 1
    from public.profiles actor
    where actor.id = p_actor_profile_id
      and actor.user_id = auth.uid()
      and actor.deleted_at is null
  ) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  update public.circles circle_row
  set image_path = v_image_path,
      image_updated_at = timezone('utc'::text, now()),
      updated_at = timezone('utc'::text, now())
  where circle_row.id = p_circle_id
    and (
      circle_row.created_by_profile_id = p_actor_profile_id
      or public.is_admin_user(auth.uid())
    )
  returning circle_row.* into v_circle;

  if v_circle.id is null then
    raise exception 'circle_creator_required' using errcode = '42501';
  end if;

  return v_circle;
end;
$$;
revoke all on function public.rpc_update_circle_image(uuid,uuid,text) from public;
grant execute on function public.rpc_update_circle_image(uuid,uuid,text)
to anon,authenticated,service_role;

create policy "circle images delete" on storage.objects for delete to authenticated using (bucket_id='circle-images');
create policy "circle images read" on storage.objects for select to authenticated using (bucket_id='circle-images');
create policy "circle images update" on storage.objects for update to authenticated using (bucket_id='circle-images');
create policy "circle images upload" on storage.objects for insert to authenticated with check (bucket_id='circle-images');
reset role;
`;

const asUser = (userId, sql, commit = false) => `begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','${userId}',true);
${sql}
${commit ? 'commit' : 'rollback'};`;
const finalLine = (output) => output.trim().split(/\r?\n/).at(-1);

async function main() {
  try {
    id = command([
      'run', '-d', '--pull=never', '--network=none', '--name', name,
      '--cpus=1', '--memory=512m', '--pids-limit=100', '--read-only', '--no-healthcheck',
      '--tmpfs', '/pbr:rw,nosuid,nodev,size=512m,mode=1777', '--user', 'postgres',
      '--entrypoint', '/bin/sh', image, '-ec',
      `unset PGHOST PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD PGPASSFILE
export PATH="/nix/var/nix/profiles/default/bin:$PATH"
initdb -D /pbr/data -U supabase_admin --auth-local=trust --auth-host=reject --no-sync --locale=C -E UTF8 >/dev/null
exec postgres -D /pbr/data -c listen_addresses= -c unix_socket_directories=/pbr -c shared_buffers=32MB`,
    ], { timeout: 45_000 }).trim();
    assert.match(id, /^[a-f0-9]{64}$/);
    assert.equal(JSON.parse(command(['inspect', '--format', '{{json .HostConfig.NetworkMode}}', id])), 'none');
    command(['exec', id, '/bin/sh', '-ec',
      'export PATH="/nix/var/nix/profiles/default/bin:$PATH"; for i in $(seq 1 90); do pg_isready -h /pbr -U supabase_admin -d postgres >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1'],
    { timeout: 100_000 });
    psql(setup);
    assert.equal(psql(`select md5(string_agg(concat_ws('|',policyname,roles::text,cmd,coalesce(qual,''),coalesce(with_check,'')), E'\\n' order by policyname)) from pg_policies where schemaname='storage' and tablename='objects';`).trim(), 'f7b631b435a4a4873a8220044bf2bdc9');
    psql('alter function public.rpc_update_circle_image(uuid,uuid,text) security invoker;', 'postgres');
    assert.throws(() => psql(migration, 'postgres'), /image update authority drifted/);
    assert.equal(psql("select to_regprocedure('public.can_read_circle_image_object(text)') is null;").trim(), 't');
    assert.equal(psql("select count(*) from pg_policies where schemaname='storage' and tablename='objects' and policyname like 'circle images %';").trim(), '4');
    psql('alter function public.rpc_update_circle_image(uuid,uuid,text) security definer;', 'postgres');
    psql(migration, 'postgres');
    assert.match(psql(verifier, 'postgres'), /circle_images_production_containment: PASS/);

    assert.equal(finalLine(psql(asUser(outsider, "select count(*) from storage.objects where name like '%/cover.jpg';"))), '2');
    assert.equal(finalLine(psql(asUser(member, 'select count(*) from storage.objects;'))), '2');
    assert.equal(finalLine(psql(asUser(invitee, 'select count(*) from storage.objects;'))), '2');
    assert.equal(finalLine(psql(asUser(owner, 'select count(*) from storage.objects;'))), '2');
    assert.equal(finalLine(psql(asUser(admin, 'select count(*) from storage.objects;'))), '3');

    denied(asUser(member, `insert into storage.objects(id,bucket_id,name) values ('60000000-0000-4000-8000-000000000004','circle-images','${privateCircle}/member.jpg');`, true));
    denied(asUser(invitee, `insert into storage.objects(id,bucket_id,name) values ('60000000-0000-4000-8000-000000000005','circle-images','${privateCircle}/invitee.jpg');`, true));
    denied(asUser(outsider, `insert into storage.objects(id,bucket_id,name) values ('60000000-0000-4000-8000-000000000006','circle-images','${privateCircle}/outsider.jpg');`, true));
    denied(asUser(owner, `insert into storage.objects(id,bucket_id,name) values ('60000000-0000-4000-8000-000000000007','circle-images','not-a-uuid/file.jpg');`, true));

    psql(asUser(owner, `insert into storage.objects(id,bucket_id,name,owner_id) values ('60000000-0000-4000-8000-000000000008','circle-images','${privateCircle}/owner.jpg','${owner}');`, true));
    psql(asUser(admin, `insert into storage.objects(id,bucket_id,name,owner_id) values ('60000000-0000-4000-8000-000000000009','circle-images','${privateCircle}/admin.jpg','${admin}');`, true));
    assert.equal(psql("select count(*) from storage.objects where id in ('60000000-0000-4000-8000-000000000008','60000000-0000-4000-8000-000000000009');").trim(), '2');

    denied(asUser(owner, `update storage.objects set name='${otherCircle}/stolen.jpg' where id='60000000-0000-4000-8000-000000000002';`, true));
    assert.equal(finalLine(psql(asUser(member, `
      delete from storage.objects where id='60000000-0000-4000-8000-000000000002';
      select count(*) from storage.objects where id='60000000-0000-4000-8000-000000000002';
    `))), '1');
    psql(asUser(owner, `delete from storage.objects where id='60000000-0000-4000-8000-000000000008';`, true));
    assert.equal(psql("select count(*) from storage.objects where id='60000000-0000-4000-8000-000000000008';").trim(), '0');

    psql(asUser(owner, `update public.circles set image_path='${privateCircle}/legacy-owner.jpg' where id='${privateCircle}';`, true));
    assert.equal(psql(`select image_path from public.circles where id='${privateCircle}';`).trim(), `${privateCircle}/legacy-owner.jpg`);

    assert.equal(psql("select has_function_privilege('authenticated','public.can_read_circle_image_object(text)','execute') and not has_function_privilege('anon','public.can_read_circle_image_object(text)','execute');").trim(), 't');
    assert.equal(finalLine(psql(asUser(member, `select public.can_manage_circle_image_object('${privateCircle}/spoof.jpg');`))), 'f');
    assert.equal(finalLine(psql(asUser(owner, `select public.can_manage_circle_image_object('${privateCircle}/owner.jpg');`))), 't');
    assert.equal(finalLine(psql(asUser(owner, `select (public.rpc_update_circle_image('${privateCircle}','30000000-0000-4000-8000-000000000001','${privateCircle}/rpc-owner.jpg')).image_path;`))), `${privateCircle}/rpc-owner.jpg`);
    assert.throws(() => psql(asUser(member, `select public.rpc_update_circle_image('${privateCircle}','30000000-0000-4000-8000-000000000002','${privateCircle}/rpc-member.jpg');`, true)), /circle_creator_required/);
    assert.equal(finalLine(psql(asUser(admin, `select (public.rpc_update_circle_image('${privateCircle}','30000000-0000-4000-8000-000000000005','${privateCircle}/rpc-admin.jpg')).image_path;`))), `${privateCircle}/rpc-admin.jpg`);
    console.log('PASS circle-images policy containment (27 assertions)');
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
