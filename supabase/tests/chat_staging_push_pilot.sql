-- Run after the synthetic seed and pilot migration. Test with real PostgreSQL roles and RPCs.
set local search_path = public, extensions, pg_catalog;
select no_plan();

select $open$select private.chat_open_staging_push_pilot_v1(%L, %L, %L, clock_timestamp() + interval '45 minutes')$open$
    as open_sql,
  $enroll$select private.chat_enroll_staging_push_pilot_v1(%L, %L, %L, %L, %L)$enroll$ as enroll_sql,
  $approve$select private.chat_approve_staging_push_pilot_delivery_v1(%L, clock_timestamp() + interval '30 minutes')$approve$
    as approve_sql,
  $event$select private.chat_approve_staging_push_pilot_event_v1(%L, %L)$event$ as event_sql
\gset

select ok(
  not has_function_privilege('anon', 'public.rpc_service_reserve_chat_staging_push_v1(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.rpc_service_reserve_chat_staging_push_v1(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.rpc_service_take_chat_staging_push_v1(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.rpc_service_take_chat_staging_push_v1(uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.rpc_service_reserve_chat_staging_push_v1(uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.rpc_service_take_chat_staging_push_v1(uuid)', 'EXECUTE'),
  'only the service role can execute the worker reservation and handoff RPCs'
);
select is(
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'private' and c.relname in ('chat_staging_push_pilot',
      'chat_staging_push_pilot_installations', 'chat_staging_push_pilot_events')
      and c.relrowsecurity
      and not has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
      and not has_table_privilege('service_role', c.oid, 'SELECT,INSERT,UPDATE,DELETE')),
  3::bigint,
  'worker and clients have no direct access to pilot authorization or budget records'
);
select is(
  (select count(*) from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname in (
      'chat_open_staging_push_pilot_v1', 'chat_enroll_staging_push_pilot_v1',
      'chat_approve_staging_push_pilot_event_v1', 'chat_approve_staging_push_pilot_delivery_v1',
      'chat_revoke_staging_push_pilot_installation_v1', 'chat_hold_staging_push_pilot_v1'
    ) and not has_function_privilege('anon', p.oid, 'EXECUTE')
      and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
      and not has_function_privilege('service_role', p.oid, 'EXECUTE')),
  6::bigint,
  'operator authorization, enrollment, event approval, revocation and hold are inaccessible to clients and workers'
);
set local role service_role;
set local request.jwt.claim.role = 'service_role';
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(public.rpc_service_reserve_chat_staging_push_v1(:'event_one'), false,
  'the worker cannot reserve while the pilot is unconfigured');
select is(public.rpc_service_take_chat_staging_push_v1(:'event_one'), null::text,
  'the worker cannot obtain a token while the pilot is unconfigured');
reset role;

savepoint wrong_environment;
update private.push_application_config set app_environment = 'production',
  application_id = 'com.aduboffour.betweener',
  expo_project_id = '7de6cdc4-8616-446f-99de-82764af3a7e6' where id;
select throws_ok(format(:'open_sql', :'enrollment_approval', :'iphone_user', :'samsung_user'),
  '42501', null, 'a production backend tuple cannot open a staging pilot');
rollback to savepoint wrong_environment;
savepoint wrong_route;
update private.push_config set webhook_url = 'https://push-fixture.example.invalid/functions/v1/push-notifications'
where id = 1;
select throws_ok(format(:'open_sql', :'enrollment_approval', :'iphone_user', :'samsung_user'),
  '42501', null, 'the staging app tuple does not authorize a different backend worker route');
rollback to savepoint wrong_route;
select throws_ok(format(:'open_sql', :'enrollment_approval', :'iphone_user', :'iphone_user'),
  '22023', null, 'the two slots require separately approved synthetic owners');
select lives_ok(format(:'open_sql', :'enrollment_approval', :'iphone_user', :'samsung_user'),
  'the verified staging tuple can open an owner-approved enrollment window');

select throws_ok(format(:'enroll_sql', 'ios', :'other_user', :'other_session', :'other_installation', :'other_hash'),
  '42501', null, 'a valid staging registration cannot take another approved owner slot');
select throws_ok(format(:'enroll_sql', 'ios', :'iphone_user', :'renewed_session', :'iphone_installation', :'iphone_hash'),
  '42501', null, 'a live session of the same account cannot enroll another session binding');
