-- Trusted operator seed representing verification before session binding in a local fixture.
\set ON_ERROR_STOP on
insert into auth.users (id, email, aud, role)
values ('f0a90000-0000-4000-8000-000000000004', 'push-fixture-old@example.invalid',
  'authenticated', 'authenticated');

insert into public.push_tokens (
  user_id, token, platform, device_id, app_version, app_environment, application_id,
  expo_project_id, installation_id, provenance_status, verified_at
) values (
  'f0a90000-0000-4000-8000-000000000004', 'ExpoPushToken[synthetic_stage_unbound]',
  'ios', 'f0a90000-0000-4000-8000-000000000024', '1.2.0', 'staging',
  'com.aduboffour.betweener.staging', '7f38a835-2da7-419b-a20b-e1a12e021547',
  'f0a90000-0000-4000-8000-000000000024', 'verified', statement_timestamp()
);
