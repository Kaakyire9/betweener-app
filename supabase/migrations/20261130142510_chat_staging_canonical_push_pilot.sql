begin;

-- Extend the existing bounded staging pilot to one exact canonical Chat
-- notification. The canonical event still uses the production worker path;
-- these columns bind its operator approval to the enrolled recipient, sender,
-- message and installation before a service-role worker can claim it.
alter table private.chat_staging_push_pilot_events
  add column event_kind text not null default 'synthetic',
  add column canonical_message_id uuid,
  add column canonical_recipient_user_id uuid,
  add column canonical_sender_user_id uuid,
  add constraint chat_staging_push_pilot_event_kind
    check (event_kind in ('synthetic', 'canonical_message')),
  add constraint chat_staging_push_pilot_canonical_shape
    check (
      (event_kind = 'synthetic'
        and canonical_message_id is null
        and canonical_recipient_user_id is null
        and canonical_sender_user_id is null)
      or
      (event_kind = 'canonical_message'
        and canonical_message_id is not null
        and canonical_recipient_user_id is not null
        and canonical_sender_user_id is not null
        and canonical_recipient_user_id <> canonical_sender_user_id)
    );

create function private.chat_approve_staging_canonical_push_v1(
  p_event_id uuid,
  p_platform text
)
returns void
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_slot integer;
  v_message_id uuid;
begin
  if p_event_id is null
    or p_platform is null
    or p_platform not in ('ios', 'android') then
    raise exception 'CHAT_PUSH_PILOT_INVALID_EVENT' using errcode = '22023';
  end if;

  if not private.chat_staging_push_pilot_lock()
    or private.chat_staging_push_pilot_token(p_platform) is null
    or not exists (
      select 1
      from private.chat_staging_push_pilot p
      where p.singleton
        and p.held_at is null
        and p.delivery_expires_at > clock_timestamp()
    ) then
    raise exception 'CHAT_PUSH_PILOT_DELIVERY_DENIED' using errcode = '42501';
  end if;

  if exists (
    select 1
    from private.chat_staging_push_pilot_events approved
    where approved.event_id = p_event_id
  ) then
    raise exception 'CHAT_PUSH_PILOT_EVENT_EXISTS' using errcode = '23505';
  end if;

  select case
    when coalesce(event.data->>'message_id', '')
      ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      then (event.data->>'message_id')::uuid
    else null
  end
  into v_message_id
  from private.push_notification_events event
  join private.chat_staging_push_pilot_installations installation
    on installation.platform = p_platform
    and installation.revoked_at is null
    and installation.user_id = event.recipient_user_id
  join private.chat_staging_push_pilot pilot on pilot.singleton
  join public.messages message
    on message.id = case
      when coalesce(event.data->>'message_id', '')
        ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        then (event.data->>'message_id')::uuid
      else null
    end
    and message.sender_id = event.actor_user_id
    and message.receiver_id = event.recipient_user_id
    and message.deleted_for_all is false
  where event.id = p_event_id
    and event.delivery_kind = 'unicast'
    and event.event_type = 'message'
    and event.status = 'pending'
    and event.claimed_at is null
    and event.completed_at is null
    and event.expires_at > clock_timestamp()
    and event.created_at >= clock_timestamp() - interval '10 minutes'
    and event.actor_user_id = case p_platform
      when 'android' then pilot.iphone_user_id
      else pilot.samsung_user_id
    end
    and event.data->>'type' = 'message'
    and event.data->>'peer_user_id' = event.actor_user_id::text
    and not exists (
      select 1
      from private.push_notification_delivery_reservations reservation
      where reservation.event_id = event.id
    )
  for share of event, installation, pilot, message;

  if v_message_id is null then
    raise exception 'CHAT_PUSH_PILOT_CANONICAL_EVENT_DENIED' using errcode = '42501';
  end if;

  select coalesce(max(approved.budget_slot), 0) + 1
  into v_slot
  from private.chat_staging_push_pilot_events approved;
  if v_slot > 6 then
    raise exception 'CHAT_PUSH_PILOT_BUDGET_EXHAUSTED' using errcode = '42501';
  end if;

  insert into private.chat_staging_push_pilot_events (
    event_id,
    budget_slot,
    platform,
    approved_at,
    event_kind,
    canonical_message_id,
    canonical_recipient_user_id,
    canonical_sender_user_id
  )
  select
    event.id,
    v_slot,
    p_platform,
    clock_timestamp(),
    'canonical_message',
    v_message_id,
    event.recipient_user_id,
    event.actor_user_id
  from private.push_notification_events event
  where event.id = p_event_id;
end;
$$;

