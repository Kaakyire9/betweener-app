begin;

create index if not exists idx_chat_attachments_preview_lookup
on public.message_attachments ((coalesce(preview_bucket_id, 'chat-media')), preview_storage_path)
where preview_storage_path is not null;

-- Upload authority belongs to an eligible sender. Upload paths do not grant
-- the receiver access before a corresponding message is published.
create function public.can_stage_chat_storage_object(
  p_bucket_id text,
  p_object_name text,
  p_sender_id uuid
)
returns boolean
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  v_folders text[] := storage.foldername(p_object_name);
begin
  if p_sender_id is null or p_sender_id is distinct from auth.uid()
     or p_bucket_id is null
     or p_bucket_id not in ('chat-media', 'voice-messages', 'chat-attachment-staging-v1-2', 'view-once-moderation')
     or v_folders[1] is distinct from p_sender_id::text
     or v_folders[2] is null
     or v_folders[2] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;

  return public.can_users_chat(p_sender_id, v_folders[2]::uuid);
end;
$$;

revoke all on function public.can_stage_chat_storage_object(text, text, uuid) from public, anon, authenticated;
-- Existing definer readers and mutability checks retain postgres ownership.
grant execute on function public.can_stage_chat_storage_object(text, text, uuid) to authenticated, postgres;

