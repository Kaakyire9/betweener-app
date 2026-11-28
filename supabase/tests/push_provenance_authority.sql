-- Synthetic users and Expo-shaped placeholders in a network-disabled PostgreSQL fixture.
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions, pg_catalog;
select no_plan();

\set first_user 'f0a90000-0000-4000-8000-000000000001'
\set second_user 'f0a90000-0000-4000-8000-000000000002'
\set old_user 'f0a90000-0000-4000-8000-000000000004'
\set first_session 'f0a90000-0000-4000-8000-000000000011'
\set second_session 'f0a90000-0000-4000-8000-000000000012'
\set expired_session 'f0a90000-0000-4000-8000-000000000013'
\set replacement_session 'f0a90000-0000-4000-8000-000000000014'
\set old_user_session 'f0a90000-0000-4000-8000-000000000015'
\set installation 'f0a90000-0000-4000-8000-000000000021'
\set other_installation 'f0a90000-0000-4000-8000-000000000022'
\set old_installation 'f0a90000-0000-4000-8000-000000000024'
\set stage_app 'com.aduboffour.betweener.staging'
\set stage_expo '7f38a835-2da7-419b-a20b-e1a12e021547'
\set stage_issuer 'https://xsgzxadwuxuziubglvps.supabase.co/auth/v1'
\set production_app 'com.aduboffour.betweener'
\set production_expo '7de6cdc4-8616-446f-99de-82764af3a7e6'
\set production_issuer 'https://jbyblhithbqwojhwlenv.supabase.co/auth/v1'
\set stage_token 'ExpoPushToken[synthetic_stage_initial]'
\set rotated_token 'ExpoPushToken[synthetic_stage_rotated]'
\set switched_token 'ExpoPushToken[synthetic_stage_new_account]'
\set production_token 'ExpoPushToken[synthetic_production_initial]'
\set old_token 'ExpoPushToken[synthetic_stage_unbound]'

select $call$select public.upsert_push_token_v2(%L, %L, 'ios', %L, '1.2.0', %L, %L, %L, %L)$call$
  as register_sql
\gset

insert into auth.users (id, email, aud, role) values
  (:'first_user', 'push-fixture-a@example.invalid', 'authenticated', 'authenticated'),
  (:'second_user', 'push-fixture-b@example.invalid', 'authenticated', 'authenticated');
insert into auth.sessions (id, user_id, created_at, updated_at, not_after) values
  (:'first_session', :'first_user', now(), now(), now() + interval '1 hour'),
  (:'second_session', :'second_user', now(), now(), now() + interval '1 hour'),
  (:'expired_session', :'first_user', now(), now(), now() - interval '1 hour'),
  (:'replacement_session', :'first_user', now(), now(), now() + interval '1 hour'),
  (:'old_user_session', :'old_user', now(), now(), now() + interval '1 hour');

insert into private.push_application_config (id, app_environment, application_id, expo_project_id)
values (true, 'staging', :'stage_app', :'stage_expo')
on conflict (id) do update
set app_environment = excluded.app_environment, application_id = excluded.application_id,
    expo_project_id = excluded.expo_project_id;

select ok(
  not has_table_privilege('authenticated', 'public.push_tokens', 'TRUNCATE')
  and not has_table_privilege('anon', 'public.push_tokens', 'TRUNCATE')
  and not has_table_privilege('authenticated', 'public.push_tokens', 'TRIGGER')
  and not has_table_privilege('anon', 'public.push_tokens', 'TRIGGER')
  and (select relrowsecurity from pg_class where oid = 'public.push_tokens'::regclass),
  'table-wide deletion and trigger installation are unavailable to client roles'
);
select is(
  (select count(*) from unnest(array[
    'user_id', 'token', 'device_id', 'app_environment', 'application_id', 'expo_project_id',
    'installation_id', 'auth_session_id', 'provenance_status', 'verified_at', 'quarantined_at', 'quarantine_reason'
  ]) as fields(name)
  where has_column_privilege('authenticated', 'public.push_tokens', name, 'INSERT')
     or has_column_privilege('authenticated', 'public.push_tokens', name, 'UPDATE')
     or has_column_privilege('anon', 'public.push_tokens', name, 'INSERT')
     or has_column_privilege('anon', 'public.push_tokens', name, 'UPDATE')),
  0::bigint,
  'client roles cannot write registration identity, provenance or quarantine columns'
);
select ok(
  has_function_privilege('authenticated', 'public.upsert_push_token_v2(uuid,text,text,text,text,text,text,uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.upsert_push_token_v2(uuid,text,text,text,text,text,text,uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.upsert_push_token(uuid,text,text,text,text)', 'EXECUTE'),
  'v2 stays authenticated and the retired legacy RPC stays closed on staging'
);
select ok(exists(select 1 from public.push_tokens
    where token = :'old_token' and auth_session_id is null
      and provenance_status = 'quarantined' and quarantined_at is not null),
  'a previously verified row without session evidence is retained but quarantined');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'old_user', true);
