-- Scalable Chat safety enforcement.
--
-- Delivery remains fail-closed for the individual attachment. Actor penalties
-- are calculated once per client message/album, pending automated reviews carry
-- no points, and ordinary image decisions can pause image publication without
-- disabling unrelated text messaging. Only confirmed critical safety incidents
-- can immediately create an account-wide messaging restriction.

alter table public.content_safety_actor_state
  add column if not exists media_enforcement_points_30d numeric(8,2) not null default 0,
  add column if not exists media_enforcement_tier text not null default 'CLEAR',
  add column if not exists media_restricted_until timestamptz;

alter table public.content_safety_actor_state
  drop constraint if exists content_safety_actor_state_media_enforcement_tier_check;
alter table public.content_safety_actor_state
  add constraint content_safety_actor_state_media_enforcement_tier_check
  check (media_enforcement_tier in (
    'CLEAR', 'WARN', 'RESTRICT_24H', 'RESTRICT_7D', 'RESTRICT_30D'
  )) not valid;
alter table public.content_safety_actor_state
  validate constraint content_safety_actor_state_media_enforcement_tier_check;

create or replace function public.content_safety_incident_key(
  p_event_id uuid,
  p_content_type text,
  p_client_content_id text
)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select case
    when nullif(btrim(coalesce(p_client_content_id, '')), '') is null
      then p_event_id::text
    when p_content_type in ('chat_image', 'chat_caption')
      and strpos(p_client_content_id, ':') > 0
      then split_part(p_client_content_id, ':', 1)
    else p_client_content_id
  end;
$$;

