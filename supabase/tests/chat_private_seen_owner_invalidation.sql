\set ON_ERROR_STOP on
set search_path = public, extensions, pg_catalog;
select no_plan();
\set sender 'e0110000-0000-4000-8000-000000000003'
\set recipient 'e0110000-0000-4000-8000-000000000004'

select ok(has_function_privilege('authenticated', 'public.rpc_chat_record_private_seen(uuid,uuid[])', 'execute')
  and not has_function_privilege('anon', 'public.rpc_chat_record_private_seen(uuid,uuid[])', 'execute')
  and not has_table_privilege('authenticated', 'private.chat_mutation_events', 'select'),
  'private seen requires authentication and the event table is not directly exposed');
set role authenticated;
select set_config('request.jwt.claim.sub', :'sender', false);
insert into public.messages(sender_id,receiver_id,text,client_message_id)
  values (:'sender', :'recipient', 'synthetic private seen event', 'm-private-seen-owner-event') returning id as message_id \gset
reset role;
select count(*) as sender_before from private.chat_mutation_events where owner_user_id = :'sender' and message_id = :'message_id' \gset
select count(*) as owner_before from private.chat_mutation_events where owner_user_id = :'recipient' and message_id = :'message_id' \gset
set role authenticated;
select set_config('request.jwt.claim.sub', :'recipient', false);
select is(public.rpc_chat_record_private_seen(:'sender', array[:'message_id'::uuid]), 1, 'recipient records private seen');
reset role;
select is((select count(*) from private.chat_mutation_events where owner_user_id = :'recipient' and message_id = :'message_id'),
  :'owner_before'::bigint + 1, 'private seen adds exactly one event for its owner');
select is((select count(*) from private.chat_mutation_events where owner_user_id = :'sender' and message_id = :'message_id'),
  :'sender_before'::bigint, 'private seen adds no event for the sender');
select is((select count(*) from private.chat_mutation_events where owner_user_id not in (:'sender', :'recipient') and message_id = :'message_id'),
  0::bigint, 'private seen adds no event for another account');
select ok((select not is_read and recipient_read_at is null from public.messages where id = :'message_id'),
  'private seen does not manufacture a shared read receipt');
set role authenticated;
select is(public.rpc_chat_record_private_seen(:'sender', array[:'message_id'::uuid]), 0, 'duplicate private seen is idempotent');
select ok((select count(*) >= 2 from jsonb_array_elements(public.rpc_chat_mutation_page('0','0',200)->'events') event
  where event->>'messageId' = :'message_id'), 'recipient can recover the owner-only invalidation through its feed');
reset role;
select is((select count(*) from private.chat_mutation_events where owner_user_id = :'recipient' and message_id = :'message_id'),
  :'owner_before'::bigint + 1, 'duplicate private seen creates no duplicate event');
set role authenticated;
select set_config('request.jwt.claim.sub', :'sender', false);
select is(public.rpc_chat_record_private_seen(:'recipient', array[:'message_id'::uuid]), 0,
  'sender cannot acknowledge a message as its recipient');
reset role;
select is((select count(*) from private.chat_mutation_events where owner_user_id = :'sender' and message_id = :'message_id'),
  :'sender_before'::bigint, 'unauthorized attempt cannot create a sender event');
select * from finish();