select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'old_user', 'session_id', :'old_user_session', 'iss', :'stage_issuer'
)::text, true);
select lives_ok(format(:'register_sql', :'old_user', :'old_token', :'old_installation',
  'staging', :'stage_app', :'stage_expo', :'old_installation'),
  'the same user can register the quarantined token with a fresh live binding');
select ok(exists(select 1 from public.push_tokens where token = :'old_token'
    and user_id = :'old_user' and auth_session_id = :'old_user_session' and provenance_status = 'verified'),
  'authorized re-registration reinstates an exact prior installation');

select set_config('request.jwt.claim.sub', :'first_user', true);
select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'first_user', 'session_id', :'first_session', 'iss', :'stage_issuer'
)::text, true);

select lives_ok(format(:'register_sql', :'first_user', :'stage_token', :'installation',
  'staging', :'stage_app', :'stage_expo', :'installation'),
  'staging v2 accepts the canonical app tuple and a live owner session');
select ok(exists(select 1 from public.push_tokens where user_id = :'first_user' and token = :'stage_token'
    and installation_id = :'installation' and auth_session_id = :'first_session' and provenance_status = 'verified'),
  'the authorized endpoint persists the exact registration binding');
select throws_ok($sql$update public.push_tokens set provenance_status = 'verified' where false$sql$,
  '42501', null, 'the table rejects client writes even before touching a row');
select throws_ok($sql$insert into public.push_tokens (app_environment) select 'staging' where false$sql$,
  '42501', null, 'the table rejects a direct insert plan even when it selects no rows');
select throws_ok(format(:'register_sql', :'second_user', :'stage_token', :'installation',
  'staging', :'stage_app', :'stage_expo', :'installation'),
  '42501', null, 'caller cannot name a different account as registration owner');
select throws_ok(format(:'register_sql', :'first_user', :'stage_token', :'installation',
  'development', :'stage_app', :'stage_expo', :'installation'),
  '22023', null, 'a declared development environment cannot register on staging');
select throws_ok(format(:'register_sql', :'first_user', :'stage_token', :'installation',
  'staging', :'production_app', :'production_expo', :'installation'),
  '22023', null, 'a mismatched application and Expo project cannot register on staging');
select throws_ok(format(:'register_sql', :'first_user', :'stage_token', :'other_installation',
  'staging', :'stage_app', :'stage_expo', :'other_installation'),
  '22023', null, 'existing token binding forbids a different installation');
select throws_ok(format(:'register_sql', :'first_user', :'stage_token', :'other_installation',
  'staging', :'stage_app', :'stage_expo', :'installation'),
  '22023', null, 'device identity and installation identity must match');

select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'first_user', 'iss', :'stage_issuer'
)::text, true);
select throws_ok(format(:'register_sql', :'first_user', :'stage_token', :'installation',
  'staging', :'stage_app', :'stage_expo', :'installation'),
  '42501', null, 'registration requires a trusted session claim');
select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'first_user', 'session_id', :'second_session', 'iss', :'stage_issuer'
)::text, true);
select throws_ok(format(:'register_sql', :'first_user', :'stage_token', :'installation',
  'staging', :'stage_app', :'stage_expo', :'installation'),
  '42501', null, 'a session bound to another account cannot register');
select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'first_user', 'session_id', :'expired_session', 'iss', :'stage_issuer'
)::text, true);
select throws_ok(format(:'register_sql', :'first_user', :'stage_token', :'installation',
  'staging', :'stage_app', :'stage_expo', :'installation'),
  '42501', null, 'an expired session cannot refresh a registration');
select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'first_user', 'session_id', :'first_session', 'iss', :'production_issuer'
)::text, true);
select throws_ok(format(:'register_sql', :'first_user', :'stage_token', :'installation',
  'staging', :'stage_app', :'stage_expo', :'installation'),
  '42501', null, 'registration requires the configured project issuer');
select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'first_user', 'session_id', :'replacement_session', 'iss', :'stage_issuer'
)::text, true);
select throws_ok(format(:'register_sql', :'first_user', :'stage_token', :'installation',
  'staging', :'stage_app', :'stage_expo', :'installation'),
  '22023', null, 'another live session cannot replace the first session binding');
with removed as (
  delete from public.push_tokens where user_id = :'first_user' and installation_id = :'installation'
    returning id
)
select is((select count(*) from removed), 0::bigint, 'another session of the same user cannot delete its binding');
select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'first_user', 'session_id', :'first_session', 'iss', :'stage_issuer'
)::text, true);

select lives_ok(format(:'register_sql', :'first_user', :'rotated_token', :'installation',
  'staging', :'stage_app', :'stage_expo', :'installation'),
  'live owner rotates its token for the original installation');
