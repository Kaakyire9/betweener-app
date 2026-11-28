-- Local qualification only. Requires the canonical receipt and identity-helper
-- migrations; no existing client signature or preference default is changed.
-- Do not accidentally make a previously scheduled job runnable when the new
-- retry function appears. Existing jobs are never changed by this migration.
do $$
declare job_exists boolean;
begin
  if to_regclass('cron.job') is not null then
    execute 'select exists(select 1 from cron.job where jobname = $1)'
      into job_exists using 'bmre-chat-preference-cleanup-v1';
    if job_exists then raise exception 'chat_preference_cleanup_cron_name_conflict'; end if;
  end if;
end;
$$;

-- Keep the last assigned value with the pre-existing preference row.  The
-- soft-delete cleanup removes the auxiliary ledger but deliberately retains
-- that row; this floor prevents an old offline snapshot matching again after
-- the ledger is recreated. Existing preferences legitimately begin at zero.
alter table private.chat_read_receipt_preferences
  add column chat_preference_revision bigint not null default 0
  check (chat_preference_revision >= 0);
create table private.chat_read_preference_revision_ledger (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null check (revision > 0)
);
revoke all on private.chat_read_preference_revision_ledger from public, anon, authenticated, service_role;

-- The per-owner counter changes on every sanctioned preference write.
create function private.chat_assign_read_preference_revision()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'DELETE' then
    -- User erasure may cascade here; no historical ledger is kept after erasure.
    if exists (select 1 from auth.users u where u.id = old.user_id) then
      raise exception 'chat_preference_use_setter' using errcode = '42501';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
    raise exception 'chat_preference_owner_immutable' using errcode = '22023';
  end if;
  -- The supported setter takes the advisory lock before acquiring a row lock.
  -- Direct DML is forbidden; it could otherwise invert that lock order.
  if current_setting('app.chat_preference_setter', true) is distinct from 'v1' then
    raise exception 'chat_preference_use_setter' using errcode = '42501';
  end if;
  -- The setter owns the per-owner advisory lock. During an INSERT ... ON
  -- CONFLICT, both INSERT and UPDATE triggers execute; both calculate the
  -- next value from the persisted preference row and therefore agree.
  if tg_op = 'INSERT' then
    select coalesce(max(pref.chat_preference_revision), 0) + 1
      into new.chat_preference_revision
      from private.chat_read_receipt_preferences pref where pref.user_id = new.user_id;
  else
    new.chat_preference_revision := old.chat_preference_revision + 1;
  end if;
  insert into private.chat_read_preference_revision_ledger(user_id, revision)
    values (new.user_id, new.chat_preference_revision)
  on conflict (user_id) do update set revision = excluded.revision;
  return new;
end;
$$;
revoke all on function private.chat_assign_read_preference_revision() from public, anon, authenticated, service_role;
create trigger chat_assign_read_preference_revision
before insert or update or delete on private.chat_read_receipt_preferences
for each row execute function private.chat_assign_read_preference_revision();

-- Retain the legacy signature and result while marking its sanctioned DML.
create or replace function public.rpc_set_chat_read_receipt_preference(p_share_read_receipts boolean)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := auth.uid();
begin
  if actor is null then raise exception 'chat_receipt_auth_required' using errcode = '42501'; end if;
  if p_share_read_receipts is null then raise exception 'chat_receipt_invalid_preference' using errcode = '22023'; end if;
  -- A stalled read transaction must not hold a settings request forever.
  -- Lock timeout aborts the whole request: the client must keep its local
  -- preference fence pending until a later authoritative result is obtained.
  perform set_config('lock_timeout', '3s', true);
  perform pg_advisory_xact_lock(hashtextextended('chat-read-receipts:' || actor::text, 0));
  perform 1 from auth.users u where u.id = actor and u.deleted_at is null for share;
  if not found then raise exception 'chat_receipt_auth_required' using errcode = '42501'; end if;
  perform set_config('app.chat_preference_setter', 'v1', true);
  insert into private.chat_read_receipt_preferences(user_id, share_read_receipts)
    values (actor, p_share_read_receipts)
  on conflict (user_id) do update set share_read_receipts = excluded.share_read_receipts;
  perform set_config('app.chat_preference_setter', '', true);
  return p_share_read_receipts;
end;
$$;

