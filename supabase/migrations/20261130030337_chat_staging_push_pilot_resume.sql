begin;

-- A held pilot is intentionally not reopened by mutating held_at directly.
-- Record every resume boundary so spent events and prior approvals remain
-- attributable while the original six-slot budget continues to apply.
create table private.chat_staging_push_pilot_resumes (
  resume_approval_id uuid primary key,
  resumed_at timestamptz not null,
  previous_held_at timestamptz not null,
  previous_expires_at timestamptz not null,
  previous_delivery_approval_id uuid not null unique,
  previous_delivery_approved_at timestamptz not null,
  previous_delivery_expires_at timestamptz not null,
  resumed_pilot_expires_at timestamptz not null,
  resumed_delivery_expires_at timestamptz not null,
  prior_event_count smallint not null check (prior_event_count between 1 and 5),
  prior_reserved_count smallint not null check (
    prior_reserved_count between 0 and prior_event_count
  ),
  prior_handed_off_count smallint not null check (
    prior_handed_off_count between 0 and prior_reserved_count
  ),
  check (prior_reserved_count = prior_handed_off_count),
  check (resumed_delivery_expires_at <= resumed_pilot_expires_at)
);

alter table private.chat_staging_push_pilot_resumes enable row level security;
revoke all on private.chat_staging_push_pilot_resumes
  from public, anon, authenticated, service_role;

create function private.chat_resume_staging_push_pilot_delivery_v1(
  p_resume_approval_id uuid,
  p_pilot_expires_at timestamptz,
  p_delivery_expires_at timestamptz
)
returns void
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_pilot private.chat_staging_push_pilot;
  v_pilot_found boolean;
  v_event_count integer;
  v_reserved_count integer;
  v_handed_off_count integer;
begin
  if p_resume_approval_id is null
    or p_pilot_expires_at is null
    or p_delivery_expires_at is null
    or p_pilot_expires_at <= v_now
    or p_pilot_expires_at > v_now + interval '24 hours'
    or p_delivery_expires_at <= v_now
    or p_delivery_expires_at > v_now + interval '1 hour'
    or p_delivery_expires_at > p_pilot_expires_at then
    raise exception 'CHAT_PUSH_PILOT_INVALID_RESUME_APPROVAL' using errcode = '22023';
  end if;

  if not private.chat_staging_push_pilot_lock() then
    raise exception 'CHAT_PUSH_PILOT_RESUME_DENIED' using errcode = '42501';
  end if;

  select * into v_pilot
  from private.chat_staging_push_pilot
  where singleton;
  v_pilot_found := found;

  select count(*),
    count(*) filter (where reserved_at is not null),
    count(*) filter (where handed_off_at is not null)
  into v_event_count, v_reserved_count, v_handed_off_count
  from private.chat_staging_push_pilot_events;

  if not v_pilot_found
    or v_pilot.held_at is null
    or v_pilot.delivery_approval_id is null
    or v_pilot.delivery_approved_at is null
    or v_pilot.delivery_expires_at is null
    or v_event_count not between 1 and 5
    or v_reserved_count <> v_handed_off_count
    or p_resume_approval_id = v_pilot.enrollment_approval_id
    or p_resume_approval_id = v_pilot.delivery_approval_id
    or exists (
      select 1
      from private.chat_staging_push_pilot_resumes r
      where p_resume_approval_id in (
        r.resume_approval_id,
        r.previous_delivery_approval_id
      )
    )
    or private.chat_staging_push_pilot_token('ios') is null
    or private.chat_staging_push_pilot_token('android') is null then
    raise exception 'CHAT_PUSH_PILOT_RESUME_DENIED' using errcode = '42501';
  end if;

  insert into private.chat_staging_push_pilot_resumes (
    resume_approval_id,
    resumed_at,
    previous_held_at,
    previous_expires_at,
    previous_delivery_approval_id,
    previous_delivery_approved_at,
    previous_delivery_expires_at,
    resumed_pilot_expires_at,
    resumed_delivery_expires_at,
    prior_event_count,
    prior_reserved_count,
    prior_handed_off_count
  ) values (
    p_resume_approval_id,
    v_now,
    v_pilot.held_at,
    v_pilot.expires_at,
    v_pilot.delivery_approval_id,
    v_pilot.delivery_approved_at,
    v_pilot.delivery_expires_at,
    p_pilot_expires_at,
    p_delivery_expires_at,
    v_event_count,
    v_reserved_count,
    v_handed_off_count
  );

  update private.chat_staging_push_pilot
  set expires_at = p_pilot_expires_at,
    delivery_approval_id = p_resume_approval_id,
    delivery_approved_at = v_now,
    delivery_expires_at = p_delivery_expires_at,
    held_at = null
  where singleton;
end;
$$;

revoke all on function private.chat_resume_staging_push_pilot_delivery_v1(
  uuid, timestamptz, timestamptz
) from public, anon, authenticated, service_role;

commit;
