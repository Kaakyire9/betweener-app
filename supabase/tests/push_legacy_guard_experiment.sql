-- Local experiment only, not a migration or a deployable compatibility solution.
-- Run after push_mixed_version_local_fixture.sql on its disposable database.
\set ON_ERROR_STOP on
do $$ begin
  if current_setting('data_directory') <> 'C:/Projects/betweener-app/.tmp/push-transition-fixture-20261125/data'
     or current_user <> 'fixture_admin' then
    raise exception 'refusing to run outside the designated disposable fixture';
  end if;
end $$;

create or replace function public.upsert_push_token(
  p_user_id uuid, p_token text, p_platform text, p_device_id text, p_app_version text
) returns void language plpgsql security definer set search_path = pg_catalog as $$
begin
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  -- Existing unbound rows only. Never insert or assign verified provenance.
  update public.push_tokens t
  set platform = p_platform, device_id = p_device_id, app_version = p_app_version,
      last_seen_at = statement_timestamp(), updated_at = statement_timestamp()
  where t.token = p_token and t.user_id = auth.uid()
    and t.provenance_status = 'quarantined'
    and t.installation_id is null and t.auth_session_id is null;
  if not found then
    raise exception 'legacy_token_not_eligible' using errcode = '42501';
  end if;
end $$;
revoke all on function public.upsert_push_token(uuid,text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.upsert_push_token(uuid,text,text,text,text) to authenticated;

set role authenticated;
select set_config('request.jwt.claim.sub', 'f0a90000-0000-4000-8000-000000000002', false);
select public.upsert_push_token('f0a90000-0000-4000-8000-000000000002', 'ExpoPushToken[synthetic_legacy]', 'ios', 'legacy-device', '1.1.1');
do $$ begin
  begin
    perform public.upsert_push_token('f0a90000-0000-4000-8000-000000000002', 'ExpoPushToken[synthetic_unknown_issuer]', 'ios', 'x', '1.1.1');
    raise exception 'other owner v2 row unexpectedly writable';
  exception when insufficient_privilege then null; end;
  begin
    perform public.upsert_push_token('f0a90000-0000-4000-8000-000000000002', 'ExpoPushToken[synthetic_new_legacy]', 'ios', 'x', '1.1.1');
    raise exception 'new legacy token unexpectedly writable';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS: another user v2 row and a new legacy token were rejected';
end $$;
select set_config('request.jwt.claim.sub', 'f0a90000-0000-4000-8000-000000000001', false);
do $$ begin
  begin
    perform public.upsert_push_token('f0a90000-0000-4000-8000-000000000001', 'ExpoPushToken[synthetic_unknown_issuer]', 'ios', 'x', '1.1.1');
    raise exception 'same owner v2 row unexpectedly writable';
  exception when insufficient_privilege then null; end;
  begin
    perform public.upsert_push_token('f0a90000-0000-4000-8000-000000000001', 'ExpoPushToken[synthetic_legacy]', 'ios', 'x', '1.1.1');
    raise exception 'other owner legacy row unexpectedly writable';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS: same owner v2 row and another user legacy row were rejected';
end $$;
reset role;
set role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', false);
do $$ begin
  if not exists (select from public.rpc_service_resolve_push_destinations_v1('f0a90000-0000-4000-8000-000000000002') where decision = 'DENY') then
    raise exception 'legacy destination unexpectedly deliverable';
  end if;
  raise notice 'PASS: legacy refresh remains quarantined and delivery stays denied';
end $$;
reset role;