select throws_ok(format(:'enroll_sql', 'ios', :'iphone_user', :'iphone_session', :'samsung_installation', :'samsung_hash'),
  '42501', null, 'another platform or installation cannot be substituted for the exact binding');
select throws_ok(format(:'enroll_sql', 'ios', :'iphone_user', :'iphone_session', :'iphone_installation', :'mismatched_hash'),
  '42501', null, 'a different opaque token fingerprint cannot enroll');
select throws_ok(format(:'enroll_sql', 'ios', :'iphone_user', :'iphone_session', :'iphone_installation', :'other_hash'),
  '42501', null, 'the valid token of an unenrolled staging installation cannot be substituted');
savepoint quarantined_token;
update public.push_tokens set provenance_status = 'quarantined', quarantined_at = now()
where token = :'iphone_token';
select throws_ok(format(:'enroll_sql', 'ios', :'iphone_user', :'iphone_session', :'iphone_installation', :'iphone_hash'),
  '42501', null, 'a quarantined matching token is ineligible for enrollment');
rollback to savepoint quarantined_token;

select lives_ok(format(:'enroll_sql', 'ios', :'iphone_user', :'iphone_session', :'iphone_installation', :'iphone_hash'),
  'signed-device evidence can authorize the exact iPhone registration');
select throws_ok(format(:'approve_sql', :'delivery_approval'), '42501', null,
  'delivery cannot be approved with only one enrolled installation');
select lives_ok(format(:'enroll_sql', 'android', :'samsung_user', :'samsung_session', :'samsung_installation', :'samsung_hash'),
  'signed-device evidence can authorize the exact Samsung registration');
select throws_ok(format(:'enroll_sql', 'android', :'samsung_user', :'samsung_session', :'samsung_installation', :'samsung_hash'),
  '23505', null, 'a previously enrolled slot cannot be replaced through repeated enrollment');

set local role service_role;
set local request.jwt.claim.role = 'service_role';
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(public.rpc_service_reserve_chat_staging_push_v1(:'event_one'), false,
  'successful two-device enrollment does not authorize any send');
reset role;
select throws_ok(format(:'approve_sql', :'enrollment_approval'), '42501', null,
  'delivery requires a separate owner approval identifier');
select lives_ok(format(:'approve_sql', :'delivery_approval'), 'the separate owner delivery approval opens the budget');

set local role service_role;
set local request.jwt.claim.role = 'service_role';
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(public.rpc_service_reserve_chat_staging_push_v1(:'event_seven'), false,
  'an unapproved event cannot reserve budget even with an approved delivery window');
select is(public.rpc_service_take_chat_staging_push_v1(:'event_seven'), null::text,
  'an unapproved event cannot hand off a destination');
reset role;

select lives_ok(format(:'event_sql', :'event_one', 'ios'), 'event one has a single approved iPhone destination');
select throws_ok(format(:'event_sql', :'event_one', 'android'), '23505', null,
  'an approved event cannot be reassigned to the other destination');
select lives_ok(format(:'event_sql', :'event_two', 'android'), 'event two has a single approved Samsung destination');
select lives_ok(format(:'event_sql', :'event_three', 'ios'), 'event three is reserved for the rotation test');
select lives_ok(format(:'event_sql', :'event_four', 'android'), 'event four is reserved for the logout test');
select lives_ok(format(:'event_sql', :'event_five', 'ios'), 'event five is reserved for the expiry test');
select lives_ok(format(:'event_sql', :'event_six', 'android'), 'event six is reserved for the global hold test');
select throws_ok(format(:'event_sql', :'event_seven', 'ios'), '42501', null,
  'the sixth approved event permanently exhausts the event budget');

set local role service_role;
set local request.jwt.claim.role = 'service_role';
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(public.rpc_service_take_chat_staging_push_v1(:'event_one'), null::text,
  'handoff requires a durable successful reservation');
select is(public.rpc_service_reserve_chat_staging_push_v1(:'event_one'), true, 'the first approved event reserves once');
select is(public.rpc_service_reserve_chat_staging_push_v1(:'event_one'), false, 'a duplicate does not reserve again');
select is(public.rpc_service_take_chat_staging_push_v1(:'event_one') = :'iphone_token', true,
  'the handoff returns exactly the approved iPhone binding');
