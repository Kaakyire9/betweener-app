-- Publication and retention share the existing sender/client-message lock.
-- Service-published assets survive a failed or ambiguous Edge attempt so a
-- later attempt can reconcile the same immutable data and canonical message.
begin;

do $$
begin
  if to_regprocedure('private.chat_enforce_attachment_publication_consent()') is null
    or to_regprocedure('private.enforce_chat_client_message_write_v1()') is null
    or to_regclass('public.chat_image_moderation_receipts') is null
    or not exists (
      select 1 from pg_catalog.pg_policy where polrelid = 'storage.objects'::regclass
        and polname = 'v1.2 members stage own chat attachments'
    ) then
    raise exception 'Apply v1.2 media prerequisites and Chat M1.2 authority before media publication recovery';
  end if;
end;
$$;

alter table public.approved_chat_media_objects
add column last_revalidated_at timestamptz;

create or replace function public.rpc_service_register_approved_chat_media(
  p_sender_id uuid,
  p_receiver_id uuid,
  p_client_message_id text,
  p_attachment_id uuid,
  p_variant text,
  p_object_path text,
  p_sha256 text,
  p_byte_size bigint,
  p_mime_type text
)
returns boolean
language plpgsql
security definer
set search_path = public, storage, auth, pg_catalog
as $$
declare
  v_existing public.approved_chat_media_objects%rowtype;
  v_object storage.objects%rowtype;
  v_extension text;
  v_expected_path text;
  v_object_size bigint;
  v_object_mime text;
begin
  if auth.role() is distinct from 'service_role'
     and not (session_user = 'postgres' and current_user = 'postgres') then
    raise exception using errcode = '42501', message = 'AUTH_REQUIRED';
  end if;
  if p_sender_id is null
     or p_receiver_id is null
     or p_attachment_id is null
     or nullif(btrim(coalesce(p_client_message_id, '')), '') is null
     or char_length(p_client_message_id) > 160
     or p_client_message_id !~ '^[A-Za-z0-9._-]+$'
     or p_variant not in ('original', 'preview')
     or p_sha256 !~ '^[0-9a-f]{64}$'
     or p_byte_size <= 0 or p_byte_size > 15728640
     or p_mime_type not in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')
     or (p_variant = 'preview' and p_mime_type <> 'image/jpeg') then
    raise exception using errcode = '22023', message = 'INVALID_APPROVED_CHAT_MEDIA';
  end if;

  v_extension := case p_mime_type
    when 'image/png' then 'png'
    when 'image/webp' then 'webp'
    when 'image/gif' then 'gif'
    else 'jpg'
  end;
  v_expected_path := p_sender_id::text || '/' || p_receiver_id::text || '/'
    || p_client_message_id || '/' || p_attachment_id::text || '-'
    || case when p_variant = 'preview' then 'preview-' else '' end
    || p_sha256 || '.' || v_extension;
  if p_object_path is distinct from v_expected_path then
    raise exception using errcode = '22023', message = 'INVALID_APPROVED_CHAT_MEDIA_PATH';
  end if;

  -- Use the same publication key as finalization, cancellation and orphan scheduling.
  perform pg_advisory_xact_lock(hashtextextended(p_sender_id::text || ':' || p_client_message_id, 0));
  if exists (
    select 1 from public.chat_attachment_cleanup_queue cleanup
    where cleanup.bucket_id = 'chat-media' and cleanup.storage_path = p_object_path
  ) then
    raise exception using errcode = '22023', message = 'attachment_upload_expired';
  end if;

  select object_row.* into v_object
  from storage.objects object_row
  where object_row.bucket_id = 'chat-media'
    and object_row.name = p_object_path;
  v_object_size := case
    when coalesce(v_object.metadata->>'size', '') ~ '^[0-9]+$'
      then (v_object.metadata->>'size')::bigint
    else null
  end;
  v_object_mime := lower(split_part(coalesce(
    v_object.metadata->>'mimetype',
    v_object.metadata->>'contentType',
    ''
  ), ';', 1));
  if v_object.id is null
     or v_object_size is distinct from p_byte_size
     or v_object_mime is distinct from p_mime_type then
    raise exception using errcode = '23514', message = 'APPROVED_CHAT_MEDIA_OBJECT_MISMATCH';
  end if;

  select * into v_existing
  from public.approved_chat_media_objects approved
  where approved.object_path = p_object_path;
  if found then
    if v_existing.sender_id <> p_sender_id
       or v_existing.receiver_id <> p_receiver_id
       or v_existing.client_message_id <> p_client_message_id
       or v_existing.attachment_id <> p_attachment_id
       or v_existing.variant <> p_variant
       or v_existing.sha256 <> p_sha256
       or v_existing.byte_size <> p_byte_size
       or v_existing.mime_type <> p_mime_type then
      raise exception using errcode = '23505', message = 'APPROVED_CHAT_MEDIA_CONFLICT';
    end if;
    -- The service revalidated the same bytes and metadata for a live attempt.
    update public.approved_chat_media_objects
    set last_revalidated_at = clock_timestamp()
    where object_path = p_object_path;
    return true;
  end if;

  insert into public.approved_chat_media_objects(
    object_path, sender_id, receiver_id, client_message_id, attachment_id,
    variant, sha256, byte_size, mime_type
  ) values (
    p_object_path, p_sender_id, p_receiver_id, p_client_message_id,
    p_attachment_id, p_variant, p_sha256, p_byte_size, p_mime_type
  );
  return true;
