begin;

create table if not exists private.chat_view_once_open_attempts (
  message_id uuid not null references public.messages(id) on delete cascade,
  viewer_id uuid not null references auth.users(id) on delete cascade,
  attachment_id uuid not null references public.message_attachments(id) on delete cascade,
  attempt_id uuid not null,
  claimed_at timestamptz not null default timezone('utc', now()),
  resume_until timestamptz not null,
  primary key (message_id, viewer_id),
  unique (attempt_id),
  check (resume_until > claimed_at)
);

revoke all on table private.chat_view_once_open_attempts
  from public, anon, authenticated, service_role;

comment on table private.chat_view_once_open_attempts is
  'Server-only replay window for the exact recipient attempt that irreversibly consumed encrypted view-once media.';

create or replace function public.rpc_claim_view_once_attachment_v2(
  p_message_id uuid,
  p_attempt_id uuid
)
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
  sender_public_key text,
  resume_until timestamptz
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
  v_secret public.message_attachment_secrets%rowtype;
  v_sender_profile uuid;
  v_recipient_profile uuid;
  v_attempt private.chat_view_once_open_attempts%rowtype;
  v_claim record;
  v_resume_until timestamptz := timezone('utc', now()) + interval '2 minutes';
begin
  if v_user_id is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if p_attempt_id is null then
    raise exception using errcode = '22023', message = 'view_once_attempt_required';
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

  perform private.relationship_lock_pair(v_sender_profile, v_recipient_profile);
  if not public.can_users_chat(v_message.sender_id, v_user_id) then
    raise exception using errcode = '42501', message = 'view_once_access_denied';
  end if;

  select attempt.* into v_attempt
  from private.chat_view_once_open_attempts attempt
  where attempt.message_id = p_message_id and attempt.viewer_id = v_user_id
  for update;

  if found then
    if v_attempt.attempt_id is distinct from p_attempt_id
       or v_attempt.resume_until <= timezone('utc', now()) then
      raise exception using errcode = '22023', message = 'view_once_already_consumed';
    end if;

    select secret.* into v_secret
    from public.message_attachment_secrets secret
    where secret.attachment_id = v_attempt.attachment_id;
    if not found or nullif(btrim(coalesce(v_secret.sender_public_key, '')), '') is null then
      raise exception using errcode = 'P0002', message = 'view_once_secret_not_found';
    end if;

    return query select
      v_attachment.id, v_attachment.bucket_id, v_attachment.storage_path,
      v_attachment.attachment_type, v_attachment.mime_type, v_attachment.byte_size,
      v_secret.encrypted_key_receiver, v_secret.encrypted_key_nonce,
      v_secret.encrypted_media_nonce, v_secret.encrypted_media_alg,
      v_secret.sender_public_key, v_attempt.resume_until;
    return;
  end if;

  select claim.* into v_claim
  from private.rpc_claim_view_once_attachment(p_message_id) claim;
  if v_claim.attachment_id is null then
    raise exception using errcode = 'P0002', message = 'view_once_attachment_not_found';
  end if;

  insert into private.chat_view_once_open_attempts (
    message_id, viewer_id, attachment_id, attempt_id, resume_until
  ) values (
    p_message_id, v_user_id, v_claim.attachment_id, p_attempt_id, v_resume_until
  );

  return query select
    v_claim.attachment_id, v_claim.bucket_id, v_claim.storage_path,
    v_claim.attachment_type, v_claim.mime_type, v_claim.byte_size,
    v_claim.encrypted_key_receiver, v_claim.encrypted_key_nonce,
    v_claim.encrypted_media_nonce, v_claim.encrypted_media_alg,
    v_claim.sender_public_key, v_resume_until;
end;
$$;

revoke all on function public.rpc_claim_view_once_attachment_v2(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_claim_view_once_attachment_v2(uuid, uuid)
  to authenticated;

comment on function public.rpc_claim_view_once_attachment_v2(uuid, uuid) is
  'Consumes encrypted view-once media once and permits only the same recipient attempt to resume briefly after response or download loss.';

commit;
