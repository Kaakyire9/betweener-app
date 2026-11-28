-- Run only after M1.2 on a disposable, empty-schema test database.
begin;

do $$
begin
  if has_column_privilege('authenticated', 'public.messages', 'sender_id', 'UPDATE')
    or has_column_privilege('authenticated', 'public.messages', 'receiver_id', 'UPDATE')
    or has_column_privilege('authenticated', 'public.messages', 'created_at', 'UPDATE')
    or has_column_privilege('authenticated', 'public.messages', 'message_type', 'UPDATE')
    or has_column_privilege('authenticated', 'public.messages', 'client_message_id', 'UPDATE')
    or has_column_privilege('authenticated', 'public.messages', 'reply_to_message_id', 'UPDATE')
    or has_column_privilege('authenticated', 'public.messages', 'id', 'INSERT')
    or has_column_privilege('authenticated', 'public.messages', 'created_at', 'INSERT')
    or has_column_privilege('authenticated', 'public.messages', 'media_items', 'INSERT')
    or has_column_privilege('authenticated', 'public.messages', 'provider_media', 'INSERT')
    or has_column_privilege('authenticated', 'public.messages', 'encrypted_media', 'INSERT')
    or has_column_privilege('authenticated', 'public.messages', 'deleted_for_all', 'UPDATE')
    or has_table_privilege('authenticated', 'public.messages', 'TRUNCATE')
    or has_table_privilege('authenticated', 'public.messages', 'DELETE')
    or has_table_privilege('authenticated', 'public.message_edits', 'INSERT') then
    raise exception 'Unexpected direct access to server-owned message fields';
  end if;
  if not has_function_privilege('authenticated', 'public.rpc_delete_chat_message_for_everyone(uuid)', 'EXECUTE') then
    raise exception 'Legacy canonical deletion RPC is unavailable';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);

-- Wire fields supplied by the retained v1.1.1 direct text outbox.
insert into public.messages (sender_id, receiver_id, text, message_type, client_message_id,
  reply_to_message_id, is_read, storage_path)
values ('e0110000-0000-4000-8000-000000000003', 'e0110000-0000-4000-8000-000000000004',
  'Local fixture message', 'text', 'chat-m12-legacy-shape', null, false, null);

do $$
declare
  first_message public.messages%rowtype;
begin
  select * into strict first_message from public.messages where client_message_id = 'chat-m12-legacy-shape';
  if first_message.id is null or first_message.created_at is null or first_message.is_read then
    raise exception 'Legacy message did not receive canonical defaults';
  end if;
  insert into public.messages (sender_id, receiver_id, text, reply_to_message_id, client_message_id)
  values (first_message.sender_id, first_message.receiver_id, 'Local reply', first_message.id, 'chat-m12-reply');
end;
$$;

select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000004', true);

update public.messages set is_read = true, read_at = '2000-01-01T00:00:00Z'
where client_message_id = 'chat-m12-legacy-shape';

do $$
declare
  received public.messages%rowtype;
begin
  select * into strict received from public.messages where client_message_id = 'chat-m12-legacy-shape';
  if not received.is_read or received.read_at is null or received.delivered_at is null
    or received.read_at < transaction_timestamp() or received.read_at < received.delivered_at then
    raise exception 'Legacy receipt was not normalized to server time';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);

do $$
declare
  reply_id uuid;
begin
  select id into strict reply_id from public.messages where client_message_id = 'chat-m12-reply';
  perform public.rpc_delete_chat_message_for_everyone(reply_id);
  if not exists (select from public.messages where id = reply_id and deleted_for_all and text = '') then
    raise exception 'Canonical deletion did not retain its tombstone contract';
  end if;
end;
$$;

rollback;
select 'PASS chat_message_write_authority_m12';