end;
$$;

revoke all on function public.rpc_service_register_approved_chat_media(
  uuid, uuid, text, uuid, text, text, text, bigint, text
) from public, anon, authenticated;
grant execute on function public.rpc_service_register_approved_chat_media(
  uuid, uuid, text, uuid, text, text, text, bigint, text
) to service_role;

create index if not exists view_once_moderation_receipts_pending_path_idx
on public.view_once_moderation_receipts(encrypted_storage_path)
where finalized_at is null;

create function private.chat_media_has_retained_reference(p_bucket_id text, p_storage_path text)
returns boolean
language sql stable
set search_path = pg_catalog
as $$
  select exists (
    select 1
    from public.message_attachments attachment
    join public.messages message on message.id = attachment.message_id
    where message.deleted_for_all is not true and message.deleted_at is null
      and attachment.deleted_at is null and attachment.lifecycle_status not in ('deleted', 'expired')
      and (
        (attachment.bucket_id = p_bucket_id and attachment.storage_path = p_storage_path)
        or (coalesce(attachment.preview_bucket_id, 'chat-media') = p_bucket_id
          and attachment.preview_storage_path = p_storage_path)
      )
  ) or exists (
    select 1 from public.messages message
    where message.deleted_for_all is not true and message.deleted_at is null
      and (
        (p_bucket_id = 'chat-media' and
          p_storage_path in (message.storage_path, message.encrypted_media_path))
        or (p_bucket_id = 'voice-messages' and message.audio_path = p_storage_path)
      )
  ) or (p_bucket_id = 'chat-media' and exists (
    select 1 from public.view_once_moderation_receipts receipt
    where receipt.encrypted_storage_path = p_storage_path
      and receipt.finalized_at is null and receipt.expires_at > statement_timestamp()
  ));
$$;

revoke all on function private.chat_media_has_retained_reference(text, text)
  from public, anon, authenticated, service_role;
grant execute on function private.chat_media_has_retained_reference(text, text) to postgres;