-- A missing preference retains the existing enabled-by-default semantics with
-- revision 0. The shared lock serializes snapshots with the legacy setter.
create function private.chat_read_preference_snapshot(p_recipient uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare v_shared boolean; v_revision bigint; v_preference_revision bigint;
begin
  if p_recipient is null or p_recipient is distinct from auth.uid() then
    raise exception 'chat_receipt_auth_required' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock_shared(hashtextextended('chat-read-receipts:' || p_recipient::text, 0));
  perform 1 from auth.users u where u.id = p_recipient and u.deleted_at is null for share;
  if not found then raise exception 'chat_receipt_auth_required' using errcode = '42501'; end if;
  select pref.share_read_receipts, pref.chat_preference_revision into v_shared, v_preference_revision
    from private.chat_read_receipt_preferences pref where pref.user_id = p_recipient;
  select ledger.revision into v_revision
    from private.chat_read_preference_revision_ledger ledger where ledger.user_id = p_recipient;
  return jsonb_build_object('enabled', coalesce(v_shared, true), 'revision', greatest(coalesce(v_revision, 0), coalesce(v_preference_revision, 0))::text);
end;
$$;
revoke all on function private.chat_read_preference_snapshot(uuid) from public, anon, authenticated, service_role;

create function public.rpc_get_chat_read_preference_snapshot()
returns jsonb language sql security definer set search_path = pg_catalog as $$
  select private.chat_read_preference_snapshot(auth.uid());
$$;
revoke all on function public.rpc_get_chat_read_preference_snapshot() from public, anon, authenticated, service_role;
grant execute on function public.rpc_get_chat_read_preference_snapshot() to authenticated;

-- The guarded path is separate from legacy clients. It returns a single
-- recipient-scoped outcome, while sender UI still follows canonical projection.
-- Do not deploy without reviewing the existing function owner's ACL.
do $$
begin
  if not has_function_privilege(current_user, 'public.rpc_ack_chat_receipts(uuid,uuid[],boolean)', 'EXECUTE')
    or not has_function_privilege(current_user, 'private.chat_pair_can_acknowledge(uuid,uuid)', 'EXECUTE')
    or not has_schema_privilege(current_user, 'private', 'USAGE') then
    raise exception 'guarded_read_owner_missing_required_privileges';
  end if;
  if to_regprocedure('private.chat_dr2_assert_ordinary_write()') is not null then
    if not has_function_privilege(current_user, 'private.chat_dr2_assert_ordinary_write()', 'EXECUTE') then
      raise exception 'guarded_read_owner_missing_dr2_privilege';
    end if;
  end if;
  if to_regprocedure('public.rpc_chat_recovery_generation()') is not null then
    if not has_function_privilege(current_user, 'public.rpc_chat_recovery_generation()', 'EXECUTE') then
      raise exception 'guarded_read_owner_missing_generation_privilege';
    end if;
  end if;
end;
$$;
create function public.rpc_ack_chat_read_if_preference_unchanged(
  p_peer_user_id uuid, p_message_ids uuid[], p_expected_revision text,
  p_expected_generation uuid, p_expected_target uuid
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  recipient uuid := auth.uid();
  preference jsonb;
  current_generation jsonb;
  changed integer;
  canonical_read timestamptz;
begin
  if recipient is null then raise exception 'chat_receipt_auth_required' using errcode = '42501'; end if;
  if p_peer_user_id is null or p_peer_user_id = recipient or p_message_ids is null
    or cardinality(p_message_ids) <> 1 or p_message_ids[1] is null or p_expected_revision is null
    or p_expected_revision !~ '^(0|[1-9][0-9]{0,18})$'
    or p_expected_generation is null or p_expected_target is null then
    raise exception 'chat_receipt_invalid_batch' using errcode = '22023';
  end if;

  -- A restored database may reuse an old preference revision. Only the DR2
  -- head can bind the expected generation and target to this write.
  if to_regprocedure('private.chat_dr2_assert_ordinary_write()') is null
    or to_regprocedure('public.rpc_chat_recovery_generation()') is null then
    raise exception 'CHAT_READ_GENERATION_UNAVAILABLE' using errcode = '42501';
  end if;
  execute 'select private.chat_dr2_assert_ordinary_write()';
  execute 'select public.rpc_chat_recovery_generation()' into current_generation;
  if current_generation->>'state' is distinct from 'normal'
    or current_generation->>'generationId' is distinct from p_expected_generation::text
    or current_generation->>'targetId' is distinct from p_expected_target::text then
    return jsonb_build_object('kind', 'withheld');
  end if;
  -- Match the existing endpoint's ordering: message rows, pair, preference.
  perform m.id from public.messages m
    where m.id = any(p_message_ids) and m.sender_id = p_peer_user_id and m.receiver_id = recipient
      and not m.deleted_for_all order by m.id for no key update;
  if not found or not private.chat_pair_can_acknowledge(p_peer_user_id, recipient) then
    return jsonb_build_object('kind', 'ineligible');
  end if;
  preference := private.chat_read_preference_snapshot(recipient);
  if not (preference->>'enabled')::boolean then
    return jsonb_build_object('kind', 'privacy_suppressed');
  end if;
  if preference->>'revision' <> p_expected_revision then
    return jsonb_build_object('kind', 'withheld');
  end if;
  if exists (select 1 from public.message_hides h where h.user_id = recipient and h.message_id = p_message_ids[1]) then
    return jsonb_build_object('kind', 'ineligible');
  end if;
  select m.recipient_read_at into canonical_read from public.messages m
    where m.id = p_message_ids[1] and m.sender_id = p_peer_user_id and m.receiver_id = recipient
      and not m.deleted_for_all;
  if canonical_read is not null then
    return jsonb_build_object('kind', 'already_confirmed', 'changed', 0);
  end if;
  changed := public.rpc_ack_chat_receipts(p_peer_user_id, p_message_ids, true);
  if changed = 1 then
    return jsonb_build_object('kind', 'submitted', 'changed', 1);
  end if;
  -- A concurrent hide or other eligibility change can turn a zero-row write
  -- into a non-result. Recheck; never infer a read from a zero count.
  if exists (select 1 from public.message_hides h where h.user_id = recipient and h.message_id = p_message_ids[1]) then
    return jsonb_build_object('kind', 'ineligible');
  end if;
  select m.recipient_read_at into canonical_read from public.messages m
    where m.id = p_message_ids[1] and m.sender_id = p_peer_user_id and m.receiver_id = recipient
      and not m.deleted_for_all;
  if canonical_read is not null then
    return jsonb_build_object('kind', 'already_confirmed', 'changed', 0);
  end if;
  return jsonb_build_object('kind', 'uncertain');
end;
$$;
revoke all on function public.rpc_ack_chat_read_if_preference_unchanged(uuid,uuid[],text,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_ack_chat_read_if_preference_unchanged(uuid,uuid[],text,uuid,uuid) to authenticated;

-- New clients fence an uncertain earlier setting with the revision observed at
-- the server. Once one CAS commits, an older request using that revision can
-- no longer overwrite it, even if that request reaches the server much later.
create function public.rpc_set_chat_read_preference_if_revision(
  p_enabled boolean, p_expected_revision text, p_expected_generation uuid, p_expected_target uuid
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := auth.uid(); snapshot jsonb; current_generation jsonb;
begin
  if actor is null then raise exception 'chat_receipt_auth_required' using errcode = '42501'; end if;
  if p_enabled is null or p_expected_revision is null or p_expected_revision !~ '^(0|[1-9][0-9]{0,18})$'
    or p_expected_generation is null or p_expected_target is null then
    raise exception 'chat_receipt_invalid_preference' using errcode = '22023';
  end if;
  if to_regprocedure('private.chat_dr2_assert_ordinary_write()') is null
    or to_regprocedure('public.rpc_chat_recovery_generation()') is null then
    raise exception 'CHAT_READ_GENERATION_UNAVAILABLE' using errcode = '42501';
  end if;
  execute 'select private.chat_dr2_assert_ordinary_write()';
  execute 'select public.rpc_chat_recovery_generation()' into current_generation;
  if current_generation->>'state' is distinct from 'normal'
    or current_generation->>'generationId' is distinct from p_expected_generation::text
    or current_generation->>'targetId' is distinct from p_expected_target::text then
    return jsonb_build_object('kind', 'withheld');
  end if;
  perform set_config('lock_timeout', '3s', true);
  perform pg_advisory_xact_lock(hashtextextended('chat-read-receipts:' || actor::text, 0));
  snapshot := private.chat_read_preference_snapshot(actor);
  if snapshot->>'revision' <> p_expected_revision then
    return jsonb_build_object('kind', 'conflict');
  end if;
  perform public.rpc_set_chat_read_receipt_preference(p_enabled);
  snapshot := private.chat_read_preference_snapshot(actor);
  return jsonb_build_object('kind', 'applied', 'enabled', p_enabled, 'revision', snapshot->>'revision');
end;
$$;
revoke all on function public.rpc_set_chat_read_preference_if_revision(boolean,text,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_set_chat_read_preference_if_revision(boolean,text,uuid,uuid) to authenticated;

-- Account deletion is an Auth API call outside the database transaction. This
-- job is committed BEFORE that call and survives a lost response, crash or
-- sign-out. A job never adopts a later generation or later preference revision.
create table private.chat_read_preference_cleanup_jobs (
  -- Keep a completed revision tombstone even if audit-request retention later
  -- removes the request row. Hard Auth erasure still cascades by owner_id.
  request_id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  generation_id uuid not null,
  target_id uuid not null,
  expected_revision bigint not null check (expected_revision >= 0),
  -- NULL means unread revision infrastructure was not installed at capture.
  expected_unread_revision bigint check (expected_unread_revision >= 0),
  request_time timestamptz not null,
  state text not null default 'pending' check (state in ('pending', 'completed', 'superseded')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz
);
alter table private.chat_read_preference_cleanup_jobs enable row level security;
revoke all on private.chat_read_preference_cleanup_jobs from public, anon, authenticated, service_role;
create index chat_read_preference_cleanup_due_idx on private.chat_read_preference_cleanup_jobs(next_attempt_at, request_id)
  where state = 'pending';

-- Serialize creation of a newer deletion request with an older cleanup. This
-- is an application-owned table, not a trigger on the managed Auth schema.
create function private.chat_lock_deletion_request_owner()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.user_id is not null then
    perform set_config('lock_timeout', '15s', true);
    perform pg_advisory_xact_lock(hashtextextended('chat-read-receipts:' || new.user_id::text, 0));
  end if;
  return new;
end;
$$;
revoke all on function private.chat_lock_deletion_request_owner() from public, anon, authenticated, service_role;
create trigger chat_lock_deletion_request_owner before insert on public.account_deletion_requests
  for each row execute function private.chat_lock_deletion_request_owner();

-- Must be called while the caller owns the ordinary DR2 writer lock.
create function private.chat_preference_cleanup_generation()
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare generation jsonb;
begin
  if to_regprocedure('private.chat_dr2_assert_ordinary_write()') is null
    or to_regprocedure('private.chat_feed_active_generation()') is null then
    raise exception 'CHAT_CLEANUP_GENERATION_UNAVAILABLE' using errcode = '42501';
  end if;
  execute 'select private.chat_dr2_assert_ordinary_write()';
  execute 'select to_jsonb(private.chat_feed_active_generation())' into generation;
  if nullif(generation->>'generation_id','') is null or nullif(generation->>'target_id','') is null then
    raise exception 'CHAT_CLEANUP_GENERATION_UNAVAILABLE' using errcode = '42501';
  end if;
  return generation;
end;
$$;
revoke all on function private.chat_preference_cleanup_generation() from public, anon, authenticated, service_role;

create function public.rpc_prepare_chat_preference_cleanup(p_request_id uuid, p_generation_id uuid, p_target_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare request public.account_deletion_requests%rowtype; generation jsonb; existing private.chat_read_preference_cleanup_jobs%rowtype; revision bigint; unread_revision bigint;
begin
  if coalesce(auth.jwt()->>'role', '') <> 'service_role' then
    raise exception 'ACCOUNT_DELETION_SERVICE_REQUIRED' using errcode = '42501';
  end if;
  if p_request_id is null or p_generation_id is null or p_target_id is null then
    raise exception 'ACCOUNT_DELETION_REQUEST_INVALID' using errcode = '22023';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'CHAT_CLEANUP_REQUIRES_READ_COMMITTED' using errcode = '25000';
  end if;
  perform set_config('lock_timeout', '15s', true);
  generation := private.chat_preference_cleanup_generation();
  if generation->>'generation_id' is distinct from p_generation_id::text
    or generation->>'target_id' is distinct from p_target_id::text then
    raise exception 'CHAT_CLEANUP_GENERATION_MISMATCH' using errcode = '22023';
  end if;
  select * into request from public.account_deletion_requests where id = p_request_id;
  if not found or request.user_id is null or request.status <> 'requested' then
    raise exception 'ACCOUNT_DELETION_REQUEST_INVALID' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('chat-read-receipts:' || request.user_id::text, 0));
  perform 1 from public.account_deletion_requests r where r.id=p_request_id and r.user_id=request.user_id
    and r.requested_at=request.requested_at and r.status='requested' for update;
  if not found then raise exception 'ACCOUNT_DELETION_REQUEST_INVALID' using errcode = '22023'; end if;
  select * into existing from private.chat_read_preference_cleanup_jobs where request_id = p_request_id for update;
  if found then
    if (existing.owner_id, existing.generation_id, existing.target_id) <> (request.user_id,p_generation_id,p_target_id) then
      raise exception 'ACCOUNT_DELETION_REQUEST_CONFLICT' using errcode = '22023';
    end if;
    return jsonb_build_object('state',existing.state);
  end if;
  perform 1 from auth.users where id = request.user_id and deleted_at is null for share;
  if not found then raise exception 'ACCOUNT_DELETION_REQUEST_INVALID' using errcode = '22023'; end if;
  select greatest(coalesce((select l.revision from private.chat_read_preference_revision_ledger l where l.user_id=request.user_id),0),
    coalesce((select p.chat_preference_revision from private.chat_read_receipt_preferences p where p.user_id=request.user_id),0)) into revision;
  perform pg_advisory_xact_lock(hashtextextended('chat-unread-revision:' || request.user_id::text, 0));
  if to_regclass('private.chat_private_unread_revision') is not null then
    execute 'select coalesce((select revision from private.chat_private_unread_revision where owner_user_id=$1),0)'
      into unread_revision using request.user_id;
  end if;
  insert into private.chat_read_preference_cleanup_jobs(request_id,owner_id,generation_id,target_id,expected_revision,expected_unread_revision,request_time)
    values(p_request_id,request.user_id,p_generation_id,p_target_id,revision,unread_revision,request.requested_at);
  return jsonb_build_object('state','pending');
end;
$$;
revoke all on function public.rpc_prepare_chat_preference_cleanup(uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.rpc_prepare_chat_preference_cleanup(uuid,uuid,uuid) to service_role;

create function private.process_chat_preference_cleanup(p_request_id uuid)
returns text language plpgsql security definer set search_path = pg_catalog as $$
declare job private.chat_read_preference_cleanup_jobs%rowtype; generation jsonb; revision bigint; unread_revision bigint; has_unread boolean;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'CHAT_CLEANUP_REQUIRES_READ_COMMITTED' using errcode = '25000';
  end if;
  perform set_config('lock_timeout', '15s', true);
  generation := private.chat_preference_cleanup_generation();
  select * into job from private.chat_read_preference_cleanup_jobs where request_id=p_request_id;
  if not found then raise exception 'ACCOUNT_DELETION_REQUEST_INVALID' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('chat-read-receipts:' || job.owner_id::text, 0));
  select * into job from private.chat_read_preference_cleanup_jobs where request_id=p_request_id for update;
  if not found then raise exception 'ACCOUNT_DELETION_REQUEST_INVALID' using errcode = '22023'; end if;
  if job.state <> 'pending' then return job.state; end if;
  if generation->>'generation_id' is distinct from job.generation_id::text
    or generation->>'target_id' is distinct from job.target_id::text then
    update private.chat_read_preference_cleanup_jobs set state='superseded' where request_id=p_request_id;
    return 'superseded';
  end if;
  perform 1 from public.account_deletion_requests r where r.id=job.request_id and r.user_id=job.owner_id
    and r.requested_at=job.request_time for share;
  if not found then
    update private.chat_read_preference_cleanup_jobs set state='superseded' where request_id=p_request_id;
    return 'superseded';
  end if;
  -- A later or same-time ambiguous deletion request invalidates this job.
  if exists (select 1 from public.account_deletion_requests r where r.user_id=job.owner_id and r.id<>job.request_id
      and r.requested_at>=job.request_time) then
    update private.chat_read_preference_cleanup_jobs set state='superseded' where request_id=p_request_id;
    return 'superseded';
  end if;
  perform 1 from auth.users where id=job.owner_id and deleted_at is not null for share;
  if not found then return 'pending'; end if;
  select greatest(coalesce((select l.revision from private.chat_read_preference_revision_ledger l where l.user_id=job.owner_id),0),
    coalesce((select p.chat_preference_revision from private.chat_read_receipt_preferences p where p.user_id=job.owner_id),0)) into revision;
  if revision <> job.expected_revision then
    update private.chat_read_preference_cleanup_jobs set state='superseded' where request_id=p_request_id;
    return 'superseded';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('chat-unread-revision:' || job.owner_id::text, 0));
  has_unread := to_regclass('private.chat_private_unread_revision') is not null;
  if has_unread <> (job.expected_unread_revision is not null) then
    update private.chat_read_preference_cleanup_jobs set state='superseded' where request_id=p_request_id;
    return 'superseded';
  end if;
  if has_unread then
    execute 'select coalesce((select revision from private.chat_private_unread_revision where owner_user_id=$1),0)'
      into unread_revision using job.owner_id;
    if unread_revision <> job.expected_unread_revision then
      update private.chat_read_preference_cleanup_jobs set state='superseded' where request_id=p_request_id;
      return 'superseded';
    end if;
    execute 'delete from private.chat_private_unread_revision where owner_user_id=$1 and revision=$2'
      using job.owner_id, unread_revision;
  end if;
  delete from private.chat_read_preference_revision_ledger where user_id=job.owner_id;
  update private.chat_read_preference_cleanup_jobs set state='completed',completed_at=clock_timestamp() where request_id=p_request_id;
  return 'completed';
end;
$$;
revoke all on function private.process_chat_preference_cleanup(uuid) from public, anon, authenticated, service_role;

-- A bounded sweep isolates failures per job. Only fixed result categories are
-- retained; no user content, token or error text is stored.
create function private.retry_chat_preference_cleanup_jobs()
returns integer language plpgsql security definer set search_path = pg_catalog as $$
declare pending record; handled integer := 0; result text;
begin
  perform set_config('lock_timeout', '15s', true);
  for pending in select request_id from private.chat_read_preference_cleanup_jobs
    where state='pending' and next_attempt_at<=clock_timestamp() order by next_attempt_at,request_id limit 2 loop
    begin
      result := private.process_chat_preference_cleanup(pending.request_id);
      if result='pending' then
        update private.chat_read_preference_cleanup_jobs set attempts=attempts+1,next_attempt_at=clock_timestamp()+interval '5 minutes'
          where request_id=pending.request_id and state='pending';
      end if;
      handled := handled+1;
    exception when others then
      update private.chat_read_preference_cleanup_jobs set attempts=attempts+1,next_attempt_at=clock_timestamp()+interval '5 minutes'
        where request_id=pending.request_id and state='pending';
    end;
  end loop;
  return handled;
end;
$$;
revoke all on function private.retry_chat_preference_cleanup_jobs() from public, anon, authenticated, service_role;

create function public.rpc_retry_chat_preference_cleanup_jobs()
returns integer language plpgsql security definer set search_path = pg_catalog as $$
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then
    raise exception 'ACCOUNT_DELETION_SERVICE_REQUIRED' using errcode = '42501';
  end if;
  return private.retry_chat_preference_cleanup_jobs();
end;
$$;
revoke all on function public.rpc_retry_chat_preference_cleanup_jobs() from public, anon, authenticated, service_role;
grant execute on function public.rpc_retry_chat_preference_cleanup_jobs() to service_role;

-- The existing endpoint cannot operate without a prepared, exact-owner job.
create function public.rpc_clear_deleted_chat_preference_revision(p_request_id uuid, p_owner_id uuid)
returns void language plpgsql security definer set search_path = pg_catalog as $$
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then
    raise exception 'ACCOUNT_DELETION_SERVICE_REQUIRED' using errcode = '42501';
  end if;
  if not exists(select 1 from private.chat_read_preference_cleanup_jobs j where j.request_id=p_request_id and j.owner_id=p_owner_id) then
    raise exception 'ACCOUNT_DELETION_REQUEST_INVALID' using errcode = '22023';
  end if;
  if private.process_chat_preference_cleanup(p_request_id) <> 'completed' then
    raise exception 'ACCOUNT_DELETION_CLEANUP_PENDING' using errcode = '55000';
  end if;
end;
$$;
revoke all on function public.rpc_clear_deleted_chat_preference_revision(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.rpc_clear_deleted_chat_preference_revision(uuid,uuid) to service_role;

-- No scheduler is registered here. Enabling automatic retries requires a
-- separate reviewed lifecycle and cross-service recovery qualification.
