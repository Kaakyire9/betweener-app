-- Local candidate only. A deployment must quiesce all legacy retention workers
-- before enabling the fenced worker: the legacy direct UPDATE is not fenced.
begin;

alter table public.chat_attachment_cleanup_queue add column claim_token uuid;

-- Existing queue writers reschedule rows without knowing about claim_token.
-- Invalidate an unchanged token when the claim or its target is changed.
create function private.invalidate_chat_cleanup_claim() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if new.status <> 'processing' then
    new.claim_token := null;
  elsif new.claim_token is not distinct from old.claim_token and (
    new.status is distinct from old.status
    or new.processing_started_at is distinct from old.processing_started_at
    or new.attachment_id is distinct from old.attachment_id
    or new.bucket_id is distinct from old.bucket_id
    or new.storage_path is distinct from old.storage_path
    or new.reason is distinct from old.reason
    or new.delete_after is distinct from old.delete_after
  ) then
    new.claim_token := null;
  end if;
  return new;
end;
$$;
revoke all on function private.invalidate_chat_cleanup_claim() from public, anon, authenticated;
create trigger invalidate_chat_cleanup_claim
before update on public.chat_attachment_cleanup_queue
for each row execute function private.invalidate_chat_cleanup_claim();

create function public.rpc_claim_chat_attachment_cleanup_fenced(p_limit integer default 50)
returns table (queue_id bigint, attachment_id uuid, bucket_id text, storage_path text, reason text, claim_token uuid)
language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform private.chat_dr2_assert_ordinary_write();
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  update public.chat_attachment_cleanup_queue cleanup
  set status = 'dead_letter', processing_started_at = null,
      last_error = 'cleanup_lease_expired', updated_at = clock_timestamp()
  where cleanup.status = 'processing' and cleanup.attempts >= 12
    and cleanup.processing_started_at < statement_timestamp() - interval '15 minutes';

  return query
  with claimed as (
    select cleanup.id from public.chat_attachment_cleanup_queue cleanup
    where (cleanup.status in ('scheduled', 'failed') or (
      cleanup.status = 'processing'
      and cleanup.processing_started_at < statement_timestamp() - interval '15 minutes'
    )) and cleanup.delete_after <= clock_timestamp() and cleanup.attempts < 12
      and (cleanup.processing_started_at is null or
        cleanup.processing_started_at < clock_timestamp() - interval '15 minutes')
      and (cleanup.reason <> 'orphaned' or (
        private.chat_media_orphan_has_authority(cleanup.bucket_id, cleanup.storage_path)
        and not private.chat_media_has_retained_reference(cleanup.bucket_id, cleanup.storage_path)))
    order by cleanup.delete_after, cleanup.id
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 50), 200))
  ), updated as (
    update public.chat_attachment_cleanup_queue cleanup
    set status = 'processing', attempts = cleanup.attempts + 1,
      processing_started_at = clock_timestamp(), claim_token = gen_random_uuid(),
      updated_at = clock_timestamp()
    from claimed where cleanup.id = claimed.id returning cleanup.*
  )
  select updated.id, updated.attachment_id, updated.bucket_id, updated.storage_path,
    updated.reason, updated.claim_token from updated;
end;
$$;