create or replace function public.can_access_chat_storage_object(
  p_bucket_id text,
  p_object_name text,
  p_user_id uuid default auth.uid()
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog
set row_security = off
as $$
declare
  v_object_owner text;
  v_sender_id uuid;
  v_folders text[];
  v_attachment_count bigint;
  v_attachment_visible boolean;
  v_message_count bigint;
  v_message_visible boolean;
begin
  if p_user_id is null or p_bucket_id is null
     or p_bucket_id not in ('chat-media', 'voice-messages')
     or nullif(btrim(p_object_name), '') is null
     or (auth.role() is distinct from 'service_role' and p_user_id is distinct from auth.uid()) then
    return false;
  end if;

  select coalesce(object_row.owner_id::text, to_jsonb(object_row)->>'owner')
    into v_object_owner
  from storage.objects object_row
  where object_row.bucket_id = p_bucket_id and object_row.name = p_object_name;
  if not found then
    return false;
  end if;

  -- Canonical publication overrides all legacy and upload rules. This includes
  -- expired, revoked and view-once attachments, whose paths cannot fall through.
  select count(*), coalesce(bool_and((
    message_row.id is not null
    and p_user_id in (attachment.sender_id, attachment.receiver_id)
    and not message_row.deleted_for_all and message_row.deleted_at is null
    and message_row.attachment_state = 'ready'
    and not message_row.view_once and not message_row.is_view_once and not message_row.encrypted_media
    and not attachment.is_view_once and attachment.deleted_at is null
    and attachment.lifecycle_status = 'ready'
    and attachment.validation_status in ('clean', 'not_applicable')
    and (attachment.expires_at is null or attachment.expires_at > now())
    and not exists (
      select 1 from public.message_hides hidden
      where hidden.user_id = p_user_id and hidden.message_id = message_row.id
    )
    and (
      v_object_owner = attachment.sender_id::text
      or (p_bucket_id = 'chat-media' and exists (
        select 1 from public.approved_chat_media_objects approved
        where approved.object_path = p_object_name
          and approved.sender_id = attachment.sender_id
          and approved.receiver_id = attachment.receiver_id
          and approved.client_message_id = attachment.client_message_id
          and approved.attachment_id = attachment.id
          and approved.variant = case
            when attachment.bucket_id = p_bucket_id and attachment.storage_path = p_object_name
              then 'original' else 'preview' end
      ))
    )
  ) is true), false)
    into v_attachment_count, v_attachment_visible
  from public.message_attachments attachment
  left join public.messages message_row
    on message_row.id = attachment.message_id
    and message_row.sender_id = attachment.sender_id
    and message_row.receiver_id = attachment.receiver_id
    and message_row.client_message_id = attachment.client_message_id
  where (attachment.bucket_id = p_bucket_id and attachment.storage_path = p_object_name)
     or (coalesce(attachment.preview_bucket_id, 'chat-media') = p_bucket_id
         and attachment.preview_storage_path = p_object_name);
  if v_attachment_count > 0 then
    return v_attachment_count = 1 and v_attachment_visible;
  end if;

  -- Legacy typed references still need Storage's uploader and namespace as
  -- independent authority. A sender-only path cannot establish a receiver.
  v_folders := storage.foldername(p_object_name);
  if v_object_owner is null or v_folders[1] is distinct from v_object_owner
     or v_object_owner !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  v_sender_id := v_object_owner::uuid;

  select count(*), coalesce(bool_and((
    not message_row.deleted_for_all and message_row.deleted_at is null
    and message_row.attachment_state = 'ready'
    and not message_row.view_once and not message_row.is_view_once and not message_row.encrypted_media
    and not exists (
      select 1 from public.message_hides hidden
      where hidden.user_id = p_user_id and hidden.message_id = message_row.id
    )
    and (p_user_id = message_row.sender_id or (
      p_user_id = message_row.receiver_id and v_folders[2] = message_row.receiver_id::text
    ))
    and (
      (p_bucket_id = 'voice-messages' and message_row.message_type = 'voice'
       and message_row.audio_path = p_object_name)
      or (p_bucket_id = 'chat-media' and message_row.message_type in ('image', 'video', 'document')
          and message_row.storage_path = p_object_name)
    )
  ) is true), false)
    into v_message_count, v_message_visible
  from public.messages message_row
  where message_row.sender_id = v_sender_id
    and (
      (p_bucket_id = 'voice-messages' and message_row.audio_path = p_object_name)
      or (p_bucket_id = 'chat-media' and (
        message_row.storage_path = p_object_name or message_row.encrypted_media_path = p_object_name
      ))
    );
  if v_message_count > 0 then
    return v_message_visible;
  end if;

  -- Preserve sender-only read access to an unfinalized upload for legacy
  -- mobile clients and resumable transfers. No peer can use this exception.
  return p_user_id::text = v_object_owner
    and public.can_stage_chat_storage_object(p_bucket_id, p_object_name, p_user_id);
end;
$$;

revoke all on function public.can_access_chat_storage_object(text, text, uuid) from public, anon, authenticated;
grant execute on function public.can_access_chat_storage_object(text, text, uuid) to authenticated, service_role;

create or replace function public.is_chat_attachment_object_mutable(
  p_bucket_id text,
  p_storage_path text,
  p_sender_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
set row_security = off
as $$
  select p_bucket_id in ('chat-media', 'voice-messages')
    and public.can_stage_chat_storage_object(p_bucket_id, p_storage_path, p_sender_id)
    and not exists (
      select 1 from public.message_attachments attachment
      where attachment.lifecycle_status in ('ready', 'quarantined', 'expired', 'deleted')
        and ((attachment.bucket_id = p_bucket_id and attachment.storage_path = p_storage_path)
          or (coalesce(attachment.preview_bucket_id, 'chat-media') = p_bucket_id
            and attachment.preview_storage_path = p_storage_path))
    )
    and not exists (
      select 1 from public.approved_chat_media_objects approved
      where p_bucket_id = 'chat-media' and approved.object_path = p_storage_path
    )
    and not exists (
      select 1 from public.messages message_row
      where message_row.sender_id = p_sender_id
        and (
          (p_bucket_id = 'voice-messages' and message_row.message_type = 'voice'
            and message_row.audio_path = p_storage_path)
          or (p_bucket_id = 'chat-media' and (
            (message_row.message_type in ('image', 'video', 'document')
              and message_row.storage_path = p_storage_path)
            or message_row.encrypted_media_path = p_storage_path
          ))
        )
    );
$$;

revoke all on function public.is_chat_attachment_object_mutable(text, text, uuid) from public, anon, authenticated;
grant execute on function public.is_chat_attachment_object_mutable(text, text, uuid) to authenticated, service_role;

alter policy "Chat participants can upload media" on storage.objects with check (
  bucket_id in ('chat-media', 'voice-messages')
  and coalesce(owner_id::text, to_jsonb(objects)->>'owner') = auth.uid()::text
  and public.is_chat_attachment_object_mutable(bucket_id, name, auth.uid())
);

alter policy "Chat senders can update unfinalized media" on storage.objects
using (
  bucket_id in ('chat-media', 'voice-messages')
  and coalesce(owner_id::text, to_jsonb(objects)->>'owner') = auth.uid()::text
  and public.is_chat_attachment_object_mutable(bucket_id, name, auth.uid())
)
with check (
  bucket_id in ('chat-media', 'voice-messages')
  and coalesce(owner_id::text, to_jsonb(objects)->>'owner') = auth.uid()::text
  and public.is_chat_attachment_object_mutable(bucket_id, name, auth.uid())
);

-- The older production stack can deliberately omit the v1.2 staging bucket.
do $$
begin
  if exists (select 1 from pg_catalog.pg_policy
    where polrelid = 'storage.objects'::regclass and polname = 'v1.2 members stage own chat attachments') then
    alter policy "v1.2 members stage own chat attachments" on storage.objects with check (
      bucket_id = 'chat-attachment-staging-v1-2'
      and coalesce(owner_id::text, to_jsonb(objects)->>'owner') = auth.uid()::text
      and public.can_stage_chat_storage_object(bucket_id, name, auth.uid())
    );
  end if;
end;
$$;

alter policy "Members upload own view once moderation media" on storage.objects with check (
  bucket_id = 'view-once-moderation'
  and coalesce(owner_id::text, to_jsonb(objects)->>'owner') = auth.uid()::text
  and public.can_stage_chat_storage_object(bucket_id, name, auth.uid())
);

alter policy "Members update own view once moderation media" on storage.objects
using (
  bucket_id = 'view-once-moderation'
  and coalesce(owner_id::text, to_jsonb(objects)->>'owner') = auth.uid()::text
  and public.can_stage_chat_storage_object(bucket_id, name, auth.uid())
)
with check (
  bucket_id = 'view-once-moderation'
  and coalesce(owner_id::text, to_jsonb(objects)->>'owner') = auth.uid()::text
  and public.can_stage_chat_storage_object(bucket_id, name, auth.uid())
);

comment on function public.can_access_chat_storage_object(text, text, uuid) is
  'Authorizes exact private attachment objects through canonical publication or independently owned legacy typed references. Excludes direct view-once reads.';

-- Keep the existing claim contract, including its transactional receipt and
-- cleanup scheduling. Gate new disclosure before calling the internal claim.
alter function public.rpc_claim_view_once_attachment(uuid) set schema private;
revoke all on function private.rpc_claim_view_once_attachment(uuid)
  from public, anon, authenticated, service_role;

create function public.rpc_claim_view_once_attachment(p_message_id uuid)
returns table (
  attachment_id uuid,
  bucket_id text,
  storage_path text,
  attachment_type text,
  mime_type text,
  byte_size bigint,
  encrypted_key_receiver text,
  encrypted_key_nonce text,
  encrypted_media_nonce text,
  encrypted_media_alg text,
  sender_public_key text
)
language plpgsql
security definer
set search_path = pg_catalog
set row_security = off
as $$
declare
  v_user_id uuid := auth.uid();
  v_message public.messages%rowtype;
  v_attachment public.message_attachments%rowtype;
  v_sender_profile uuid;
  v_recipient_profile uuid;
begin
  if v_user_id is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;

  select message_row.* into v_message
  from public.messages message_row
  where message_row.id = p_message_id and message_row.receiver_id = v_user_id
  for update;
  if not found or v_message.deleted_for_all or v_message.deleted_at is not null
     or v_message.attachment_state <> 'ready'
     or not v_message.is_view_once or not v_message.encrypted_media
     or exists (
       select 1 from public.message_hides hidden
       where hidden.user_id = v_user_id and hidden.message_id = p_message_id
     ) then
    raise exception using errcode = '42501', message = 'view_once_access_denied';
  end if;

  select attachment.* into v_attachment
  from public.message_attachments attachment
  where attachment.message_id = p_message_id
    and attachment.is_view_once and attachment.lifecycle_status = 'ready'
  order by attachment.attachment_index
  limit 1
  for update;
  if not found or v_attachment.deleted_at is not null
     or v_attachment.sender_id is distinct from v_message.sender_id
     or v_attachment.receiver_id is distinct from v_user_id
     or v_attachment.client_message_id is distinct from v_message.client_message_id
     or v_attachment.validation_status not in ('clean', 'not_applicable')
     or (v_attachment.expires_at is not null and v_attachment.expires_at <= now()) then
    raise exception using errcode = '42501', message = 'view_once_access_denied';
  end if;

  select sender.id, recipient.id into v_sender_profile, v_recipient_profile
  from public.profiles sender
  join public.profiles recipient on recipient.user_id = v_user_id
  where sender.user_id = v_message.sender_id;
  if not found then
    raise exception using errcode = '42501', message = 'view_once_access_denied';
  end if;

  -- Serialize the receipt with accept, reject and block writes. Lock the
  -- concrete attachment first so a ready-state writer can release its row.
  perform private.relationship_lock_pair(v_sender_profile, v_recipient_profile);
  if not public.can_users_chat(v_message.sender_id, v_user_id) then
    raise exception using errcode = '42501', message = 'view_once_access_denied';
  end if;

  return query select claim.* from private.rpc_claim_view_once_attachment(p_message_id) claim;
end;
$$;

revoke all on function public.rpc_claim_view_once_attachment(uuid) from public, anon, authenticated, service_role;
grant execute on function public.rpc_claim_view_once_attachment(uuid) to authenticated, service_role;

commit;
