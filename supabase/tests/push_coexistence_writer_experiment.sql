-- Synthetic local experiment ONLY: not a migration and not a delivery solution.
-- Requires the previously created PG16 push-transition fixture and authority schema.
\set ON_ERROR_STOP on
do $$ begin
  if current_setting('data_directory') <> 'C:/Projects/betweener-app/.tmp/push-transition-fixture-20261125/data'
    or current_user <> 'fixture_admin' then
    raise exception 'refusing to run outside the designated disposable fixture';
  end if;
end $$;

-- This deliberately changes the disposable fixture's legacy RPC after hardening.
-- It does not satisfy the hardening migration's legacy-cutover preflight.
create or replace function public.upsert_push_token(
  p_user_id uuid, p_token text, p_platform text, p_device_id text, p_app_version text
) returns void language plpgsql security definer set search_path = pg_catalog as $$
declare v_id uuid;
begin
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if p_platform is null or p_platform not in ('ios', 'android') or p_token is null
     or char_length(p_token) > 512
     or p_token !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$' then
    raise exception 'legacy_input_invalid' using errcode = '22023';
  end if;
  insert into public.push_tokens as t (
    user_id, token, platform, device_id, app_version, last_seen_at, updated_at,
    provenance_status, quarantined_at, quarantine_reason
  ) values (
    auth.uid(), p_token, p_platform, p_device_id, p_app_version, statement_timestamp(), statement_timestamp(),
    'quarantined', statement_timestamp(), 'LEGACY_UNTRUSTED_EXPERIMENT'
  ) on conflict(token) do update set
    platform = excluded.platform, device_id = excluded.device_id, app_version = excluded.app_version,
    last_seen_at = statement_timestamp(), updated_at = statement_timestamp()
  where t.user_id = auth.uid() and t.provenance_status = 'quarantined'
    and t.installation_id is null and t.auth_session_id is null
    and t.app_environment is null and t.application_id is null and t.expo_project_id is null
    and t.quarantine_reason is distinct from 'PUSH_TOKEN_SHARED_ACROSS_ENVIRONMENTS'
  returning t.id into v_id;
  if v_id is null then
    raise exception 'legacy_token_not_eligible' using errcode = '42501';
  end if;
end $$;
revoke all on function public.upsert_push_token(uuid,text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.upsert_push_token(uuid,text,text,text,text) to authenticated;
