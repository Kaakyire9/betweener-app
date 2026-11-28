\set ON_ERROR_STOP on
set search_path = public, extensions, pg_catalog;
select no_plan();
\set sender 'e0110000-0000-4000-8000-000000000003'
\set recipient 'e0110000-0000-4000-8000-000000000004'
\set generation 'aa000000-0000-4000-8000-000000000001'
\set target 'bb000000-0000-4000-8000-000000000001'

select ok(has_function_privilege('authenticated', 'public.rpc_chat_private_unread_snapshot(uuid[],uuid,uuid)', 'execute')
  and not has_function_privilege('anon', 'public.rpc_chat_private_unread_snapshot(uuid[],uuid,uuid)', 'execute')
  and not has_table_privilege('authenticated', 'private.chat_private_unread_revision', 'select'),
  'snapshot is authenticated and revision state is private');
set role authenticated;
select set_config('request.jwt.claim.sub', '', false);
select throws_ok($$select public.rpc_chat_private_unread_snapshot(array['e0110000-0000-4000-8000-000000000003'::uuid],
  'aa000000-0000-4000-8000-000000000001','bb000000-0000-4000-8000-000000000001')$$,
  '42501', 'chat_private_seen_auth_required', 'a missing actor is rejected');
select set_config('request.jwt.claim.sub', :'recipient', false);
select throws_ok($$select public.rpc_chat_private_unread_snapshot(array['e0110000-0000-4000-8000-000000000003'::uuid],
  'aa000000-0000-4000-8000-000000000002','bb000000-0000-4000-8000-000000000001')$$,
  '42501', 'CHAT_UNREAD_GENERATION_MISMATCH', 'a stale generation cannot obtain a snapshot');
select public.rpc_chat_private_unread_snapshot(array[:'sender'::uuid], :'generation', :'target') as baseline \gset
select (:'baseline'::jsonb->>'revision')::bigint as base_revision,
  (:'baseline'::jsonb #>> '{rows,0,unread}')::bigint as base_unread \gset

select set_config('request.jwt.claim.sub', :'sender', false);
insert into public.messages(sender_id,receiver_id,text,client_message_id)
  values (:'sender', :'recipient', 'synthetic unread A', 'm-unread-revision-a') returning id as first_id \gset
insert into public.messages(sender_id,receiver_id,text,client_message_id)
  values (:'sender', :'recipient', 'synthetic unread B', 'm-unread-revision-b') returning id as second_id \gset
select set_config('request.jwt.claim.sub', :'recipient', false);
select public.rpc_chat_private_unread_snapshot(array[:'sender'::uuid], :'generation', :'target') as inserted \gset
select is((:'inserted'::jsonb->>'revision')::bigint, :'base_revision'::bigint + 2, 'message inserts advance owner revision');
select is((:'inserted'::jsonb #>> '{rows,0,unread}')::bigint, :'base_unread'::bigint + 2, 'same snapshot counts both new messages');
select is(public.rpc_chat_record_private_seen(:'sender', array[:'first_id'::uuid]), 1, 'private seen records one message');
select public.rpc_chat_private_unread_snapshot(array[:'sender'::uuid], :'generation', :'target') as seen \gset
select is((:'seen'::jsonb->>'revision')::bigint, :'base_revision'::bigint + 3, 'private seen advances revision');
select is((:'seen'::jsonb #>> '{rows,0,unread}')::bigint, :'base_unread'::bigint + 1, 'private seen removes only that unread message');
insert into public.message_hides(message_id,user_id,peer_id) values (:'second_id', :'recipient', :'sender');
select public.rpc_chat_private_unread_snapshot(array[:'sender'::uuid], :'generation', :'target') as hidden \gset
select is((:'hidden'::jsonb->>'revision')::bigint, :'base_revision'::bigint + 4, 'hiding advances revision');
select is((:'hidden'::jsonb #>> '{rows,0,unread}')::bigint, :'base_unread'::bigint, 'hiding removes only its unread message');
select is((select unread_count from public.rpc_chat_private_unread(array[:'sender'::uuid])),
  (:'hidden'::jsonb #>> '{rows,0,unread}')::bigint, 'legacy private-unread RPC remains compatible');
reset role;
select * from finish();