-- Untyped historical references have no safe automated deletion evidence.
-- Use only a dedicated staging bucket, server-published paths, or a
-- server-owned cancellation/abandonment record for the exact namespace.
create function private.chat_media_orphan_has_authority(p_bucket_id text, p_storage_path text)
returns boolean
language plpgsql stable
set search_path = pg_catalog
as $$
declare
  v_parts text[] := string_to_array(p_storage_path, '/');
  v_uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if p_storage_path is null or cardinality(v_parts) < 4
    or v_parts[1] !~ v_uuid_pattern or v_parts[2] !~ v_uuid_pattern
    or v_parts[3] !~ '^[A-Za-z0-9._-]{1,160}$' then
    return false;
  end if;
  if p_bucket_id = 'chat-attachment-staging-v1-2' then return true; end if;
  if p_bucket_id not in ('chat-media', 'voice-messages') then return false; end if;

  return (p_bucket_id = 'chat-media' and (
    exists (
      select 1 from public.approved_chat_media_objects approval
      where approval.object_path = p_storage_path
    ) or (
      cardinality(v_parts) = 4
      and v_parts[4] ~ '^[0-9a-f-]{36}-(preview-)?[0-9a-f]{64}\.(jpg|png|webp|gif)$'
      and not exists (
        select 1 from storage.objects object
        where object.bucket_id = p_bucket_id and object.name = p_storage_path
          and coalesce(object.owner_id::text, to_jsonb(object)->>'owner') is not null
      )
    )
  )) or exists (
    select 1 from public.chat_attachment_cancellations cancellation
    where cancellation.sender_id = v_parts[1]::uuid and cancellation.receiver_id = v_parts[2]::uuid
      and cancellation.client_message_id = v_parts[3]
  ) or exists (
    select 1 from public.chat_attachment_finalization_keys finalization
    where finalization.sender_id = v_parts[1]::uuid and finalization.client_message_id = v_parts[3]
      and finalization.status = 'abandoned' and finalization.request_payload->>'receiverId' = v_parts[2]
  );
end;
$$;

revoke all on function private.chat_media_orphan_has_authority(text, text)
  from public, anon, authenticated, service_role;
grant execute on function private.chat_media_orphan_has_authority(text, text) to postgres;

-- Store an exact-path cleanup reservation before the asynchronous Storage
-- deletion. Never publish an object once retention owns that path. A sender
-- can still start a new publication using a distinct local message identity.
create function private.chat_guard_media_cleanup_reservation()
returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if new.lifecycle_status <> 'ready' then return new; end if;
  if tg_op = 'UPDATE' and old.lifecycle_status = 'ready'
    and (new.bucket_id, new.storage_path, new.preview_bucket_id, new.preview_storage_path)
      is not distinct from
        (old.bucket_id, old.storage_path, old.preview_bucket_id, old.preview_storage_path) then
    return new;
  end if;

  -- Older single-item SQL takes the pair lock when inserting the message
  -- before it reaches this trigger. A competing lock must cause a retry
  -- instead of waiting with that pair lock and inverting the lock order.
  if not pg_try_advisory_xact_lock(hashtextextended(new.sender_id::text || ':' || new.client_message_id, 0)) then
    raise exception using errcode = '40001', message = 'attachment_publication_busy';
  end if;
  if exists (
    select 1 from public.chat_attachment_cancellations cancellation
    where cancellation.sender_id = new.sender_id and cancellation.client_message_id = new.client_message_id
  ) then
    raise exception using errcode = '22023', message = 'attachment_batch_cancelled';
  end if;
  if exists (
    select 1 from public.chat_media_album_item_cancellations cancellation
    where cancellation.sender_id = new.sender_id and cancellation.client_message_id = new.client_message_id
      and cancellation.attachment_id = new.id
  ) then
    raise exception using errcode = '22023', message = 'attachment_album_item_cancelled';
  end if;
  if exists (
    select 1 from public.chat_attachment_cleanup_queue cleanup
    where (cleanup.bucket_id = new.bucket_id and cleanup.storage_path = new.storage_path)
      or (cleanup.bucket_id = coalesce(new.preview_bucket_id, 'chat-media')
        and cleanup.storage_path = new.preview_storage_path)
  ) then
    raise exception using errcode = '22023', message = 'attachment_upload_expired';
  end if;
  return new;
end;
$$;

revoke all on function private.chat_guard_media_cleanup_reservation()
  from public, anon, authenticated, service_role;
create trigger chat_guard_media_cleanup_reservation
before insert or update of lifecycle_status, bucket_id, storage_path, preview_bucket_id, preview_storage_path
on public.message_attachments
for each row execute function private.chat_guard_media_cleanup_reservation();

