-- Disposable local fixture only. This creates roles and synthetic records.
-- The runner supplies the extracted legacy function and the two migrations.
\set ON_ERROR_STOP on
do $$ begin
  if current_setting('data_directory') <> 'C:/Projects/betweener-app/.tmp/push-transition-fixture-20261125/data'
     or current_user <> 'fixture_admin' then
    raise exception 'refusing to run outside the designated disposable fixture';
  end if;
end $$;

create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;
create schema private;
create schema extensions;
create extension pgcrypto with schema extensions;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$$;
create function auth.role() returns text language sql stable as $$ select auth.jwt()->>'role' $$;
grant usage on schema auth to anon, authenticated, service_role;
create table auth.users (id uuid primary key, deleted_at timestamptz, banned_until timestamptz);
create table auth.sessions (id uuid primary key, user_id uuid references auth.users(id), not_after timestamptz);
create table private.push_config (id integer primary key, webhook_url text);
insert into private.push_config values (1, 'https://jbyblhithbqwojhwlenv.supabase.co/fixture');
create table public.push_tokens (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id),
  token text not null unique, platform text, device_id text, app_version text,
  last_seen_at timestamptz, created_at timestamptz default now(), updated_at timestamptz
);
alter table public.push_tokens enable row level security;
create policy owner_select on public.push_tokens for select to authenticated using (auth.uid() = user_id);
create policy owner_insert on public.push_tokens for insert to authenticated with check (auth.uid() = user_id);
create policy owner_update on public.push_tokens for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy owner_delete on public.push_tokens for delete to authenticated using (auth.uid() = user_id);
grant all on public.push_tokens to anon, authenticated, service_role;
\i :legacy_sql
grant execute on function public.upsert_push_token(uuid,text,text,text,text) to anon, authenticated;
insert into auth.users (id) values ('f0a90000-0000-4000-8000-000000000001'), ('f0a90000-0000-4000-8000-000000000002');
insert into auth.sessions values ('f0a90000-0000-4000-8000-000000000011', 'f0a90000-0000-4000-8000-000000000001', now() + interval '1 hour');

set role authenticated;
select set_config('request.jwt.claim.sub', 'f0a90000-0000-4000-8000-000000000001', false);
select public.upsert_push_token('f0a90000-0000-4000-8000-000000000001', 'ExpoPushToken[synthetic_legacy]', 'ios', 'legacy-device', '1.1.1');
select set_config('request.jwt.claim.sub', 'f0a90000-0000-4000-8000-000000000002', false);
select public.upsert_push_token('f0a90000-0000-4000-8000-000000000002', 'ExpoPushToken[synthetic_legacy]', 'ios', 'legacy-device', '1.1.1');
reset role;
do $$ begin
  if not exists (select from public.push_tokens where token = 'ExpoPushToken[synthetic_legacy]' and user_id = 'f0a90000-0000-4000-8000-000000000002') then
    raise exception 'legacy owner-conflict reproduction failed';
  end if;
  raise notice 'PASS: legacy RPC reassigns a known token in the synthetic fixture';
end $$;

\i :migration_one
do $$ begin
  if has_function_privilege('authenticated', 'public.upsert_push_token(uuid,text,text,text,text)', 'EXECUTE') then
    raise exception 'legacy RPC should have been revoked';
  end if;
  if not exists (select from public.push_tokens where token = 'ExpoPushToken[synthetic_legacy]' and provenance_status = 'quarantined') then
    raise exception 'legacy row should have been quarantined';
  end if;
  raise notice 'PASS: first migration revokes the legacy RPC and quarantines its existing row';
end $$;
set role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', false);
do $$ begin
  if not exists (select from public.rpc_service_resolve_push_destinations_v1(null) where decision = 'DENY') then
    raise exception 'legacy destination should be denied';
  end if;
  raise notice 'PASS: existing resolver denies the quarantined legacy destination';
end $$;
reset role;

-- PG16-only translation removes MAINTAIN from a privilege-list assertion.
-- The actual PG17 migration still requires its own unmodified rehearsal.
\i :migration_two
set role authenticated;
select set_config('request.jwt.claim.sub', 'f0a90000-0000-4000-8000-000000000001', false);
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"f0a90000-0000-4000-8000-000000000001","session_id":"f0a90000-0000-4000-8000-000000000011","iss":"https://jbyblhithbqwojhwlenv.supabase.co/auth/v1"}', false);
do $$ begin
  begin
    perform public.upsert_push_token('f0a90000-0000-4000-8000-000000000001', 'ExpoPushToken[synthetic_legacy]', 'ios', 'legacy-device', '1.1.1');
    raise exception 'legacy RPC unexpectedly accessible';
  exception when insufficient_privilege then null; end;
  begin
    update public.push_tokens set platform = 'ios' where false;
    raise exception 'direct mutation unexpectedly accessible';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS: legacy RPC and direct table writes remain closed';
end $$;
select public.upsert_push_token_v2('f0a90000-0000-4000-8000-000000000001', 'ExpoPushToken[synthetic_unknown_issuer]', 'ios', 'f0a90000-0000-4000-8000-000000000021', '1.2.0', 'production', 'com.aduboffour.betweener', '7de6cdc4-8616-446f-99de-82764af3a7e6', 'f0a90000-0000-4000-8000-000000000021');
reset role;
do $$ begin
  if not exists (select from public.push_tokens where token = 'ExpoPushToken[synthetic_unknown_issuer]' and provenance_status = 'verified' and auth_session_id = 'f0a90000-0000-4000-8000-000000000011') then
    raise exception 'v2 synthetic tuple registration did not succeed';
  end if;
  raise notice 'PASS: v2 accepts a syntactically valid placeholder with a claimed tuple; issuance remains unproven';
end $$;
