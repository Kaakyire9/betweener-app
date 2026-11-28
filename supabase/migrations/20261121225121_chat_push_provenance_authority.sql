-- Apply only after both push-provenance prerequisites and a qualified legacy cutover.
-- A verified row proves database tuple and Auth session binding, not Expo token issuance.
begin;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.push_tokens'::regclass and relrowsecurity
  ) then
    raise exception 'push_tokens_rls_required';
  end if;
  if has_function_privilege('anon', 'public.upsert_push_token(uuid,text,text,text,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.upsert_push_token(uuid,text,text,text,text)', 'EXECUTE') then
    raise exception 'push_legacy_writer_cutover_required';
  end if;
end;
$$;

alter table public.push_tokens
  add column auth_session_id uuid references auth.sessions(id) on delete set null;
create index push_tokens_auth_session_idx on public.push_tokens(auth_session_id)
where auth_session_id is not null;

-- Existing rows have no trustworthy writer or session history. Preserve rows and reservations.
update public.push_tokens
set provenance_status = 'quarantined',
    verified_at = null,
    quarantined_at = statement_timestamp(),
    quarantine_reason = 'PUSH_SESSION_REBIND_REQUIRED',
    updated_at = statement_timestamp()
where provenance_status = 'verified';

alter table public.push_tokens add constraint push_tokens_verified_session_required
  check (provenance_status <> 'verified' or auth_session_id is not null);

create function private.clear_retired_push_session()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.auth_session_id := null;
  if new.provenance_status = 'verified' then
    new.provenance_status := 'quarantined';
    new.verified_at := null;
    new.quarantined_at := statement_timestamp();
    new.quarantine_reason := 'PUSH_SESSION_REBIND_REQUIRED';
    new.updated_at := statement_timestamp();
  end if;
  return new;
end;
$$;

revoke all on function private.clear_retired_push_session() from public, anon, authenticated, service_role;
create trigger push_tokens_clear_retired_session
before update of auth_session_id, user_id on public.push_tokens
for each row
when (old.user_id is distinct from new.user_id
  or (old.auth_session_id is not null and new.auth_session_id is null))
execute function private.clear_retired_push_session();

revoke all on table public.push_tokens from public, anon, authenticated;
-- Table ACL revocation alone does not remove independently granted column privileges.
do $$
declare
  v_columns text;
  v_role text;
begin
  select string_agg(quote_ident(attname), ', ' order by attnum) into v_columns
  from pg_catalog.pg_attribute
  where attrelid = 'public.push_tokens'::regclass and attnum > 0 and not attisdropped;
  execute format('revoke all (%s) on public.push_tokens from public, anon, authenticated', v_columns);

  foreach v_role in array array['anon', 'authenticated'] loop
    if has_any_column_privilege(v_role, 'public.push_tokens', 'INSERT, UPDATE, REFERENCES')
      or has_table_privilege(v_role, 'public.push_tokens', 'TRIGGER, TRUNCATE, MAINTAIN') then
      raise exception 'push_tokens_client_mutation_grant_remains';
    end if;
  end loop;
end;
$$;

-- Keep the existing filtered client logout on the same owner and session.
grant select, delete on table public.push_tokens to authenticated;
create policy push_tokens_delete_bound_session
on public.push_tokens as restrictive for delete to authenticated
using (
  user_id = (select auth.uid())
  and (auth_session_id is null or auth_session_id::text = (select auth.jwt()->>'session_id'))
);