create function public.rpc_service_validate_chat_staging_canonical_push_v1(
  p_event_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'CHAT_PUSH_PILOT_SERVICE_REQUIRED' using errcode = '42501';
  end if;
  if p_event_id is null or not private.chat_staging_push_pilot_lock() then
    return false;
  end if;

  return exists (
    select 1
    from private.chat_staging_push_pilot_events approved
    join private.chat_staging_push_pilot_installations installation
      on installation.platform = approved.platform
      and installation.revoked_at is null
      and installation.user_id = approved.canonical_recipient_user_id
    join private.chat_staging_push_pilot pilot on pilot.singleton
    join private.push_notification_events event
      on event.id = approved.event_id
      and event.recipient_user_id = approved.canonical_recipient_user_id
      and event.actor_user_id = approved.canonical_sender_user_id
    join public.messages message
      on message.id = approved.canonical_message_id
      and message.sender_id = approved.canonical_sender_user_id
      and message.receiver_id = approved.canonical_recipient_user_id
      and message.deleted_for_all is false
    where approved.event_id = p_event_id
      and approved.event_kind = 'canonical_message'
      and approved.reserved_at is null
      and approved.handed_off_at is null
      and approved.provider_ticket_id is null
      and event.delivery_kind = 'unicast'
      and event.event_type = 'message'
      and event.status = 'pending'
      and event.claimed_at is null
      and event.completed_at is null
      and event.expires_at > clock_timestamp()
      and event.data->>'type' = 'message'
      and event.data->>'message_id' = approved.canonical_message_id::text
      and event.data->>'peer_user_id' = approved.canonical_sender_user_id::text
      and pilot.held_at is null
      and pilot.delivery_expires_at > clock_timestamp()
      and private.chat_staging_push_pilot_token(approved.platform) is not null
      and not exists (
        select 1
        from private.push_notification_delivery_reservations reservation
        where reservation.event_id = event.id
      )
  );
end;
$$;

create function public.rpc_service_get_chat_staging_canonical_push_token_v1(
  p_event_id uuid,
  p_recipient_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_platform text;
  v_token text;
  v_result jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'CHAT_PUSH_PILOT_SERVICE_REQUIRED' using errcode = '42501';
  end if;
  if p_event_id is null
    or p_recipient_user_id is null
    or not private.chat_staging_push_pilot_lock() then
    return null;
  end if;

  select approved.platform
  into v_platform
  from private.chat_staging_push_pilot_events approved
  join private.push_notification_events event on event.id = approved.event_id
  join private.chat_staging_push_pilot pilot on pilot.singleton
  where approved.event_id = p_event_id
    and approved.event_kind = 'canonical_message'
    and approved.canonical_recipient_user_id = p_recipient_user_id
    and approved.reserved_at is null
    and approved.handed_off_at is null
    and event.status = 'processing'
    and event.recipient_user_id = p_recipient_user_id
    and event.actor_user_id = approved.canonical_sender_user_id
    and event.expires_at > clock_timestamp()
    and pilot.held_at is null
    and pilot.delivery_expires_at > clock_timestamp();
  if not found then return null; end if;

  v_token := private.chat_staging_push_pilot_token(v_platform);
  if v_token is null then return null; end if;

  select jsonb_build_object(
    'id', token.id,
    'user_id', token.user_id,
    'token', token.token,
    'app_version', token.app_version,
    'app_environment', token.app_environment,
    'application_id', token.application_id,
    'expo_project_id', token.expo_project_id,
    'installation_id', token.installation_id,
    'provenance_status', token.provenance_status,
    'quarantined_at', token.quarantined_at
  )
  into v_result
  from private.chat_staging_push_pilot_installations installation
  join public.push_tokens token on token.id = installation.token_row_id
  where installation.platform = v_platform
    and installation.user_id = p_recipient_user_id
    and installation.revoked_at is null
    and token.token = v_token;
  return v_result;
end;
$$;

create function public.rpc_service_take_chat_staging_canonical_push_v1(
  p_event_id uuid,
  p_recipient_user_id uuid
)
returns text
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_platform text;
  v_token text;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'CHAT_PUSH_PILOT_SERVICE_REQUIRED' using errcode = '42501';
  end if;
  if p_event_id is null
    or p_recipient_user_id is null
    or not private.chat_staging_push_pilot_lock() then
    return null;
  end if;

  select approved.platform
  into v_platform
  from private.chat_staging_push_pilot_events approved
  join private.chat_staging_push_pilot_installations installation
    on installation.platform = approved.platform
    and installation.user_id = approved.canonical_recipient_user_id
    and installation.revoked_at is null
  join private.push_notification_events event on event.id = approved.event_id
  join private.chat_staging_push_pilot pilot on pilot.singleton
  where approved.event_id = p_event_id
    and approved.event_kind = 'canonical_message'
    and approved.canonical_recipient_user_id = p_recipient_user_id
    and approved.reserved_at is null
    and approved.handed_off_at is null
    and event.status = 'processing'
    and event.recipient_user_id = p_recipient_user_id
    and event.actor_user_id = approved.canonical_sender_user_id
    and event.expires_at > clock_timestamp()
    and pilot.held_at is null
    and pilot.delivery_expires_at > clock_timestamp()
    and exists (
      select 1
      from private.push_notification_delivery_reservations reservation
      where reservation.event_id = event.id
        and reservation.token_id = installation.token_row_id
        and reservation.canonical_delivery_key = 'event:' || event.id::text
    )
  for update of approved;
  if not found then return null; end if;

  v_token := private.chat_staging_push_pilot_token(v_platform);
  if v_token is null then return null; end if;

  update private.chat_staging_push_pilot_events
  set reserved_at = clock_timestamp(),
    handed_off_at = clock_timestamp()
  where event_id = p_event_id
    and reserved_at is null
    and handed_off_at is null;
  if not found then return null; end if;
  return v_token;
end;
$$;

revoke all on function
  private.chat_approve_staging_canonical_push_v1(uuid, text)
from public, anon, authenticated, service_role;

revoke all on function
  public.rpc_service_validate_chat_staging_canonical_push_v1(uuid),
  public.rpc_service_get_chat_staging_canonical_push_token_v1(uuid, uuid),
  public.rpc_service_take_chat_staging_canonical_push_v1(uuid, uuid)
from public, anon, authenticated, service_role;

grant execute on function
  public.rpc_service_validate_chat_staging_canonical_push_v1(uuid),
  public.rpc_service_get_chat_staging_canonical_push_token_v1(uuid, uuid),
  public.rpc_service_take_chat_staging_canonical_push_v1(uuid, uuid)
to service_role;

commit;