create or replace function public.rpc_schedule_orphaned_chat_attachments(p_limit integer default 100)
returns integer
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  candidate record;
  v_cutoff timestamptz := clock_timestamp() - interval '24 hours';
  v_inserted integer;
  v_scheduled integer := 0;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;

  for candidate in
    select object.bucket_id, object.name, split_part(object.name, '/', 1) as sender_id,
      split_part(object.name, '/', 3) as client_message_id
    from storage.objects object
    where object.bucket_id in ('chat-media', 'voice-messages', 'chat-attachment-staging-v1-2')
      and object.created_at < v_cutoff
      and private.chat_media_orphan_has_authority(object.bucket_id, object.name)
      and not private.chat_media_has_retained_reference(object.bucket_id, object.name)
      and not exists (
        select 1 from public.chat_attachment_cleanup_queue cleanup
        where cleanup.bucket_id = object.bucket_id and cleanup.storage_path = object.name
      )
      and not exists (
        select 1 from public.approved_chat_media_objects approval
        where object.bucket_id = 'chat-media' and approval.object_path = object.name
          and coalesce(approval.last_revalidated_at, approval.approved_at) >= v_cutoff
      )
    order by object.created_at, object.id
    limit greatest(1, least(coalesce(p_limit, 100), 500))
  loop
    continue when not pg_try_advisory_xact_lock(
      hashtextextended(candidate.sender_id || ':' || candidate.client_message_id, 0)
    );

    -- A publication or a verified replay can commit between enumeration and
    -- acquiring the lock. Check again with the lock before reserving a path.
    if private.chat_media_orphan_has_authority(candidate.bucket_id, candidate.name)
      and not private.chat_media_has_retained_reference(candidate.bucket_id, candidate.name)
      and not exists (
        select 1 from public.approved_chat_media_objects approval
        where candidate.bucket_id = 'chat-media' and approval.object_path = candidate.name
          and coalesce(approval.last_revalidated_at, approval.approved_at) >= v_cutoff
      ) then
      insert into public.chat_attachment_cleanup_queue (bucket_id, storage_path, reason, delete_after)
      values (candidate.bucket_id, candidate.name, 'orphaned', clock_timestamp())
      on conflict on constraint chat_attachment_cleanup_queue_bucket_id_storage_path_key do nothing;
      get diagnostics v_inserted = row_count;
      v_scheduled := v_scheduled + v_inserted;
    end if;
  end loop;

  return v_scheduled;
end;
$$;

create or replace function public.rpc_claim_chat_attachment_cleanup(p_limit integer default 50)
returns table (queue_id bigint, attachment_id uuid, bucket_id text, storage_path text, reason text)
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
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
    select cleanup.id
    from public.chat_attachment_cleanup_queue cleanup
    where (cleanup.status in ('scheduled', 'failed') or (
      cleanup.status = 'processing'
      and cleanup.processing_started_at < statement_timestamp() - interval '15 minutes'
    ))
      and cleanup.delete_after <= clock_timestamp()
      and cleanup.attempts < 12
      and (cleanup.processing_started_at is null or
        cleanup.processing_started_at < clock_timestamp() - interval '15 minutes')
      and (cleanup.reason <> 'orphaned'
        or (private.chat_media_orphan_has_authority(cleanup.bucket_id, cleanup.storage_path)
          and not private.chat_media_has_retained_reference(cleanup.bucket_id, cleanup.storage_path)))
    order by cleanup.delete_after, cleanup.id
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 50), 200))
  ), updated as (
    update public.chat_attachment_cleanup_queue cleanup
    set status = 'processing', attempts = cleanup.attempts + 1,
      processing_started_at = clock_timestamp(), updated_at = clock_timestamp()
    from claimed where cleanup.id = claimed.id
    returning cleanup.*
  )
  select updated.id, updated.attachment_id, updated.bucket_id, updated.storage_path, updated.reason
  from updated;
end;
$$;

revoke all on function public.rpc_schedule_orphaned_chat_attachments(integer),
  public.rpc_claim_chat_attachment_cleanup(integer) from public, anon, authenticated;
grant execute on function public.rpc_schedule_orphaned_chat_attachments(integer),
  public.rpc_claim_chat_attachment_cleanup(integer) to service_role;

commit;
