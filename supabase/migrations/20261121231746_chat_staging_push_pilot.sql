begin;

-- The singleton is created only by a database owner after a no-send approval.
-- Keep these records through the pilot so expiry, revocation, and failure do
-- not refund an event or allow another run to reuse its six slots.
create table private.chat_staging_push_pilot (
  singleton boolean primary key default true check (singleton),
  enrollment_approval_id uuid not null,
  iphone_user_id uuid not null,
  samsung_user_id uuid not null check (samsung_user_id <> iphone_user_id),
  opened_at timestamptz not null,
  expires_at timestamptz not null,
  delivery_approval_id uuid unique check (delivery_approval_id <> enrollment_approval_id),
  delivery_approved_at timestamptz,
  delivery_expires_at timestamptz,
  held_at timestamptz
);

create table private.chat_staging_push_pilot_installations (
  platform text primary key check (platform in ('ios', 'android')),
  user_id uuid not null unique,
  auth_session_id uuid not null unique,
  installation_id uuid not null unique,
  token_row_id uuid not null unique,
  token_fingerprint text not null unique check (token_fingerprint ~ '^[0-9a-f]{64}$'),
  enrolled_at timestamptz not null,
  revoked_at timestamptz
);

create table private.chat_staging_push_pilot_events (
  event_id uuid primary key,
  budget_slot smallint not null unique check (budget_slot between 1 and 6),
  platform text not null references private.chat_staging_push_pilot_installations(platform),
  approved_at timestamptz not null,
  reserved_at timestamptz,
  handed_off_at timestamptz,
  check (handed_off_at is null or reserved_at is not null)
);

alter table private.chat_staging_push_pilot enable row level security;
alter table private.chat_staging_push_pilot_installations enable row level security;
alter table private.chat_staging_push_pilot_events enable row level security;
revoke all on private.chat_staging_push_pilot, private.chat_staging_push_pilot_installations,
  private.chat_staging_push_pilot_events from public, anon, authenticated, service_role;

create function private.chat_staging_push_pilot_lock()
returns boolean
language plpgsql
set search_path = pg_catalog
as $$
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'CHAT_PUSH_PILOT_REQUIRES_READ_COMMITTED' using errcode = '25000';
  end if;
  perform 1 from private.push_application_config c cross join private.push_config routing
  where c.id and routing.id = 1
    and (c.app_environment, c.application_id, c.expo_project_id) =
      ('staging', 'com.aduboffour.betweener.staging', '7f38a835-2da7-419b-a20b-e1a12e021547'::uuid)
    and routing.webhook_url = 'https://xsgzxadwuxuziubglvps.supabase.co/functions/v1/push-notifications'
  for share of c, routing;
  if not found then return false; end if;
  perform private.chat_dr2_lock_writable_head();
  if not private.chat_dr2_ordinary_open() then return false; end if;
  perform 1 from private.chat_staging_push_pilot where singleton for update;
  return true;
end;
$$;

create function private.chat_staging_push_pilot_token(p_platform text)
returns text
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_token text;
begin
  select t.token into v_token
  from private.chat_staging_push_pilot_installations i
  join public.push_tokens t on t.id = i.token_row_id
  join auth.sessions s on (s.id, s.user_id) = (i.auth_session_id, i.user_id)
  join auth.users u on u.id = i.user_id
  where i.platform = p_platform and i.revoked_at is null
    and (t.user_id, t.auth_session_id, t.platform, t.installation_id, t.device_id)
      = (i.user_id, i.auth_session_id, i.platform, i.installation_id, i.installation_id::text)
    and (t.app_environment, t.application_id, t.expo_project_id) =
      ('staging', 'com.aduboffour.betweener.staging', '7f38a835-2da7-419b-a20b-e1a12e021547'::uuid)
    and t.provenance_status = 'verified' and t.verified_at is not null
    and t.quarantined_at is null and t.quarantine_reason is null
    and encode(extensions.digest(t.token, 'sha256'), 'hex') = i.token_fingerprint
    and (s.not_after is null or s.not_after > clock_timestamp())
    and u.deleted_at is null and (u.banned_until is null or u.banned_until <= clock_timestamp())
  -- Keep the checked identity current until the reservation/handoff commits.
  for share of t, s, u;

  -- The token row lock may have waited for a rotation that returned to the
  -- original token in one transaction. Read the retirement flag again with
  -- a fresh snapshot after acquiring those locks, and recheck time-based Auth.
  if v_token is null or not exists (
    select 1 from private.chat_staging_push_pilot_installations i
    join auth.sessions s on (s.id, s.user_id) = (i.auth_session_id, i.user_id)
    join auth.users u on u.id = i.user_id
    where i.platform = p_platform and i.revoked_at is null
      and (s.not_after is null or s.not_after > clock_timestamp())
      and u.deleted_at is null and (u.banned_until is null or u.banned_until <= clock_timestamp())
  ) then return null; end if;
  return v_token;
end;
$$;

