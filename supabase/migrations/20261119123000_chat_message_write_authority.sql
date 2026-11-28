-- Keep the installed client's text and location wire shape. Publication,
-- tombstones, and canonical message metadata are owned by trusted writers.
begin;

revoke insert, update, delete, truncate, references, trigger on public.messages
  from public, anon, authenticated;
grant insert (sender_id, receiver_id, text, message_type, client_message_id,
  reply_to_message_id, is_read, storage_path) on public.messages to authenticated;
grant update (text, is_read, read_at, delivered_at) on public.messages to authenticated;
revoke insert, update, delete, truncate, references, trigger on public.message_edits
  from public, anon, authenticated;

-- Newer schemas attach this pure validator to a table CHECK. PostgreSQL needs
-- execute permission for the check even for a legacy row with no provider data.
do $$
begin
  if to_regprocedure('public.is_valid_chat_provider_media(jsonb,text)') is not null then
    grant execute on function public.is_valid_chat_provider_media(jsonb, text) to authenticated;
  end if;
end;
$$;

drop policy if exists "Users can delete own messages" on public.messages;

create function private.enforce_chat_client_message_write_v1()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  actor uuid := auth.uid();
  is_direct_client boolean := current_user in ('anon', 'authenticated');
begin
  if tg_op = 'INSERT' then
    if new.message_type in ('text', 'mood_sticker', 'location') and new.storage_path is not null then
      raise exception using errcode = '22023', message = 'INVALID_MODERATED_MESSAGE';
    end if;
    if is_direct_client and (
      actor is distinct from new.sender_id or new.is_read
      or new.message_type not in ('text', 'mood_sticker', 'location')
      or new.storage_path is not null
    ) then
      raise exception using errcode = '42501', message = 'chat_client_message_fields_forbidden';
    end if;

    if new.reply_to_message_id is not null and not exists (
      select 1 from public.messages parent
      where parent.id = new.reply_to_message_id and not parent.deleted_for_all
        and ((parent.sender_id = new.sender_id and parent.receiver_id = new.receiver_id)
          or (parent.sender_id = new.receiver_id and parent.receiver_id = new.sender_id))
        and not exists (select 1 from public.message_hides hide
          where hide.user_id = new.sender_id and hide.message_id = parent.id)
    ) then
      raise exception using errcode = '22023', message = 'INVALID_MODERATED_MESSAGE';
    end if;
    return new;
  end if;

  -- RPCs and service-role publication own their separate operation-specific
  -- checks. PostgREST's direct table traffic runs as the request database role.
  if not is_direct_client then return new; end if;

  if actor = old.receiver_id and actor <> old.sender_id then
    if new.text is distinct from old.text then
      raise exception using errcode = '42501', message = 'chat_receiver_write_forbidden';
    end if;
    -- Legacy receipts may supply a timestamp as a signal. Keep first-receipt
    -- time server-owned and preserve an already recorded receipt on replay.
    new.is_read := old.is_read or coalesce(new.is_read, false) or new.read_at is not null;
    new.read_at := coalesce(old.read_at, case when new.is_read then statement_timestamp() end);
    new.delivered_at := coalesce(old.delivered_at,
      case when new.is_read or new.delivered_at is not null then statement_timestamp() end);
    return new;
  end if;

  if actor = old.sender_id and old.message_type = 'location' and not old.deleted_for_all
    and new.is_read is not distinct from old.is_read
    and new.read_at is not distinct from old.read_at
    and new.delivered_at is not distinct from old.delivered_at then
    return new;
  end if;

  raise exception using errcode = '42501', message = 'chat_direct_message_update_forbidden';
end;
$$;

revoke all on function private.enforce_chat_client_message_write_v1() from public, anon, authenticated;

create trigger chat_m12_client_message_write
before insert or update on public.messages
for each row execute function private.enforce_chat_client_message_write_v1();

commit;
