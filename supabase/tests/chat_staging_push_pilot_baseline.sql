-- Run after the synthetic seed and before applying the pilot migration.
set local search_path = public, extensions, pg_catalog;
select plan(3);

select is(
  (select count(*) from public.push_tokens where user_id in (:'iphone_user', :'samsung_user', :'other_user')
    and app_environment = 'staging' and provenance_status = 'verified' and auth_session_id is not null),
  3::bigint,
  'valid v2 registration is independent of approval for the two-device pilot'
);
select ok(to_regprocedure('public.rpc_service_reserve_chat_staging_push_v1(uuid)') is null
  and to_regprocedure('public.rpc_service_take_chat_staging_push_v1(uuid)') is null,
  'the frozen baseline has no bounded worker reservation or handoff contract');
select ok(to_regprocedure('private.chat_open_staging_push_pilot_v1(uuid,uuid,uuid,timestamp with time zone)') is null,
  'the frozen baseline has no owner-controlled pilot enrollment window');

select * from finish();
rollback;
