-- Synthetic data only, in a disposable schema-only database.
\set ON_ERROR_STOP on
begin;

do $$
declare signature text;
begin
  foreach signature in array array[
    'public.upsert_chat_conversation_summary_from_message(uuid,uuid,uuid,integer)',
    'public.refresh_chat_conversation_summary(uuid,uuid)',
    'public.refresh_chat_conversation_summary_unchecked(uuid,uuid)',
    'public.trg_refresh_chat_conversation_summary_from_messages()',
    'public.trg_refresh_chat_conversation_summary_from_hides()',
    'public.trg_refresh_chat_conversation_summary_from_reactions()'
  ] loop
    if has_function_privilege('anon', signature, 'EXECUTE')
      or has_function_privilege('authenticated', signature, 'EXECUTE') then
      raise exception 'client can execute internal writer %', signature;
    end if;
    if not has_function_privilege('service_role', signature, 'EXECUTE') then
      raise exception 'service role grant lost for %', signature;
    end if;
  end loop;
  if not has_function_privilege('authenticated', 'public.rpc_get_chat_conversation_summaries(integer,integer)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.rpc_mark_chat_thread_read(uuid)', 'EXECUTE') then
    raise exception 'legacy authenticated summary or receipt API lost';
  end if;
end;
$$;

select set_config('request.jwt.claim.role', 'service_role', true);
insert into public.messages (id, sender_id, receiver_id, text) values
 ('e0160000-0000-4000-8000-000000000001','e0110000-0000-4000-8000-000000000003',
  'e0110000-0000-4000-8000-000000000004','Summary fixture first'),
 ('e0160000-0000-4000-8000-000000000002','e0110000-0000-4000-8000-000000000004',
  'e0110000-0000-4000-8000-000000000003','Summary fixture reply');

-- A catalog grant alone does not demonstrate that the service can still call
-- the helpers. Exercise each signature as the actual service role.
set local role service_role;
select public.upsert_chat_conversation_summary_from_message(
  'e0110000-0000-4000-8000-000000000003', 'e0110000-0000-4000-8000-000000000004',
  'e0160000-0000-4000-8000-000000000002', 0);
select public.refresh_chat_conversation_summary(
  'e0110000-0000-4000-8000-000000000003', 'e0110000-0000-4000-8000-000000000004');
select public.refresh_chat_conversation_summary_unchecked(
  'e0110000-0000-4000-8000-000000000003', 'e0110000-0000-4000-8000-000000000004');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000005', true);
do $$
begin
  begin
    perform public.upsert_chat_conversation_summary_from_message(
      'e0110000-0000-4000-8000-000000000005', 'e0110000-0000-4000-8000-000000000004',
      'e0160000-0000-4000-8000-000000000001', 99);
    raise exception 'nonparticipant writer call succeeded';
  exception when insufficient_privilege then null; end;
  begin
    perform public.refresh_chat_conversation_summary(
      'e0110000-0000-4000-8000-000000000003', 'e0110000-0000-4000-8000-000000000004');
    raise exception 'nonparticipant refresh call succeeded';
  exception when insufficient_privilege then null; end;
  begin
    perform public.refresh_chat_conversation_summary_unchecked(
      'e0110000-0000-4000-8000-000000000003', 'e0110000-0000-4000-8000-000000000004');
    raise exception 'nonparticipant unchecked refresh call succeeded';
  exception when insufficient_privilege then null; end;
  if exists (select 1 from public.rpc_get_chat_conversation_summaries(20,0)
    where other_user_id in ('e0110000-0000-4000-8000-000000000003','e0110000-0000-4000-8000-000000000004')) then
    raise exception 'summary reader disclosed a nonparticipant conversation';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);
do $$
begin
  if not exists (select 1 from public.rpc_get_chat_conversation_summaries(20,0)
    where other_user_id='e0110000-0000-4000-8000-000000000004'
      and last_message_id='e0160000-0000-4000-8000-000000000002'
      and unread_count=1) then
    raise exception 'message insert trigger did not maintain participant summary';
  end if;
  begin
    perform public.refresh_chat_conversation_summary(
      'e0110000-0000-4000-8000-000000000003','e0110000-0000-4000-8000-000000000004');
    raise exception 'participant direct writer call succeeded';
  exception when insufficient_privilege then null; end;
  if public.rpc_mark_chat_thread_read('e0110000-0000-4000-8000-000000000004') <> 1 then
    raise exception 'legacy read API did not process incoming message';
  end if;
  if not exists (select 1 from public.rpc_get_chat_conversation_summaries(20,0)
    where other_user_id='e0110000-0000-4000-8000-000000000004' and unread_count=0) then
    raise exception 'read/update trigger did not refresh unread';
  end if;
end;
$$;

set local role anon;
do $$
begin
  begin
    perform public.upsert_chat_conversation_summary_from_message(
      'e0110000-0000-4000-8000-000000000005', 'e0110000-0000-4000-8000-000000000004',
      'e0160000-0000-4000-8000-000000000001', 1);
    raise exception 'anonymous writer call succeeded';
  exception when insufficient_privilege then null; end;
  begin
    perform public.refresh_chat_conversation_summary(
      'e0110000-0000-4000-8000-000000000003', 'e0110000-0000-4000-8000-000000000004');
    raise exception 'anonymous refresh call succeeded';
  exception when insufficient_privilege then null; end;
  begin
    perform public.refresh_chat_conversation_summary_unchecked(
      'e0110000-0000-4000-8000-000000000003', 'e0110000-0000-4000-8000-000000000004');
    raise exception 'anonymous unchecked refresh call succeeded';
  exception when insufficient_privilege then null; end;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);
insert into public.message_hides (message_id,user_id,peer_id) values
 ('e0160000-0000-4000-8000-000000000002','e0110000-0000-4000-8000-000000000003',
  'e0110000-0000-4000-8000-000000000004');
insert into public.message_reactions (message_id,user_id,emoji) values
 ('e0160000-0000-4000-8000-000000000001','e0110000-0000-4000-8000-000000000003','👍');
do $$
begin
  if not exists (select 1 from public.rpc_get_chat_conversation_summaries(20,0)
    where other_user_id='e0110000-0000-4000-8000-000000000004'
      and last_message_id='e0160000-0000-4000-8000-000000000001') then
    raise exception 'hide/reaction triggers did not maintain summary';
  end if;
end;
$$;

select 'chat_summary_writer_execution: PASS';
rollback;