select is((select count(*) from public.push_tokens where user_id = :'first_user' and installation_id = :'installation'
    and token = :'rotated_token'), 1::bigint, 'rotation yields exactly one current registration');
select is((select count(*) from public.push_tokens where token = :'stage_token'),
  0::bigint, 'previous token is absent after rotation');

insert into public.notification_prefs (user_id, push_enabled, preview_text)
  values (:'first_user', false, true);
insert into public.notification_prefs (user_id, push_enabled, preview_text)
  values (:'first_user', false, false)
  on conflict (user_id) do update set preview_text = excluded.preview_text;
select ok(exists(select 1 from public.notification_prefs
    where user_id = :'first_user' and not push_enabled and not preview_text),
  'owner notification preference insert and upsert still work');

select set_config('request.jwt.claim.sub', :'second_user', true);
select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'second_user', 'session_id', :'second_session', 'iss', :'stage_issuer'
)::text, true);
select is((select count(*) from public.notification_prefs where user_id = :'first_user'),
  0::bigint, 'another user cannot read those preferences');
select is((select count(*) from public.push_tokens where user_id = :'first_user'),
  0::bigint, 'another user cannot read the registered installation');
select throws_ok(format(:'register_sql', :'second_user', :'switched_token', :'installation',
  'staging', :'stage_app', :'stage_expo', :'installation'),
  '22023', null, 'another user cannot replace an installation already bound to the owner');
with removed as (
  delete from public.push_tokens where user_id = :'first_user' and installation_id = :'installation'
    returning id
)
select is((select count(*) from removed), 0::bigint, 'another user cannot delete the registration');

select set_config('request.jwt.claim.sub', :'first_user', true);
select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'first_user', 'session_id', :'first_session', 'iss', :'stage_issuer'
)::text, true);
with removed as (
  delete from public.push_tokens where user_id = :'first_user' and app_environment = 'staging'
    and application_id = :'stage_app' and expo_project_id = :'stage_expo' and installation_id = :'installation'
    returning id
)
select is((select count(*) from removed), 1::bigint, 'authenticated owner can remove the exact installation on logout');

select set_config('request.jwt.claim.sub', :'second_user', true);
select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'second_user', 'session_id', :'second_session', 'iss', :'stage_issuer'
)::text, true);
select lives_ok(format(:'register_sql', :'second_user', :'switched_token', :'installation',
  'staging', :'stage_app', :'stage_expo', :'installation'),
  'after scoped logout the new authenticated user can register the same device');

reset role;
-- Model the canonical production configuration in this same isolated database.
update private.push_application_config
set app_environment = 'production', application_id = :'production_app', expo_project_id = :'production_expo'
where id;
set local role authenticated;
select throws_ok(format(:'register_sql', :'second_user', :'production_token', :'other_installation',
  'production', :'production_app', :'production_expo', :'other_installation'),
  '42501', null, 'staging issuer is denied even when the submitted app tuple matches production');
select set_config('request.jwt.claims', jsonb_build_object(
  'role', 'authenticated', 'sub', :'second_user', 'session_id', :'second_session', 'iss', :'production_issuer'
)::text, true);
select lives_ok(format(:'register_sql', :'second_user', :'production_token', :'other_installation',
  'production', :'production_app', :'production_expo', :'other_installation'),
  'v2 accepts the canonical proposed production tuple in the production-shaped fixture');
select throws_ok(format(:'register_sql', :'second_user', :'switched_token', :'installation',
  'development', :'stage_app', :'stage_expo', :'installation'),
  '22023', null, 'development app claims cannot register against the production configuration');
select throws_ok(format(:'register_sql', :'second_user', :'switched_token', :'installation',
  'production', :'production_app', :'production_expo', :'installation'),
  '22023', null, 'an existing staging binding cannot become a production destination');
-- Expo tokens are opaque. These tuple and existing-binding checks do not prove issuance by a provider.

reset role;
update public.push_tokens set user_id = :'first_user' where token = :'old_token';
select ok(exists(select 1 from public.push_tokens where token = :'old_token'
    and user_id = :'first_user' and auth_session_id is null
    and provenance_status = 'quarantined' and quarantined_at is not null),
  'trusted owner reassignment retains the row and clears its previous session authority');
delete from auth.sessions where id = :'second_session';
select ok(exists(select 1 from public.push_tokens where token = :'production_token'
    and auth_session_id is null and provenance_status = 'quarantined' and quarantined_at is not null),
  'deleting an Auth session quarantines and detaches its registration');
set local role authenticated;
select throws_ok(format(:'register_sql', :'second_user', :'production_token', :'other_installation',
  'production', :'production_app', :'production_expo', :'other_installation'),
  '42501', null, 'a deleted session cannot restore its quarantined registration');
reset role;
select * from finish();
rollback;
