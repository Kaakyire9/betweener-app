-- Record one database-owned clock for an exact, definitive Chat image denial.
-- The prior publication and denial triggers continue to serialize the operation.
begin;

create table private.chat_image_terminal_decisions (
  event_id uuid primary key references public.content_moderation_events(id) on delete cascade,
  decided_at timestamptz check (isfinite(decided_at)),
  needs_commit_clock boolean not null default false check (not needs_commit_clock or decided_at is null)
);

alter table private.chat_image_terminal_decisions enable row level security;
revoke all on private.chat_image_terminal_decisions from public, anon, authenticated, service_role;

create function private.is_raw_chat_image_terminal_denial(p_event public.content_moderation_events)
returns boolean
language sql
immutable
set search_path = pg_catalog
as $$
  select (p_event).content_type = 'chat_image'
    and (p_event).failure_reason is null
    and (p_event).client_content_id is not null
    and (p_event).client_content_id ~ '^[A-Za-z0-9._-]{1,160}:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(-preview)?$'
    and (((p_event).decision = 'BLOCK' and (p_event).status = 'AUTO_CLOSED')
      or ((p_event).decision = 'REVIEW' and (p_event).status = 'REJECTED'));
$$;

create function private.legacy_chat_image_terminal_decided_at(p_event public.content_moderation_events)
returns timestamptz
language sql
immutable
set search_path = pg_catalog
as $$
  select case
    when (p_event).status = 'AUTO_CLOSED' and isfinite((p_event).created_at) then (p_event).created_at
    when (p_event).status = 'REJECTED' and (p_event).review_outcome = 'REJECT'
      and isfinite((p_event).created_at) and isfinite((p_event).reviewed_at)
      and (p_event).reviewed_at >= (p_event).created_at then (p_event).reviewed_at
  end
  where private.is_raw_chat_image_terminal_denial(p_event);
$$;

create function private.has_chat_image_terminal_denial(p_event public.content_moderation_events)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select private.is_raw_chat_image_terminal_denial(p_event) or exists (
    select 1 from private.chat_image_terminal_decisions proof where proof.event_id = (p_event).id
  );
$$;

create function private.protect_chat_image_terminal_decision()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if not private.has_chat_image_terminal_denial(old) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    -- Preserve the existing actor-account erasure cascade.
    if exists (select 1 from auth.users where id = old.actor_user_id) then
      raise exception using errcode = '23514', message = 'chat_image_terminal_decision_immutable';
    end if;
    return old;
  end if;

  if (new.id, new.actor_user_id, new.client_content_id, new.content_type) is distinct from
     (old.id, old.actor_user_id, old.client_content_id, old.content_type)
     or (new.target_user_id is distinct from old.target_user_id
       and (new.target_user_id is not null
         or exists (select 1 from auth.users where id = old.target_user_id))) then
    raise exception using errcode = '23514', message = 'chat_image_terminal_decision_immutable';
  end if;

  -- An appeal or legal disposition may change the moderation record without
  -- reopening this upload. Archive the original legacy clock before that write.
  if private.is_raw_chat_image_terminal_denial(old) and
    (new.decision, new.status, new.failure_reason, new.created_at, new.reviewed_at, new.review_outcome)
    is distinct from
    (old.decision, old.status, old.failure_reason, old.created_at, old.reviewed_at, old.review_outcome) then
    insert into private.chat_image_terminal_decisions(event_id, decided_at)
    values (old.id, private.legacy_chat_image_terminal_decided_at(old))
    on conflict (event_id) do nothing;
  end if;

  return new;
end;
$$;

create trigger chat_image_protect_terminal_decision
before delete or update of id, actor_user_id, target_user_id, client_content_id,
  content_type, decision, status, failure_reason, created_at, reviewed_at, review_outcome
on public.content_moderation_events
for each row when (old.content_type = 'chat_image')
execute function private.protect_chat_image_terminal_decision();

create function private.latch_chat_image_terminal_decision()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if new.target_user_id is null or not private.is_raw_chat_image_terminal_denial(new) then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if private.is_raw_chat_image_terminal_denial(old) then return null; end if;
  end if;

  insert into private.chat_image_terminal_decisions(event_id, needs_commit_clock)
  values (new.id, true)
  on conflict (event_id) do nothing;
  return null;
end;
$$;

create trigger chat_image_latch_terminal_decision
after insert or update of id, actor_user_id, target_user_id, client_content_id, content_type,
  decision, status, failure_reason on public.content_moderation_events
for each row when (new.content_type = 'chat_image' and new.failure_reason is null
  and (new.status = 'AUTO_CLOSED' or new.status = 'REJECTED'))
execute function private.latch_chat_image_terminal_decision();

