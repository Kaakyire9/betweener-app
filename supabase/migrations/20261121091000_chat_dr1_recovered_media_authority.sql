-- Restored attachment references are resolved from the current canonical rows.
-- Recovery snapshots and ordinary v2 pages remain independent of media locators.
begin;

create function public.rpc_chat_recovered_media(
  p_generation_id uuid,
  p_target_id uuid,
  p_permit uuid,
  p_message_id uuid,
  p_attachment_id uuid default null
)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
set row_security = off
as $$
declare
  v_owner uuid := auth.uid();
  v_media jsonb;
begin
  perform private.chat_recovery_check_promoted_session(p_generation_id, p_target_id, p_permit);

  select coalesce(jsonb_agg(
    jsonb_build_object('id', attachment.id, 'index', attachment.attachment_index, 'kind', attachment.attachment_type)
    || case when p_attachment_id is null then '{}'::jsonb else jsonb_build_object(
      'bucket', attachment.bucket_id, 'path', attachment.storage_path,
      'leaseSeconds', media_lease.seconds
    ) end
    order by attachment.attachment_index, attachment.id
  ), '[]'::jsonb) into v_media
  from public.messages message
  join public.message_attachments attachment
    on attachment.message_id = message.id
    and attachment.sender_id = message.sender_id
    and attachment.receiver_id = message.receiver_id
    and attachment.client_message_id = message.client_message_id
  join storage.buckets bucket on bucket.id = attachment.bucket_id and bucket.public is false
  cross join lateral (
    select case
      when attachment.expires_at is null or attachment.expires_at > now() + interval '30 seconds' then 30
      when attachment.expires_at <= now() then 0
      else floor(extract(epoch from (attachment.expires_at - now())))::integer
    end as seconds
  ) media_lease
  where message.id = p_message_id
    and v_owner in (message.sender_id, message.receiver_id)
    and message.deleted_for_all is false and message.deleted_at is null
    and message.attachment_state = 'ready'
    and message.view_once is false and message.is_view_once is false and message.encrypted_media is false
    and attachment.is_view_once is false and attachment.deleted_at is null
    and attachment.lifecycle_status = 'ready'
    and attachment.validation_status in ('clean', 'not_applicable')
    and media_lease.seconds >= 2
    and ((attachment.attachment_type = 'image' and attachment.bucket_id = 'chat-media'
      and message.message_type in ('image', 'video')
      and attachment.mime_type in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'))
      or (attachment.attachment_type = 'video' and attachment.bucket_id = 'chat-media'
        and message.message_type in ('image', 'video')
        and attachment.mime_type in ('video/mp4', 'video/quicktime', 'video/webm'))
      or (attachment.attachment_type = 'audio' and attachment.bucket_id = 'voice-messages'
        and message.message_type = 'voice'
        and attachment.mime_type in ('audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/ogg', 'audio/webm', 'audio/wav')))
    and (p_attachment_id is null or attachment.id = p_attachment_id)
    and private.chat_dr1_peer_visible(v_owner,
      case when v_owner = message.sender_id then message.receiver_id else message.sender_id end)
    and private.chat_pair_can_publish(message.sender_id, message.receiver_id)
    and public.can_access_chat_storage_object(attachment.bucket_id, attachment.storage_path, v_owner);

  return jsonb_build_object(
    'generationId', p_generation_id, 'targetId', p_target_id,
    'messageId', p_message_id, 'attachments', v_media
  );
end;
$$;

revoke all on function public.rpc_chat_recovered_media(uuid, uuid, uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_chat_recovered_media(uuid, uuid, uuid, uuid, uuid) to authenticated;

commit;