create or replace function public.upsert_push_token_v2(
  p_user_id uuid,
  p_token text,
  p_platform text,
  p_device_id text,
  p_app_version text,
  p_app_environment text,
  p_application_id text,
  p_expo_project_id uuid,
  p_installation_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog
set row_security = off
as $$
declare
  v_actor uuid := auth.uid();
  v_session_claim text := auth.jwt()->>'session_id';
  v_session_id uuid;
  v_config private.push_application_config;
  v_expected_issuer text;
  v_token_row public.push_tokens;
  v_installation_row public.push_tokens;
  v_target_id uuid;
  v_now timestamptz := statement_timestamp();
begin
  if v_actor is null or p_user_id is distinct from v_actor or v_session_claim is null
    or v_session_claim !~ '^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$' then
    raise exception 'push_session_required' using errcode = '42501';
  end if;
  v_session_id := v_session_claim::uuid;

  select * into v_config from private.push_application_config where id;
  if v_config.id is null
    or (p_app_environment, p_application_id, p_expo_project_id)
      is distinct from (v_config.app_environment, v_config.application_id, v_config.expo_project_id) then
    raise exception 'push_application_provenance_mismatch' using errcode = '22023';
  end if;

  v_expected_issuer := case v_config.app_environment
    when 'staging' then 'https://xsgzxadwuxuziubglvps.supabase.co/auth/v1'
    when 'production' then 'https://jbyblhithbqwojhwlenv.supabase.co/auth/v1'
  end;
  if v_expected_issuer is null or auth.jwt()->>'iss' is distinct from v_expected_issuer then
    raise exception 'push_session_required' using errcode = '42501';
  end if;

  perform 1 from auth.sessions s
  join auth.users u on u.id = s.user_id
  where (s.id, s.user_id) = (v_session_id, v_actor)
    and (s.not_after is null or s.not_after > v_now)
    and u.deleted_at is null
    and (u.banned_until is null or u.banned_until <= v_now)
  for key share of s;
  if not found then
    raise exception 'push_session_required' using errcode = '42501';
  end if;

  if p_platform is null or p_platform not in ('ios', 'android') then
    raise exception 'push_platform_invalid' using errcode = '22023';
  end if;
  if p_token is null or char_length(p_token) > 512
    or p_token !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$' then
    raise exception 'push_token_invalid' using errcode = '22023';
  end if;
  if p_installation_id is null or lower(p_device_id) is distinct from p_installation_id::text then
    raise exception 'push_installation_id_required' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('push-installation:' || p_installation_id::text, 0));

  select * into v_installation_row from public.push_tokens
  where (app_environment, application_id, installation_id)
    = (v_config.app_environment, v_config.application_id, p_installation_id);
  select * into v_token_row from public.push_tokens where token = p_token;

  if v_token_row.quarantine_reason = 'PUSH_TOKEN_SHARED_ACROSS_ENVIRONMENTS'
    or v_installation_row.quarantine_reason = 'PUSH_TOKEN_SHARED_ACROSS_ENVIRONMENTS' then
    raise exception 'push_token_cross_environment_collision' using errcode = '22023';
  end if;
  if (v_token_row.id is not null and v_installation_row.id is not null
      and v_token_row.id <> v_installation_row.id)
    or (v_token_row.installation_id is not null and
      (v_token_row.installation_id, v_token_row.app_environment, v_token_row.application_id, v_token_row.expo_project_id)
      is distinct from (p_installation_id, v_config.app_environment, v_config.application_id, v_config.expo_project_id)) then
    raise exception 'push_token_ownership_conflict' using errcode = '22023';
  end if;

  v_target_id := coalesce(v_installation_row.id, v_token_row.id);
  if v_target_id is null then
    insert into public.push_tokens (
      user_id, token, platform, device_id, app_version, app_environment, application_id, expo_project_id,
      installation_id, auth_session_id, provenance_status, verified_at, last_seen_at, updated_at
    ) values (
      v_actor, p_token, p_platform, p_installation_id::text, p_app_version,
      v_config.app_environment, v_config.application_id, v_config.expo_project_id,
      p_installation_id, v_session_id, 'verified', v_now, v_now, v_now
    );
    return;
  end if;

  update public.push_tokens t
  set token = p_token,
      platform = p_platform,
      device_id = p_installation_id::text,
      app_version = p_app_version,
      app_environment = v_config.app_environment,
      application_id = v_config.application_id,
      expo_project_id = v_config.expo_project_id,
      installation_id = p_installation_id,
      auth_session_id = v_session_id,
      provenance_status = 'verified',
      verified_at = v_now,
      quarantined_at = null,
      quarantine_reason = null,
      last_seen_at = v_now,
      updated_at = v_now
  where t.id = v_target_id and t.user_id = v_actor
    and (t.auth_session_id is null or t.auth_session_id = v_session_id)
    and t.quarantine_reason is distinct from 'PUSH_TOKEN_SHARED_ACROSS_ENVIRONMENTS'
    and (t.installation_id is null or
      (t.installation_id, t.app_environment, t.application_id, t.expo_project_id)
      = (p_installation_id, v_config.app_environment, v_config.application_id, v_config.expo_project_id));
  if not found then
    raise exception 'push_token_ownership_conflict' using errcode = '22023';
  end if;
exception
  when unique_violation then
    -- A competing token claim must fail without an ownership-changing upsert.
    raise exception 'push_token_ownership_conflict' using errcode = '22023';
end;
$$;

revoke all on function public.upsert_push_token_v2(uuid,text,text,text,text,text,text,uuid,uuid)
from public, anon, authenticated, service_role;
grant execute on function public.upsert_push_token_v2(uuid,text,text,text,text,text,text,uuid,uuid) to authenticated;

commit;