create function private.chat_open_staging_push_pilot_v1(
  p_enrollment_approval_id uuid, p_iphone_user_id uuid, p_samsung_user_id uuid, p_expires_at timestamptz
)
returns void
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  if p_enrollment_approval_id is null or p_iphone_user_id is null or p_samsung_user_id is null
    or p_iphone_user_id = p_samsung_user_id or p_expires_at is null
    or p_expires_at <= v_now or p_expires_at > v_now + interval '24 hours' then
    raise exception 'CHAT_PUSH_PILOT_INVALID_APPROVAL' using errcode = '22023';
  end if;
  if not private.chat_staging_push_pilot_lock() then
    raise exception 'CHAT_PUSH_PILOT_HELD' using errcode = '42501';
  end if;
  insert into private.chat_staging_push_pilot (
    enrollment_approval_id, iphone_user_id, samsung_user_id, opened_at, expires_at
  ) values (p_enrollment_approval_id, p_iphone_user_id, p_samsung_user_id, v_now, p_expires_at);
end;
$$;

create function private.chat_enroll_staging_push_pilot_v1(
  p_platform text, p_user_id uuid, p_session_id uuid, p_installation_id uuid, p_token_fingerprint text
)
returns void
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_pilot private.chat_staging_push_pilot;
  v_token_row_id uuid;
begin
  if p_platform is null or p_platform not in ('ios', 'android') or p_user_id is null
    or p_session_id is null or p_installation_id is null or p_token_fingerprint is null
    or p_token_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'CHAT_PUSH_PILOT_INVALID_INSTALLATION' using errcode = '22023';
  end if;
  if not private.chat_staging_push_pilot_lock() then
    raise exception 'CHAT_PUSH_PILOT_HELD' using errcode = '42501';
  end if;
  select * into v_pilot from private.chat_staging_push_pilot where singleton;
  if not found or v_pilot.held_at is not null or v_pilot.expires_at <= clock_timestamp()
    or v_pilot.delivery_approval_id is not null
    or p_user_id is distinct from (case p_platform
      when 'ios' then v_pilot.iphone_user_id else v_pilot.samsung_user_id end) then
    raise exception 'CHAT_PUSH_PILOT_ENROLLMENT_DENIED' using errcode = '42501';
  end if;
  select t.id into v_token_row_id from public.push_tokens t
  where (t.app_environment, t.application_id, t.expo_project_id, t.installation_id) =
    ('staging', 'com.aduboffour.betweener.staging', '7f38a835-2da7-419b-a20b-e1a12e021547'::uuid, p_installation_id)
    and (t.user_id, t.auth_session_id, t.platform) = (p_user_id, p_session_id, p_platform)
  for share of t;
  if v_token_row_id is null then
    raise exception 'CHAT_PUSH_PILOT_BINDING_DENIED' using errcode = '42501';
  end if;
  insert into private.chat_staging_push_pilot_installations (
    platform, user_id, auth_session_id, installation_id, token_row_id, token_fingerprint, enrolled_at
  ) values (p_platform, p_user_id, p_session_id, p_installation_id, v_token_row_id, p_token_fingerprint, clock_timestamp());
  if private.chat_staging_push_pilot_token(p_platform) is null then
    raise exception 'CHAT_PUSH_PILOT_BINDING_DENIED' using errcode = '42501';
  end if;
end;
$$;

create function private.chat_approve_staging_push_pilot_delivery_v1(
  p_delivery_approval_id uuid, p_expires_at timestamptz
)
returns void
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_now timestamptz;
begin
  if p_delivery_approval_id is null or p_expires_at is null then
    raise exception 'CHAT_PUSH_PILOT_INVALID_APPROVAL' using errcode = '22023';
  end if;
  if not private.chat_staging_push_pilot_lock() then
    raise exception 'CHAT_PUSH_PILOT_HELD' using errcode = '42501';
  end if;
  if private.chat_staging_push_pilot_token('ios') is null
    or private.chat_staging_push_pilot_token('android') is null then
    raise exception 'CHAT_PUSH_PILOT_TWO_INSTALLATIONS_REQUIRED' using errcode = '42501';
  end if;
  v_now := clock_timestamp();
  update private.chat_staging_push_pilot set delivery_approval_id = p_delivery_approval_id,
    delivery_approved_at = v_now, delivery_expires_at = p_expires_at
  where singleton and held_at is null and delivery_approval_id is null
    and p_delivery_approval_id <> enrollment_approval_id and p_expires_at <= expires_at
    and p_expires_at > v_now and p_expires_at <= v_now + interval '1 hour';
  if not found then
    raise exception 'CHAT_PUSH_PILOT_DELIVERY_DENIED' using errcode = '42501';
  end if;
end;
$$;