revoke all on function public.content_safety_incident_key(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.content_safety_incident_key(uuid, text, text)
  to service_role;

create or replace function public.content_safety_event_is_critical(
  p_categories text[]
)
returns boolean
language sql
immutable
set search_path = pg_catalog
as $$
  select coalesce(p_categories, '{}') && array[
    'known_illegal_media',
    'csam',
    'sexual/minors',
    'suspected_child_sexual_content',
    'non_consensual_sexual_content',
    'sexual_exploitation'
  ]::text[];
$$;

revoke all on function public.content_safety_event_is_critical(text[])
  from public, anon, authenticated;
grant execute on function public.content_safety_event_is_critical(text[])
  to service_role;

create or replace function public.content_safety_event_weight(
  p_decision text,
  p_status text,
  p_categories text[],
  p_failure_reason text
)
returns numeric
language sql
immutable
set search_path = public, pg_catalog
as $$
  select case
    when p_status = 'APPROVED'
      or nullif(btrim(coalesce(p_failure_reason, '')), '') is not null then 0
    when public.content_safety_event_is_critical(p_categories) then 100
    -- REVIEW is attachment containment, not proven member misconduct. It only
    -- contributes after an explicit rejection.
    when p_decision = 'REVIEW' and p_status = 'REJECTED' then 1
    when p_decision = 'REVIEW' then 0
    when p_decision = 'BLOCK' and coalesce(p_categories, '{}') && array[
      'threatening_violence',
      'sexual_service_solicitation',
      'financial_solicitation'
    ]::text[] then 3
    when p_decision = 'BLOCK' then 1
    else 0
  end;
$$;

revoke all on function public.content_safety_event_weight(text, text, text[], text)
  from public, anon, authenticated;
grant execute on function public.content_safety_event_weight(text, text, text[], text)
  to service_role;

create or replace function public.recalculate_content_safety_actor_state(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, auth, pg_catalog
as $$
declare
  v_points numeric(8,2) := 0;
  v_media_points numeric(8,2) := 0;
  v_global_points numeric(8,2) := 0;
  v_blocked integer := 0;
  v_reviews integer := 0;
  v_critical_incidents integer := 0;
  v_last_incident timestamptz;
  v_last_media_incident timestamptz;
  v_last_global_incident timestamptz;
  v_last_critical_incident timestamptz;
  v_tier text := 'CLEAR';
  v_media_tier text := 'CLEAR';
  v_restricted_until timestamptz;
  v_media_restricted_until timestamptz;
begin
  if p_user_id is null then return; end if;

  with weighted_events as (
    select
      public.content_safety_incident_key(
        event_row.id, event_row.content_type, event_row.client_content_id
      ) as incident_key,
      event_row.content_type,
      event_row.decision,
      event_row.status,
      event_row.created_at,
      public.content_safety_event_is_critical(event_row.categories)
        and public.content_safety_event_weight(
          event_row.decision,
          event_row.status,
          event_row.categories,
          event_row.failure_reason
        ) > 0 as critical,
      public.content_safety_event_weight(
        event_row.decision,
        event_row.status,
        event_row.categories,
        event_row.failure_reason
      ) as weight
    from public.content_moderation_events event_row
    where event_row.actor_user_id = p_user_id
      and event_row.created_at >= timezone('utc', now()) - interval '30 days'
  ), incidents as (
    select
      incident_key,
      max(weight) as weight,
      bool_or(critical) as critical,
      bool_or(content_type = 'chat_image') as media_incident,
      bool_or(decision = 'BLOCK' and weight > 0) as blocked,
      bool_or(decision = 'REVIEW') as reviewed,
      max(created_at) as incident_at
    from weighted_events
    group by incident_key
  )
  select
    coalesce(sum(weight), 0)::numeric(8,2),
    coalesce(sum(weight) filter (
      where media_incident and not critical
    ), 0)::numeric(8,2),
    coalesce(sum(weight) filter (
      where not media_incident and not critical
    ), 0)::numeric(8,2),
    count(*) filter (where blocked)::integer,
    count(*) filter (where reviewed)::integer,
    count(*) filter (where critical)::integer,
    max(incident_at) filter (where weight > 0),
    max(incident_at) filter (where media_incident and not critical and weight > 0),
    max(incident_at) filter (where not media_incident and not critical and weight > 0),
    max(incident_at) filter (where critical)
  into
    v_points,
    v_media_points,
    v_global_points,
    v_blocked,
    v_reviews,
    v_critical_incidents,
    v_last_incident,
    v_last_media_incident,
    v_last_global_incident,
    v_last_critical_incident
  from incidents;

  -- Critical categories are the only single-event path to an account-wide
  -- pause. Non-media abuse must repeat across separate client messages.
  if v_critical_incidents > 0 then
    v_tier := 'RESTRICT_30D';
    v_restricted_until := v_last_critical_incident + interval '30 days';
  elsif v_global_points >= 15 then
    v_tier := 'RESTRICT_30D';
    v_restricted_until := v_last_global_incident + interval '30 days';
  elsif v_global_points >= 10 then
    v_tier := 'RESTRICT_7D';
    v_restricted_until := v_last_global_incident + interval '7 days';
  elsif v_global_points >= 6 then
    v_tier := 'RESTRICT_24H';
    v_restricted_until := v_last_global_incident + interval '24 hours';
  elsif v_global_points > 0 then
    v_tier := 'WARN';
  end if;

  -- Ordinary media blocks escalate only after separate messages. The Edge
  -- route uses this boundary to pause media while text remains available.
  if v_media_points >= 12 then
    v_media_tier := 'RESTRICT_30D';
    v_media_restricted_until := v_last_media_incident + interval '30 days';
  elsif v_media_points >= 8 then
    v_media_tier := 'RESTRICT_7D';
    v_media_restricted_until := v_last_media_incident + interval '7 days';
  elsif v_media_points >= 4 then
    v_media_tier := 'RESTRICT_24H';
    v_media_restricted_until := v_last_media_incident + interval '24 hours';
  elsif v_media_points > 0 then
    v_media_tier := 'WARN';
  end if;

  insert into public.content_safety_actor_state(
    user_id,
    blocked_attempts,
    review_attempts,
    restricted_until,
    last_incident_at,
    updated_at,
    enforcement_points_30d,
    enforcement_tier,
    enforcement_recalculated_at,
    media_enforcement_points_30d,
    media_enforcement_tier,
    media_restricted_until
  ) values (
    p_user_id,
    v_blocked,
    v_reviews,
    v_restricted_until,
    v_last_incident,
    timezone('utc', now()),
    v_points,
    v_tier,
    timezone('utc', now()),
    v_media_points,
    v_media_tier,
    v_media_restricted_until
  )
  on conflict (user_id) do update set
    blocked_attempts = excluded.blocked_attempts,
    review_attempts = excluded.review_attempts,
    restricted_until = excluded.restricted_until,
    last_incident_at = excluded.last_incident_at,
    updated_at = excluded.updated_at,
    enforcement_points_30d = excluded.enforcement_points_30d,
    enforcement_tier = excluded.enforcement_tier,
    enforcement_recalculated_at = excluded.enforcement_recalculated_at,
    media_enforcement_points_30d = excluded.media_enforcement_points_30d,
    media_enforcement_tier = excluded.media_enforcement_tier,
    media_restricted_until = excluded.media_restricted_until;
end;
$$;

revoke all on function public.recalculate_content_safety_actor_state(uuid)
  from public, anon, authenticated;
grant execute on function public.recalculate_content_safety_actor_state(uuid)
  to service_role;

-- Keep the established service-only event contract, but stop creating an
-- administrator notification for every automated REVIEW. Pending evidence is
-- retained for an appeal, a severe-category workflow or sampled QA.
create or replace function public.rpc_service_record_content_moderation_event(
  p_actor_user_id uuid,
  p_target_user_id uuid,
  p_content_type text,
  p_content_id uuid,
  p_client_content_id text,
  p_storage_bucket text,
  p_storage_path text,
  p_decision text,
  p_categories text[],
  p_risk_score numeric,
  p_extracted_text text,
  p_evidence_snapshot jsonb,
  p_provider text,
  p_provider_model text,
  p_provider_request_id text,
  p_failure_reason text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, auth, pg_catalog
as $$
declare
  v_id uuid;
begin
  if p_actor_user_id is null
     or p_content_type not in (
       'private_message', 'private_message_edit', 'profile_image',
       'chat_image', 'chat_caption'
     )
     or p_decision not in ('ALLOW', 'BLOCK', 'REVIEW') then
    raise exception using errcode = '22023', message = 'INVALID_CONTENT_MODERATION_EVENT';
  end if;

  if nullif(btrim(coalesce(p_client_content_id, '')), '') is not null then
    select event_row.id into v_id
    from public.content_moderation_events event_row
    where event_row.actor_user_id = p_actor_user_id
      and event_row.content_type = p_content_type
      and event_row.client_content_id = p_client_content_id
    limit 1;
    if found then return v_id; end if;
  end if;

  insert into public.content_moderation_events(
    actor_user_id,
    target_user_id,
    content_type,
    content_id,
    client_content_id,
    storage_bucket,
    storage_path,
    decision,
    status,
    categories,
    risk_score,
    extracted_text,
    evidence_snapshot,
    provider,
    provider_model,
    provider_request_id,
    failure_reason
  ) values (
    p_actor_user_id,
    p_target_user_id,
    p_content_type,
    p_content_id,
    nullif(left(coalesce(p_client_content_id, ''), 200), ''),
    nullif(left(coalesce(p_storage_bucket, ''), 100), ''),
    nullif(left(coalesce(p_storage_path, ''), 1000), ''),
    p_decision,
    case when p_decision = 'REVIEW' then 'PENDING_REVIEW' else 'AUTO_CLOSED' end,
    coalesce(p_categories, '{}'),
    greatest(0, least(1, coalesce(p_risk_score, 0))),
    nullif(left(coalesce(p_extracted_text, ''), 2000), ''),
    coalesce(p_evidence_snapshot, '{}'::jsonb),
    left(coalesce(p_provider, 'unknown'), 80),
    left(coalesce(p_provider_model, 'unknown'), 120),
    nullif(left(coalesce(p_provider_request_id, ''), 200), ''),
    nullif(left(coalesce(p_failure_reason, ''), 200), '')
  )
  on conflict (actor_user_id, content_type, client_content_id)
    where client_content_id is not null
  do update set
    content_id = coalesce(excluded.content_id, content_moderation_events.content_id),
    storage_bucket = coalesce(excluded.storage_bucket, content_moderation_events.storage_bucket),
    storage_path = coalesce(excluded.storage_path, content_moderation_events.storage_path)
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.rpc_service_record_content_moderation_event(
  uuid, uuid, text, uuid, text, text, text, text, text[], numeric, text,
  jsonb, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.rpc_service_record_content_moderation_event(
  uuid, uuid, text, uuid, text, text, text, text, text[], numeric, text,
  jsonb, text, text, text, text
) to service_role;

-- Recalculate all actors with live 30-day evidence. This also removes legacy
-- penalties produced by pending reviews or multiple attachments in one album.
do $$
declare
  v_user_id uuid;
begin
  for v_user_id in
    select distinct event_row.actor_user_id
    from public.content_moderation_events event_row
    where event_row.created_at >= timezone('utc', now()) - interval '30 days'
  loop
    perform public.recalculate_content_safety_actor_state(v_user_id);
  end loop;
end;
$$;

comment on function public.content_safety_event_weight(text, text, text[], text) is
  'Returns enforcement points. Pending automated reviews and provider failures are containment only and contribute zero points.';
comment on column public.content_safety_actor_state.media_restricted_until is
  'Image-publication restriction derived from distinct client-message incidents; it does not disable text messaging.';
