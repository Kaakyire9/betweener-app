-- Include inside a disposable PostgreSQL transaction. All identities are synthetic.
\set iphone_user 'f1400000-0000-4000-8000-000000000001'
\set samsung_user 'f1400000-0000-4000-8000-000000000002'
\set other_user 'f1400000-0000-4000-8000-000000000003'
\set iphone_session 'f1400000-0000-4000-8000-000000000011'
\set samsung_session 'f1400000-0000-4000-8000-000000000012'
\set other_session 'f1400000-0000-4000-8000-000000000013'
\set renewed_session 'f1400000-0000-4000-8000-000000000014'
\set iphone_installation 'f1400000-0000-4000-8000-000000000021'
\set samsung_installation 'f1400000-0000-4000-8000-000000000022'
\set other_installation 'f1400000-0000-4000-8000-000000000023'
\set enrollment_approval 'f1400000-0000-4000-8000-000000000031'
\set delivery_approval 'f1400000-0000-4000-8000-000000000032'
\set event_one 'f1400000-0000-4000-8000-000000000041'
\set event_two 'f1400000-0000-4000-8000-000000000042'
\set event_three 'f1400000-0000-4000-8000-000000000043'
\set event_four 'f1400000-0000-4000-8000-000000000044'
\set event_five 'f1400000-0000-4000-8000-000000000045'
\set event_six 'f1400000-0000-4000-8000-000000000046'
\set event_seven 'f1400000-0000-4000-8000-000000000047'
\set stage_app 'com.aduboffour.betweener.staging'
\set stage_expo '7f38a835-2da7-419b-a20b-e1a12e021547'
\set stage_issuer 'https://xsgzxadwuxuziubglvps.supabase.co/auth/v1'
\set iphone_token 'ExpoPushToken[synthetic_m114_iphone]'
\set samsung_token 'ExpoPushToken[synthetic_m114_samsung]'
\set other_token 'ExpoPushToken[synthetic_m114_other]'
\set rotated_token 'ExpoPushToken[synthetic_m114_iphone_rotated]'
select encode(sha256(convert_to(:'iphone_token', 'UTF8')), 'hex') as iphone_hash,
  encode(sha256(convert_to(:'samsung_token', 'UTF8')), 'hex') as samsung_hash,
  encode(sha256(convert_to(:'other_token', 'UTF8')), 'hex') as other_hash,
  repeat('0', 64) as mismatched_hash
\gset

insert into auth.users (id, email, aud, role) values
  (:'iphone_user', 'm114-iphone@example.invalid', 'authenticated', 'authenticated'),
  (:'samsung_user', 'm114-samsung@example.invalid', 'authenticated', 'authenticated'),
  (:'other_user', 'm114-other@example.invalid', 'authenticated', 'authenticated');
insert into auth.sessions (id, user_id, created_at, updated_at, not_after) values
  (:'iphone_session', :'iphone_user', now(), now(), now() + interval '1 hour'),
  (:'samsung_session', :'samsung_user', now(), now(), now() + interval '1 hour'),
  (:'other_session', :'other_user', now(), now(), now() + interval '1 hour'),
  (:'renewed_session', :'iphone_user', now(), now(), now() + interval '1 hour');

insert into private.push_application_config (id, app_environment, application_id, expo_project_id)
values (true, 'staging', :'stage_app', :'stage_expo')
on conflict (id) do update
set app_environment = excluded.app_environment, application_id = excluded.application_id,
    expo_project_id = excluded.expo_project_id;
insert into private.push_config(id, webhook_url)
values (1, 'https://xsgzxadwuxuziubglvps.supabase.co/functions/v1/push-notifications')
on conflict (id) do update set webhook_url = excluded.webhook_url;

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
select set_config('request.jwt.claim.sub', :'iphone_user', true),
  set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated', 'sub', :'iphone_user', 'session_id', :'iphone_session',
    'iss', :'stage_issuer')::text, true);
select public.upsert_push_token_v2(:'iphone_user', :'iphone_token', 'ios', :'iphone_installation',
  '1.2.0', 'staging', :'stage_app', :'stage_expo', :'iphone_installation');

select set_config('request.jwt.claim.sub', :'samsung_user', true),
  set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated', 'sub', :'samsung_user', 'session_id', :'samsung_session',
    'iss', :'stage_issuer')::text, true);
select public.upsert_push_token_v2(:'samsung_user', :'samsung_token', 'android', :'samsung_installation',
  '1.2.0', 'staging', :'stage_app', :'stage_expo', :'samsung_installation');

select set_config('request.jwt.claim.sub', :'other_user', true),
  set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated', 'sub', :'other_user', 'session_id', :'other_session',
    'iss', :'stage_issuer')::text, true);
select public.upsert_push_token_v2(:'other_user', :'other_token', 'ios', :'other_installation',
  '1.2.0', 'staging', :'stage_app', :'stage_expo', :'other_installation');
reset role;