create function public.rpc_chat_attachment_cleanup_claim_is_current_fenced(p_queue_id bigint, p_claim_token uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform private.chat_dr2_require_ordinary();
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  return exists (select 1 from public.chat_attachment_cleanup_queue q
    where q.id = p_queue_id and q.status = 'processing' and q.claim_token = p_claim_token
      and q.processing_started_at >= clock_timestamp() - interval '15 minutes');
end;
$$;

create function public.rpc_complete_chat_attachment_cleanup_fenced(p_queue_id bigint, p_claim_token uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_attachment_id uuid;
  v_message_id uuid;
  v_reason text;
  v_now timestamptz;
  v_completed boolean := false;
  v_previous_lock_timeout text;
begin
  perform private.chat_dr2_assert_ordinary_write();
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  v_previous_lock_timeout := current_setting('lock_timeout');
  -- Some legacy writers take queue and message locks in the opposite order.
  -- Do not wait on the principal rows. A short local timeout also bounds waits
  -- on rows reached by attachment triggers, including preview-cleanup upserts.
  -- The exception subtransaction rolls back updates, locks and the local GUC.
  <<settle>>
  begin
    perform set_config('lock_timeout', '100ms', true);
    select q.attachment_id, a.message_id into v_attachment_id, v_message_id
    from public.chat_attachment_cleanup_queue q
    left join public.message_attachments a on a.id = q.attachment_id
    where q.id = p_queue_id;
    if not found then raise sqlstate 'PZ001' using message = 'cleanup_unsettled'; end if;
    if v_attachment_id is not null then
      if v_message_id is null then raise sqlstate 'PZ001' using message = 'cleanup_unsettled'; end if;
      perform 1 from public.messages m where m.id = v_message_id for update nowait;
      if not found then raise sqlstate 'PZ001' using message = 'cleanup_unsettled'; end if;
      perform 1 from public.message_attachments a
        where a.id = v_attachment_id and a.message_id = v_message_id for update nowait;
      if not found then raise sqlstate 'PZ001' using message = 'cleanup_unsettled'; end if;
    end if;
    select q.reason into v_reason from public.chat_attachment_cleanup_queue q
    where q.id = p_queue_id and q.attachment_id is not distinct from v_attachment_id
      and q.status = 'processing' and q.claim_token = p_claim_token
      and q.processing_started_at >= clock_timestamp() - interval '15 minutes'
    for update nowait;
    if not found then raise sqlstate 'PZ001' using message = 'cleanup_unsettled'; end if;
    v_now := clock_timestamp();
    update public.chat_attachment_cleanup_queue q
    set status = 'deleted', deleted_at = v_now, processing_started_at = null,
      last_error = null, updated_at = v_now
    where q.id = p_queue_id and q.attachment_id is not distinct from v_attachment_id
      and q.status = 'processing' and q.claim_token = p_claim_token
      and q.processing_started_at >= clock_timestamp() - interval '15 minutes';
    if not found then raise sqlstate 'PZ001' using message = 'cleanup_unsettled'; end if;
    if v_attachment_id is not null then
      update public.message_attachments a
      set lifecycle_status = case when v_reason = 'view_once_consumed' then 'expired' else 'deleted' end,
        deleted_at = v_now, updated_at = v_now
      where a.id = v_attachment_id and a.message_id = v_message_id;
      if not found then raise exception 'cleanup_attachment_changed'; end if;
    end if;
    v_completed := true;
  exception
    when sqlstate 'PZ001' or lock_not_available or deadlock_detected then
      v_completed := false;
  end settle;
  perform set_config('lock_timeout', v_previous_lock_timeout, true);
  return v_completed;
end;
$$;

create function public.rpc_fail_chat_attachment_cleanup_fenced(p_queue_id bigint, p_claim_token uuid, p_error text)
returns text language plpgsql security definer set search_path = pg_catalog as $$
declare v_status text;
begin
  perform private.chat_dr2_assert_ordinary_write();
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  update public.chat_attachment_cleanup_queue q
  set status = case when q.attempts >= 12 then 'dead_letter' else 'failed' end,
    processing_started_at = null, last_error = left(coalesce(p_error, 'delete_failed'), 500),
    updated_at = clock_timestamp()
  where q.id = p_queue_id and q.status = 'processing' and q.claim_token = p_claim_token
    and q.processing_started_at >= clock_timestamp() - interval '15 minutes'
  returning q.status into v_status;
  return coalesce(v_status, 'stale');
end;
$$;

revoke all on function public.rpc_claim_chat_attachment_cleanup_fenced(integer),
  public.rpc_chat_attachment_cleanup_claim_is_current_fenced(bigint, uuid),
  public.rpc_complete_chat_attachment_cleanup_fenced(bigint, uuid),
  public.rpc_fail_chat_attachment_cleanup_fenced(bigint, uuid, text)
  from public, anon, authenticated;
grant execute on function public.rpc_claim_chat_attachment_cleanup_fenced(integer),
  public.rpc_chat_attachment_cleanup_claim_is_current_fenced(bigint, uuid),
  public.rpc_complete_chat_attachment_cleanup_fenced(bigint, uuid),
  public.rpc_fail_chat_attachment_cleanup_fenced(bigint, uuid, text) to service_role;

commit;