create function private.record_chat_image_terminal_decision()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  -- Normally runs at COMMIT finalization, after the decision and its lock work.
  update private.chat_image_terminal_decisions
  set decided_at = clock_timestamp(), needs_commit_clock = false
  where event_id = new.event_id and needs_commit_clock;
  return null;
end;
$$;

create constraint trigger chat_image_record_terminal_decision
after insert on private.chat_image_terminal_decisions
deferrable initially deferred
for each row when (new.needs_commit_clock)
execute function private.record_chat_image_terminal_decision();

create function private.chat_image_terminal_decided_at(p_event public.content_moderation_events)
returns timestamptz
language sql
stable
set search_path = pg_catalog
as $$
  select case when proof.event_id is not null then proof.decided_at
    else private.legacy_chat_image_terminal_decided_at(p_event) end
  from (values (1)) as singleton(id)
  left join private.chat_image_terminal_decisions proof on proof.event_id = (p_event).id;
$$;

create function private.chat_image_evidence_redaction_due(
  p_event public.content_moderation_events, p_created_cutoff timestamptz, p_terminal_cutoff timestamptz
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select case when private.has_chat_image_terminal_denial(p_event)
    then private.chat_image_terminal_decided_at(p_event) < p_terminal_cutoff
    else (p_event).created_at < p_created_cutoff end;
$$;

create function private.chat_image_recovery_state(
  p_actor_user_id uuid, p_target_user_id uuid, p_client_content_ids text[], p_at timestamptz
)
returns text
language sql
stable
set search_path = pg_catalog
as $$
  select case
    when bool_or((p_at is null and definitive_denial)
      or (decision_clock > p_at - interval '168 hours' and decision_clock <= p_at)) then 'TERMINALLY_REJECTED'
    when bool_or(pending_review) then 'PENDING'
    else 'UNKNOWN'
  end
  from (
    select private.has_chat_image_terminal_denial(event) as definitive_denial,
      private.chat_image_terminal_decided_at(event) as decision_clock,
      event.status = 'PENDING_REVIEW' and event.decision = 'REVIEW' and event.failure_reason is null
        and event.created_at > p_at - interval '168 hours' as pending_review
    from public.content_moderation_events event
    where event.actor_user_id = p_actor_user_id and event.target_user_id = p_target_user_id
      and event.content_type = 'chat_image' and event.client_content_id = any(p_client_content_ids)
  ) as exact_events;
$$;

create function public.rpc_service_get_chat_image_recovery_state(
  p_actor_user_id uuid, p_target_user_id uuid, p_client_content_ids text[], p_include_expired boolean default false
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  return private.chat_image_recovery_state(
    p_actor_user_id, p_target_user_id, p_client_content_ids,
    case when p_include_expired then null else statement_timestamp() end
  );
end;
$$;

revoke all on function private.is_raw_chat_image_terminal_denial(public.content_moderation_events),
  private.legacy_chat_image_terminal_decided_at(public.content_moderation_events),
  private.has_chat_image_terminal_denial(public.content_moderation_events),
  private.protect_chat_image_terminal_decision(), private.latch_chat_image_terminal_decision(),
  private.record_chat_image_terminal_decision(),
  private.chat_image_terminal_decided_at(public.content_moderation_events),
  private.chat_image_evidence_redaction_due(public.content_moderation_events, timestamptz, timestamptz),
  private.chat_image_recovery_state(uuid, uuid, text[], timestamptz),
  public.rpc_service_get_chat_image_recovery_state(uuid, uuid, text[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_service_get_chat_image_recovery_state(uuid, uuid, text[], boolean) to service_role;

-- A legal decision or appeal does not authorize publication of the old upload.
create or replace function private.guard_chat_media_publication_after_denial()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if new.attachment_type is distinct from 'image' or new.lifecycle_status is distinct from 'ready'
     or new.message_id is null or new.sender_id is null or new.receiver_id is null
     or new.client_message_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.lifecycle_status = 'ready'
       and (old.id, old.message_id, old.sender_id, old.receiver_id, old.client_message_id, old.is_view_once)
         is not distinct from (new.id, new.message_id, new.sender_id, new.receiver_id, new.client_message_id, new.is_view_once) then
      return new;
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.sender_id::text || ':' || new.client_message_id, 0));
  if exists (
    select 1 from public.content_moderation_events event
    where event.actor_user_id = new.sender_id and event.target_user_id = new.receiver_id
      and event.content_type = 'chat_image'
      and starts_with(event.client_content_id, new.client_message_id || ':')
      and lower(substr(event.client_content_id, length(new.client_message_id) + 2)) in (
        new.id::text, case when not coalesce(new.is_view_once, false) then new.id::text || '-preview' end)
      and private.has_chat_image_terminal_denial(event)
  ) then
    raise exception using errcode = '23514', message = 'chat_media_terminal_denial';
  end if;
  return new;
end;
$$;

-- Optional evidence cleanup follows the same definitive clock for Chat image denials.
-- A claim/redaction preserves the decision, identity and clock after recovery expiry.
create or replace function public.rpc_service_claim_moderation_evidence_retention(
  p_limit integer default 100,
  p_retention interval default interval '30 days'
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth, pg_catalog
as $$
declare
  v_run_id uuid := gen_random_uuid();
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 250);
  v_retention interval := greatest(coalesce(p_retention, interval '30 days'), interval '7 days');
  v_terminal_cutoff timestamptz := least(statement_timestamp() - v_retention,
    statement_timestamp() - interval '168 hours');
  v_content jsonb := '[]'::jsonb;
  v_profiles jsonb := '[]'::jsonb;
begin
  if current_user not in ('postgres', 'supabase_admin')
     and auth.role() <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;

  with candidates as (
    select event_row.id
    from public.content_moderation_events event_row
    where event_row.status <> 'PENDING_REVIEW'
      and not event_row.evidence_hold
      and not event_row.legal_hold
      and event_row.evidence_redacted_at is null
      and private.chat_image_evidence_redaction_due(event_row,
        timezone('utc', now()) - v_retention, v_terminal_cutoff)
      and event_row.evidence_retention_attempts < 8
      and (
        event_row.evidence_retention_claim_id is null
        or event_row.evidence_retention_claimed_at
          < timezone('utc', now()) - interval '15 minutes'
      )
    order by event_row.created_at
    for update skip locked
    limit v_limit
  ), claimed as (
    update public.content_moderation_events event_row
    set evidence_retention_claim_id = v_run_id,
        evidence_retention_claimed_at = timezone('utc', now()),
        evidence_retention_attempts = event_row.evidence_retention_attempts + 1,
        evidence_retention_failure = null
    from candidates
    where event_row.id = candidates.id
    returning event_row.id, event_row.storage_bucket, event_row.storage_path,
      event_row.evidence_retention_attempts
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', claimed.id,
    'storage_bucket', claimed.storage_bucket,
    'storage_path', claimed.storage_path,
    'attempts', claimed.evidence_retention_attempts
  )), '[]'::jsonb)
  into v_content
  from claimed;

  with candidates as (
    select event_row.id
    from public.profile_moderation_events event_row
    where event_row.resolved_at is not null
      and event_row.evidence_redacted_at is null
      and event_row.created_at < timezone('utc', now()) - v_retention
      and event_row.evidence_retention_attempts < 8
      and (
        event_row.evidence_retention_claim_id is null
        or event_row.evidence_retention_claimed_at
          < timezone('utc', now()) - interval '15 minutes'
      )
    order by event_row.created_at
    for update skip locked
    limit v_limit
  ), claimed as (
    update public.profile_moderation_events event_row
    set evidence_retention_claim_id = v_run_id,
        evidence_retention_claimed_at = timezone('utc', now()),
        evidence_retention_attempts = event_row.evidence_retention_attempts + 1,
        evidence_retention_failure = null
    from candidates
    where event_row.id = candidates.id
    returning event_row.id, event_row.evidence_retention_attempts
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', claimed.id,
    'attempts', claimed.evidence_retention_attempts
  )), '[]'::jsonb)
  into v_profiles
  from claimed;

  insert into public.moderation_evidence_retention_runs(
    id, content_claimed, profile_claimed
  ) values (
    v_run_id, jsonb_array_length(v_content), jsonb_array_length(v_profiles)
  );

  return jsonb_build_object(
    'run_id', v_run_id,
    'content', v_content,
    'profiles', v_profiles
  );
end;
$$;

-- CREATE OR REPLACE retains owners. Give an existing distinct definer only its
-- required helper, and fail atomically if the private schema is inaccessible.
do $$
declare
  v_binding record;
  v_owner name;
begin
  for v_binding in select * from (values
    ('private.guard_chat_media_publication_after_denial()',
     'private.has_chat_image_terminal_denial(public.content_moderation_events)'),
    ('public.rpc_service_claim_moderation_evidence_retention(integer, interval)',
     'private.chat_image_evidence_redaction_due(public.content_moderation_events, timestamptz, timestamptz)')
  ) as bindings(existing_function, helper) loop
    select pg_get_userbyid(proowner) into strict v_owner from pg_proc
    where oid = to_regprocedure(v_binding.existing_function);
    if v_owner <> current_user then
      if v_owner in ('anon', 'authenticated', 'service_role')
         or not has_schema_privilege(v_owner, 'private', 'USAGE') then
        raise exception using errcode = '42501', message = 'chat_terminal_retention_definer_incompatible';
      end if;
      execute format('grant execute on function %s to %I', v_binding.helper, v_owner);
    end if;
  end loop;
end;
$$;

commit;
