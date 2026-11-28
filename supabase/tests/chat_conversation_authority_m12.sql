-- Run only in the disposable M1.2 clone after the synthetic relationship seed.
\set ON_ERROR_STOP on
begin;

do $$
begin
  if has_function_privilege('authenticated', 'public.upsert_chat_conversation_summary_from_message(uuid,uuid,uuid,integer)', 'EXECUTE')
    or has_function_privilege('anon', 'public.upsert_chat_conversation_summary_from_message(uuid,uuid,uuid,integer)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.refresh_chat_conversation_summary(uuid,uuid)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.refresh_chat_conversation_summary_unchecked(uuid,uuid)', 'EXECUTE')
    or has_table_privilege('authenticated', 'public.chat_conversation_summaries', 'SELECT') then
    raise exception 'summary writers and projection table must be internal';
  end if;
  if not has_function_privilege('authenticated', 'public.rpc_get_chat_conversation_summaries(integer,integer)', 'EXECUTE')
    or has_function_privilege('anon', 'public.rpc_get_chat_conversation_summaries(integer,integer)', 'EXECUTE') then
    raise exception 'legacy summary reader must remain an authenticated contract';
  end if;
end;
$$;

select set_config('request.jwt.claim.role', 'service_role', true);
insert into public.messages (id, sender_id, receiver_id, text) values
  ('e0160000-0000-4000-8000-000000000001', 'e0110000-0000-4000-8000-000000000003',
    'e0110000-0000-4000-8000-000000000004', 'Synthetic first message'),
  ('e0160000-0000-4000-8000-000000000002', 'e0110000-0000-4000-8000-000000000004',
    'e0110000-0000-4000-8000-000000000003', 'Synthetic reply');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);

do $$
begin
  if (select count(*) from public.messages where text ilike 'Synthetic %') <> 2 then
    raise exception 'participants must retain history and search visibility';
  end if;
  if not exists (
    select 1 from public.rpc_get_chat_conversation_summaries(20, 0) s
    where s.other_user_id = 'e0110000-0000-4000-8000-000000000004'
      and s.last_message_id = 'e0160000-0000-4000-8000-000000000002'
      and s.last_message_text = 'Synthetic reply' and s.unread_count = 1
  ) then
    raise exception 'internal summary trigger must maintain a participant-scoped preview and unread count';
  end if;
end;
$$;

insert into public.message_pins (message_id, user_id, peer_id) values
  ('e0160000-0000-4000-8000-000000000001', 'e0110000-0000-4000-8000-000000000003',
   'e0110000-0000-4000-8000-000000000004');

insert into public.message_reactions (message_id, user_id, emoji) values
  ('e0160000-0000-4000-8000-000000000001', 'e0110000-0000-4000-8000-000000000003', '👍')
on conflict (message_id, user_id) do update set emoji = excluded.emoji;

insert into public.message_reactions (message_id, user_id, emoji) values
  ('e0160000-0000-4000-8000-000000000001', 'e0110000-0000-4000-8000-000000000003', '❤️')
on conflict (message_id, user_id) do update set
  message_id = excluded.message_id, user_id = excluded.user_id, emoji = excluded.emoji;

do $$
begin
  if not exists (select 1 from public.message_pins where message_id = 'e0160000-0000-4000-8000-000000000001')
    or not exists (select 1 from public.message_reactions where message_id = 'e0160000-0000-4000-8000-000000000001' and emoji = '❤️') then
    raise exception 'participant pin and reaction upsert contracts must remain compatible';
  end if;
end;
$$;

insert into public.message_hides (message_id, user_id, peer_id) values
  ('e0160000-0000-4000-8000-000000000002', 'e0110000-0000-4000-8000-000000000003',
   'e0110000-0000-4000-8000-000000000004');

do $$
begin
  if (select count(*) from public.messages where text ilike 'Synthetic %') <> 1 then
    raise exception 'self-hidden message must be excluded from history and search';
  end if;
  if not exists (
    select 1 from public.rpc_get_chat_conversation_summaries(20, 0) s
    where s.other_user_id = 'e0110000-0000-4000-8000-000000000004'
      and s.last_message_id = 'e0160000-0000-4000-8000-000000000001'
      and s.last_message_text = 'Synthetic first message' and s.unread_count = 0
  ) then
    raise exception 'self-hide must update the owner preview and unread count';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000004', true);
do $$
begin
  if (select count(*) from public.messages where text ilike 'Synthetic %') <> 2 then
    raise exception 'one participant self-hide must preserve the peer history';
  end if;
  if public.rpc_mark_chat_thread_read('e0110000-0000-4000-8000-000000000003') <> 1 then
    raise exception 'the existing authenticated thread receipt RPC must remain compatible';
  end if;
  if not exists (
    select 1 from public.rpc_get_chat_conversation_summaries(20, 0) s
    where s.other_user_id = 'e0110000-0000-4000-8000-000000000003' and s.unread_count = 0
  ) then
    raise exception 'the existing receipt RPC must update the owner unread count';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000005', true);
do $$
begin
  if exists (select 1 from public.messages where text ilike 'Synthetic %')
    or exists (select 1 from public.rpc_get_chat_conversation_summaries(20, 0) s
               where s.other_user_id in ('e0110000-0000-4000-8000-000000000003', 'e0110000-0000-4000-8000-000000000004')) then
    raise exception 'private history, search, preview and unread count must remain isolated';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);
insert into public.blocks (blocker_id, blocked_id) values
  ('e0110000-0000-4000-8000-000000000003', 'e0110000-0000-4000-8000-000000000004');

do $$
begin
  if (select count(*) from public.messages where text ilike 'Synthetic %') <> 1
    or not exists (select 1 from public.rpc_get_chat_conversation_summaries(20, 0) s
                   where s.other_user_id = 'e0110000-0000-4000-8000-000000000004') then
    raise exception 'a block must preserve legitimately retained history and its owner preview';
  end if;
end;
$$;

-- A trusted historical reassignment must retire the old participant projection.
set local role postgres;
update public.messages set sender_id = 'e0110000-0000-4000-8000-000000000005'
where id = 'e0160000-0000-4000-8000-000000000001';

set local role authenticated;
do $$
begin
  if exists (select 1 from public.rpc_get_chat_conversation_summaries(20, 0) s
             where s.other_user_id = 'e0110000-0000-4000-8000-000000000004') then
    raise exception 'trusted reassignment left a stale old-participant preview';
  end if;
end;
$$;

select 'chat_conversation_authority_m12: PASS';
rollback;