create function private.chat_approve_staging_push_pilot_event_v1(p_event_id uuid, p_platform text)
returns void
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_slot integer;
begin
  if p_event_id is null or p_platform is null or p_platform not in ('ios', 'android') then
    raise exception 'CHAT_PUSH_PILOT_INVALID_EVENT' using errcode = '22023';
  end if;
  if not private.chat_staging_push_pilot_lock()
    or private.chat_staging_push_pilot_token(p_platform) is null
    or not exists (select 1 from private.chat_staging_push_pilot where singleton
      and held_at is null and delivery_expires_at > clock_timestamp()) then
    raise exception 'CHAT_PUSH_PILOT_DELIVERY_DENIED' using errcode = '42501';
  end if;
  if exists (select 1 from private.chat_staging_push_pilot_events where event_id = p_event_id) then
    raise exception 'CHAT_PUSH_PILOT_EVENT_EXISTS' using errcode = '23505';
  end if;
  select coalesce(max(budget_slot), 0) + 1 into v_slot from private.chat_staging_push_pilot_events;
  if v_slot > 6 then
    raise exception 'CHAT_PUSH_PILOT_BUDGET_EXHAUSTED' using errcode = '42501';
  end if;
  insert into private.chat_staging_push_pilot_events (event_id, budget_slot, platform, approved_at)
  values (p_event_id, v_slot, p_platform, clock_timestamp());
end;
$$;

create function private.chat_hold_staging_push_pilot_v1()
returns void
language sql
set search_path = pg_catalog
as $$
  update private.chat_staging_push_pilot set held_at = clock_timestamp()
  where singleton and held_at is null;
$$;

create function private.chat_revoke_staging_push_pilot_installation_v1(p_platform text)
returns void
language plpgsql
set search_path = pg_catalog
as $$
begin
  -- Match reservation and handoff lock order. The push token trigger does not
  -- take this lock because its caller already owns the token row lock.
  perform 1 from private.chat_staging_push_pilot where singleton for update;
  update private.chat_staging_push_pilot_installations set revoked_at = clock_timestamp()
  where platform = p_platform and revoked_at is null;
end;
$$;

create function private.chat_revoke_changed_staging_push_pilot_token()
returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if tg_op = 'UPDATE' then
    if row(old.id, old.user_id, old.auth_session_id, old.installation_id,
        old.platform, old.device_id, old.token, old.app_environment, old.application_id, old.expo_project_id,
        old.provenance_status, old.quarantined_at, old.quarantine_reason)
      is not distinct from row(new.id, new.user_id, new.auth_session_id, new.installation_id,
        new.platform, new.device_id, new.token, new.app_environment, new.application_id, new.expo_project_id,
        new.provenance_status, new.quarantined_at, new.quarantine_reason) then
      return new;
    end if;
  end if;
  update private.chat_staging_push_pilot_installations set revoked_at = clock_timestamp()
  where token_row_id = old.id and revoked_at is null;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger chat_revoke_changed_staging_push_pilot_token
after update or delete on public.push_tokens
for each row when (old.app_environment = 'staging')
execute function private.chat_revoke_changed_staging_push_pilot_token();

create function public.rpc_service_reserve_chat_staging_push_v1(p_event_id uuid)
returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'CHAT_PUSH_PILOT_SERVICE_REQUIRED' using errcode = '42501';
  end if;
  if p_event_id is null or not private.chat_staging_push_pilot_lock() then return false; end if;
  update private.chat_staging_push_pilot_events e set reserved_at = clock_timestamp()
  where e.event_id = p_event_id and e.reserved_at is null
    and private.chat_staging_push_pilot_token(e.platform) is not null
    and exists (select 1 from private.chat_staging_push_pilot where singleton
      and held_at is null and delivery_expires_at > clock_timestamp());
  return found;
end;
$$;

create function public.rpc_service_take_chat_staging_push_v1(p_event_id uuid)
returns text
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_platform text;
  v_token text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'CHAT_PUSH_PILOT_SERVICE_REQUIRED' using errcode = '42501';
  end if;
  if p_event_id is null or not private.chat_staging_push_pilot_lock() then return null; end if;
  select platform into v_platform from private.chat_staging_push_pilot_events
  where event_id = p_event_id and reserved_at is not null and handed_off_at is null;
  if not found then return null; end if;
  v_token := private.chat_staging_push_pilot_token(v_platform);
  if v_token is null or not exists (select 1 from private.chat_staging_push_pilot where singleton
    and held_at is null and delivery_expires_at > clock_timestamp()) then return null; end if;
  update private.chat_staging_push_pilot_events set handed_off_at = clock_timestamp() where event_id = p_event_id;
  return v_token;
end;
$$;

revoke all on function private.chat_staging_push_pilot_lock(), private.chat_staging_push_pilot_token(text),
  private.chat_open_staging_push_pilot_v1(uuid,uuid,uuid,timestamptz),
  private.chat_enroll_staging_push_pilot_v1(text,uuid,uuid,uuid,text),
  private.chat_approve_staging_push_pilot_delivery_v1(uuid,timestamptz),
  private.chat_approve_staging_push_pilot_event_v1(uuid,text), private.chat_hold_staging_push_pilot_v1(),
  private.chat_revoke_staging_push_pilot_installation_v1(text), private.chat_revoke_changed_staging_push_pilot_token()
from public, anon, authenticated, service_role;

revoke all on function public.rpc_service_reserve_chat_staging_push_v1(uuid),
  public.rpc_service_take_chat_staging_push_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.rpc_service_reserve_chat_staging_push_v1(uuid),
  public.rpc_service_take_chat_staging_push_v1(uuid) to service_role;

commit;
