begin;

-- Staging-only delivery evidence. Expo ticket acceptance proves only that
-- Expo accepted the request; a later receipt is required to observe the FCM
-- or APNs handoff result. Keep ticket IDs and receipt outcomes inside the
-- existing private, access-revoked pilot ledger.
alter table private.chat_staging_push_pilot_events
  add column provider_ticket_id text,
  add column provider_ticket_recorded_at timestamptz,
  add column provider_receipt_status text,
  add column provider_receipt_error_code text,
  add column provider_receipt_checked_at timestamptz,
  add constraint chat_staging_push_pilot_ticket_format
    check (
      provider_ticket_id is null
      or provider_ticket_id ~ '^[A-Za-z0-9_-]{8,128}$'
    ),
  add constraint chat_staging_push_pilot_ticket_recorded
    check (
      (provider_ticket_id is null and provider_ticket_recorded_at is null)
      or (provider_ticket_id is not null and provider_ticket_recorded_at is not null)
    ),
  add constraint chat_staging_push_pilot_receipt_status
    check (
      provider_receipt_status is null
      or provider_receipt_status in (
        'pending',
        'provider_accepted',
        'rejected',
        'indeterminate'
      )
    ),
  add constraint chat_staging_push_pilot_receipt_checked
    check (
      (provider_receipt_status is null
        and provider_receipt_error_code is null
        and provider_receipt_checked_at is null)
      or (provider_ticket_id is not null
        and provider_receipt_status is not null
        and provider_receipt_checked_at is not null)
    ),
  add constraint chat_staging_push_pilot_receipt_error
    check (
      provider_receipt_error_code is null
      or provider_receipt_error_code in (
        'DeviceNotRegistered',
        'InvalidCredentials',
        'MessageRateExceeded',
        'MessageTooBig',
        'MismatchSenderId',
        'UnknownProviderError'
      )
    );

create unique index chat_staging_push_pilot_events_provider_ticket
  on private.chat_staging_push_pilot_events(provider_ticket_id)
  where provider_ticket_id is not null;

create function public.rpc_service_record_chat_staging_push_ticket_v1(
  p_event_id uuid,
  p_ticket_id text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if p_event_id is null
    or p_ticket_id is null
    or p_ticket_id !~ '^[A-Za-z0-9_-]{8,128}$' then
    return false;
  end if;

  update private.chat_staging_push_pilot_events
  set provider_ticket_id = p_ticket_id,
    provider_ticket_recorded_at = clock_timestamp()
  where event_id = p_event_id
    and handed_off_at is not null
    and provider_ticket_id is null;
  return found;
end;
$$;

create function public.rpc_service_get_chat_staging_push_ticket_v1(
  p_event_id uuid
)
returns text
language sql
security definer
set search_path = pg_catalog
as $$
  select e.provider_ticket_id
  from private.chat_staging_push_pilot_events e
  cross join private.chat_staging_push_pilot p
  where p.singleton
    and p.held_at is not null
    and e.event_id = p_event_id
    and e.handed_off_at is not null
    and e.provider_ticket_id is not null
    and coalesce(e.provider_receipt_status, 'pending')
      not in ('provider_accepted', 'rejected');
$$;

create function public.rpc_service_record_chat_staging_push_receipt_v1(
  p_event_id uuid,
  p_status text,
  p_error_code text default null
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if p_event_id is null
    or p_status is null
    or p_status not in (
      'pending',
      'provider_accepted',
      'rejected',
      'indeterminate'
    )
    or (
      p_error_code is not null
      and p_error_code not in (
        'DeviceNotRegistered',
        'InvalidCredentials',
        'MessageRateExceeded',
        'MessageTooBig',
        'MismatchSenderId',
        'UnknownProviderError'
      )
    )
    or (p_status <> 'rejected' and p_error_code is not null) then
    return false;
  end if;

  update private.chat_staging_push_pilot_events e
  set provider_receipt_status = p_status,
    provider_receipt_error_code = p_error_code,
    provider_receipt_checked_at = clock_timestamp()
  from private.chat_staging_push_pilot p
  where p.singleton
    and p.held_at is not null
    and e.event_id = p_event_id
    and e.handed_off_at is not null
    and e.provider_ticket_id is not null
    and coalesce(e.provider_receipt_status, 'pending')
      not in ('provider_accepted', 'rejected');
  return found;
end;
$$;

revoke all on function
  public.rpc_service_record_chat_staging_push_ticket_v1(uuid, text),
  public.rpc_service_get_chat_staging_push_ticket_v1(uuid),
  public.rpc_service_record_chat_staging_push_receipt_v1(uuid, text, text)
from public, anon, authenticated, service_role;

grant execute on function
  public.rpc_service_record_chat_staging_push_ticket_v1(uuid, text),
  public.rpc_service_get_chat_staging_push_ticket_v1(uuid),
  public.rpc_service_record_chat_staging_push_receipt_v1(uuid, text, text)
to service_role;

commit;
