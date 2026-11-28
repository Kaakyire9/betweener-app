-- Serialize definitive media denial and canonical publication for the same operation.
-- Use the sender/client lock already taken by rpc_claim_chat_attachment_finalization.
create function private.guard_chat_media_publication_after_denial()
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
      and event.content_type = 'chat_image' and event.failure_reason is null
      and starts_with(event.client_content_id, new.client_message_id || ':')
      and lower(substr(event.client_content_id, length(new.client_message_id) + 2)) in (
        new.id::text, case when not coalesce(new.is_view_once, false) then new.id::text || '-preview' end)
      and ((event.decision = 'BLOCK' and event.status = 'AUTO_CLOSED')
        or (event.decision = 'REVIEW' and event.status = 'REJECTED'))
  ) then
    raise exception using errcode = '23514', message = 'chat_media_terminal_denial';
  end if;
  return new;
end;
$$;

create function private.guard_chat_media_denial_after_publication()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  v_client_id text;
  v_attachment_alias text;
  v_attachment_id uuid;
begin
  if new.content_type <> 'chat_image' or new.target_user_id is null or new.failure_reason is not null
     or not ((new.decision = 'BLOCK' and new.status = 'AUTO_CLOSED')
       or (new.decision = 'REVIEW' and new.status = 'REJECTED'))
     or new.client_content_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if (old.actor_user_id, old.target_user_id, old.client_content_id, old.content_type, old.decision,
        old.status, old.failure_reason)
       is not distinct from (new.actor_user_id, new.target_user_id, new.client_content_id, new.content_type,
                             new.decision, new.status, new.failure_reason) then
      return new;
    end if;
  end if;
  if new.client_content_id !~ '^[A-Za-z0-9._-]{1,160}:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(-preview)?$' then
    return new;
  end if;
  v_client_id := split_part(new.client_content_id, ':', 1);
  v_attachment_alias := split_part(new.client_content_id, ':', 2);
  v_attachment_id := left(v_attachment_alias, 36)::uuid;

  perform pg_advisory_xact_lock(hashtextextended(new.actor_user_id::text || ':' || v_client_id, 0));
  if exists (
    select 1 from public.message_attachments attachment
    where attachment.id = v_attachment_id and attachment.attachment_type = 'image'
      and attachment.sender_id = new.actor_user_id and attachment.receiver_id = new.target_user_id
      and attachment.client_message_id = v_client_id and attachment.message_id is not null
      and (length(v_attachment_alias) = 36 or not coalesce(attachment.is_view_once, false))
  ) then
    raise exception using errcode = '23514', message = 'chat_media_outcome_already_published';
  end if;
  return new;
end;
$$;

revoke all on function private.guard_chat_media_publication_after_denial(),
  private.guard_chat_media_denial_after_publication() from public, anon, authenticated, service_role;

create trigger chat_media_publication_terminal_guard
before insert or update of id, message_id, attachment_type, lifecycle_status, sender_id, receiver_id,
  client_message_id, is_view_once on public.message_attachments
for each row execute function private.guard_chat_media_publication_after_denial();

create trigger chat_media_denial_publication_guard
before insert or update of actor_user_id, target_user_id, client_content_id, content_type, decision,
  status, failure_reason on public.content_moderation_events
for each row execute function private.guard_chat_media_denial_after_publication();