select is(public.rpc_service_take_chat_staging_push_v1(:'event_one'), null::text,
  'provider response loss or error cannot return the token for another attempt');
select is(public.rpc_service_reserve_chat_staging_push_v1(:'event_two'), true, 'the second event reserves once');
select is(public.rpc_service_take_chat_staging_push_v1(:'event_two') = :'samsung_token', true,
  'the handoff returns exactly the approved Samsung binding');
select is(public.rpc_service_reserve_chat_staging_push_v1(:'event_three'), true, 'rotation event reserves before token changes');
select is(public.rpc_service_reserve_chat_staging_push_v1(:'event_four'), true, 'logout event reserves before removal');
select is(public.rpc_service_reserve_chat_staging_push_v1(:'event_five'), true, 'expiry event reserves before session expiry');
select is(public.rpc_service_reserve_chat_staging_push_v1(:'event_six'), true, 'hold event reserves before operator hold');
reset role;

savepoint expired_delivery;
update private.chat_staging_push_pilot set delivery_expires_at = clock_timestamp() - interval '1 second' where singleton;
set local role service_role;
set local request.jwt.claim.role = 'service_role';
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select (public.rpc_service_take_chat_staging_push_v1(:'event_five') is null) as expired_delivery_denied
\gset
reset role;
rollback to savepoint expired_delivery;
select is(:'expired_delivery_denied'::boolean, true, 'an expired delivery window always withholds a reserved handoff');

savepoint expired_session;
update auth.sessions set not_after = clock_timestamp() - interval '1 second' where id = :'iphone_session';
set local role service_role;
set local request.jwt.claim.role = 'service_role';
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select (public.rpc_service_take_chat_staging_push_v1(:'event_five') is null) as expired_session_denied
\gset
reset role;
rollback to savepoint expired_session;
select is(:'expired_session_denied'::boolean, true, 'a session that expired after reservation cannot hand off');

set local role authenticated;
set local request.jwt.claim.role = 'authenticated';
select set_config('request.jwt.claim.sub', :'iphone_user', true),
  set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated', 'sub', :'iphone_user', 'session_id', :'iphone_session',
    'iss', :'stage_issuer')::text, true);
select public.upsert_push_token_v2(:'iphone_user', :'rotated_token', 'ios', :'iphone_installation',
  '1.2.0', 'staging', :'stage_app', :'stage_expo', :'iphone_installation');
select public.upsert_push_token_v2(:'iphone_user', :'iphone_token', 'ios', :'iphone_installation',
  '1.2.0', 'staging', :'stage_app', :'stage_expo', :'iphone_installation');

select set_config('request.jwt.claim.sub', :'samsung_user', true),
  set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated', 'sub', :'samsung_user', 'session_id', :'samsung_session',
    'iss', :'stage_issuer')::text, true);
delete from public.push_tokens where user_id = :'samsung_user' and installation_id = :'samsung_installation';

select set_config('request.jwt.claim.sub', :'other_user', true),
  set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated', 'sub', :'other_user', 'session_id', :'other_session',
    'iss', :'stage_issuer')::text, true);
delete from public.push_tokens where user_id = :'other_user' and installation_id = :'other_installation';
select public.upsert_push_token_v2(:'other_user', :'samsung_token', 'android', :'samsung_installation',
  '1.2.0', 'staging', :'stage_app', :'stage_expo', :'samsung_installation');
reset role;

set local role service_role;
set local request.jwt.claim.role = 'service_role';
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(public.rpc_service_take_chat_staging_push_v1(:'event_three'), null::text,
  'rotation away and back cannot resurrect the former pilot enrollment');
select is(public.rpc_service_take_chat_staging_push_v1(:'event_four'), null::text,
  'logout and account switching cannot redirect a previous account event');
reset role;
select lives_ok('select private.chat_hold_staging_push_pilot_v1()', 'operator can impose a global hold');
set local role service_role;
set local request.jwt.claim.role = 'service_role';
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(public.rpc_service_take_chat_staging_push_v1(:'event_six'), null::text,
  'global hold prevents all remaining previously reserved handoffs');
reset role;

select * from finish();
rollback;
