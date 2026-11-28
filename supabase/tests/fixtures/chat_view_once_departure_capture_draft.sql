-- EXPERIMENTAL, LOCAL FIXTURE ONLY. Not a migration or production API.
-- The real DR2 functions must be present; the M1.2 fixture supplies stubs.
begin;
create table private.chat_view_once_departure_evidence_draft (
  request_id uuid not null,
  generation_id uuid not null,
  target_id uuid not null,
  message_id uuid primary key,
  client_message_id text not null,
  attachment_id uuid not null,
  sender_id uuid not null,
  receiver_id uuid not null,
  sender_profile_id uuid not null,
  receiver_profile_id uuid not null,
  bucket_id text not null,
  storage_path text not null,
  sender_public_key text not null,
  encrypted_key_receiver text not null,
  encrypted_key_nonce text not null,
  encrypted_media_nonce text not null,
  encrypted_media_alg text not null,
  revocation_watermark timestamptz
);
alter table private.chat_view_once_departure_evidence_draft enable row level security;
revoke all on private.chat_view_once_departure_evidence_draft from public, anon, authenticated, service_role;

create function public.rpc_test_capture_view_once_departure_draft(p_request_id uuid, p_message_id uuid,
  p_generation uuid, p_target uuid)
returns boolean language plpgsql security definer set search_path = pg_catalog set row_security = off as $$
declare
  v_gen jsonb;
  v_request public.account_deletion_requests%rowtype;
  v_message public.messages%rowtype;
  v_attachment public.message_attachments%rowtype;
  v_secret public.message_attachment_secrets%rowtype;
  v_sender uuid;
  v_recipient uuid;
  v_watermark timestamptz;
begin
  if current_setting('role', true) is distinct from 'service_role' or coalesce(auth.jwt()->>'role','') <> 'service_role' then
    raise exception using errcode='42501', message='service_required';
  end if;
  perform private.chat_dr2_assert_ordinary_write();
  select to_jsonb(private.chat_feed_active_generation()) into v_gen;
  if p_generation is null or p_target is null or v_gen->>'generation_id' is distinct from p_generation::text
    or v_gen->>'target_id' is distinct from p_target::text then
    raise exception using errcode='42501', message='generation_mismatch';
  end if;
  select * into v_request from public.account_deletion_requests where id=p_request_id for update;
  if not found or v_request.status is distinct from 'requested' then return false; end if;
  select * into v_message from public.messages where id=p_message_id and sender_id=v_request.user_id for update;
  if not found or v_message.deleted_for_all is not false or v_message.deleted_at is not null
    or v_message.attachment_state is distinct from 'ready' or v_message.is_view_once is not true or v_message.encrypted_media is not true
    or exists (select 1 from public.message_hides h where h.message_id=p_message_id and h.user_id=v_message.receiver_id)
    or exists (select 1 from public.message_views v where v.message_id=p_message_id and v.viewer_id=v_message.receiver_id)
  then return false; end if;
  select * into v_attachment from public.message_attachments a where a.message_id=p_message_id and a.is_view_once
    order by a.attachment_index limit 1 for update;
  if not found or v_attachment.lifecycle_status is distinct from 'ready' or v_attachment.deleted_at is not null
    or coalesce(v_attachment.validation_status in ('clean','not_applicable'),false) is not true
    or (v_attachment.expires_at is not null and v_attachment.expires_at <= clock_timestamp())
    or (v_attachment.sender_id,v_attachment.receiver_id,v_attachment.client_message_id)
      is distinct from (v_message.sender_id,v_message.receiver_id,v_message.client_message_id)
    or nullif(v_attachment.bucket_id,'') is null or nullif(v_attachment.storage_path,'') is null
  then return false; end if;
  select * into v_secret from public.message_attachment_secrets where attachment_id=v_attachment.id for share;
  if not found or nullif(trim(v_secret.sender_public_key),'') is null
    or nullif(trim(v_secret.encrypted_key_receiver),'') is null or nullif(trim(v_secret.encrypted_key_nonce),'') is null
    or nullif(trim(v_secret.encrypted_media_nonce),'') is null or nullif(trim(v_secret.encrypted_media_alg),'') is null
  then return false; end if;
  select id into v_sender from public.profiles where user_id=v_message.sender_id for share;
  select id into v_recipient from public.profiles where user_id=v_message.receiver_id for share;
  if v_sender is null or v_recipient is null or (v_request.profile_id is not null and v_request.profile_id <> v_sender) then return false; end if;
  perform private.relationship_lock_pair(v_sender,v_recipient);
  if not private.relationship_pair_available(v_sender,v_recipient) or not exists (
    select 1 from public.matches m where m.status='ACCEPTED'
      and (m.user1_id,m.user2_id) in ((v_sender,v_recipient),(v_recipient,v_sender))
      and private.relationship_has_proof(m.id,v_sender,v_recipient)
  ) then return false; end if;
  select revoked_at into v_watermark from private.relationship_consent_revocations
    where profile_a_id=least(v_sender,v_recipient) and profile_b_id=greatest(v_sender,v_recipient);
  insert into private.chat_view_once_departure_evidence_draft values (
    p_request_id,p_generation,p_target,v_message.id,v_message.client_message_id,v_attachment.id,
    v_message.sender_id,v_message.receiver_id,v_sender,v_recipient,v_attachment.bucket_id,v_attachment.storage_path,
    v_secret.sender_public_key,v_secret.encrypted_key_receiver,v_secret.encrypted_key_nonce,
    v_secret.encrypted_media_nonce,v_secret.encrypted_media_alg,v_watermark
  ) on conflict (message_id) do nothing;
  -- A duplicate is not proof that the existing row belongs to this request.
  return found;
end;
$$;
revoke all on function public.rpc_test_capture_view_once_departure_draft(uuid,uuid,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_test_capture_view_once_departure_draft(uuid,uuid,uuid,uuid) to service_role;
commit;
