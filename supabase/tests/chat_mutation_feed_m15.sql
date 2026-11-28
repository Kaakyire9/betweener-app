-- Each statement commits in this disposable fixture. The mutation feed
-- deliberately withholds the transaction running a given read.
\set ON_ERROR_STOP on
set search_path = public, extensions, pg_catalog;
select no_plan();

\set sender 'e0110000-0000-4000-8000-000000000003'
\set recipient 'e0110000-0000-4000-8000-000000000004'
\set other_sender 'e0110000-0000-4000-8000-000000000021'
\set other_recipient 'e0110000-0000-4000-8000-000000000022'

select ok(has_function_privilege('authenticated', 'public.rpc_chat_mutation_page(text,text,integer)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.rpc_chat_mutation_page(text,text,integer)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.rpc_chat_mutation_page(text,text,integer)', 'EXECUTE')
  and not has_table_privilege('authenticated', 'private.chat_mutation_events', 'SELECT')
  and not has_table_privilege('service_role', 'private.chat_mutation_events', 'INSERT'),
  'only authenticated scoped access is granted and roles cannot forge feed entries');

set role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', false);
select set_config('request.jwt.claim.sub', '', false);
select throws_ok('select public.rpc_chat_mutation_page()', '42501', 'chat_mutation_auth_required',
  'an authenticated role without an actor cannot read the feed');
select set_config('request.jwt.claim.sub', :'sender', false);
select throws_ok('select public.rpc_chat_mutation_page(''0'', ''0'', 201)', '22023', 'chat_mutation_invalid_page',
  'pages have a bounded size');
select throws_ok('select public.rpc_chat_mutation_page(''0'', ''1'', 20)', '22023', 'chat_mutation_invalid_cursor',
  'cursor components cannot be independently advanced');

insert into public.messages(sender_id, receiver_id, text, client_message_id) values
  (:'sender', :'recipient', 'Original unedited message', 'm15-edited'),
  (:'sender', :'recipient', 'To hide', 'm15-hidden'),
  (:'sender', :'recipient', 'To remove', 'm15-deleted'),
  (:'sender', :'recipient', 'Private seen', 'm15-private'),
  (:'sender', :'recipient', 'To hard-delete', 'm15-hard-delete');
select id as edit_id from public.messages where client_message_id = 'm15-edited' \gset
select id as hide_id from public.messages where client_message_id = 'm15-hidden' \gset
select id as delete_id from public.messages where client_message_id = 'm15-deleted' \gset
select id as private_id from public.messages where client_message_id = 'm15-private' \gset
select id as hard_delete_id from public.messages where client_message_id = 'm15-hard-delete' \gset
select created_at as edit_created_at from public.messages where id = :'edit_id' \gset

select rpc_chat_mutation_page('0','0',2) as first_page \gset
select is(jsonb_array_length(:'first_page'::jsonb->'events'), 2, 'first page applies its limit');
select ok((:'first_page'::jsonb->>'hasMore')::boolean, 'an extra eligible row gives a continuation');
select :'first_page'::jsonb #>> '{events,1,txid}' as first_xid,
  :'first_page'::jsonb #>> '{events,1,eventId}' as first_event \gset
select rpc_chat_mutation_page(:'first_xid', :'first_event', 200) as second_page \gset
select is(jsonb_array_length(:'second_page'::jsonb->'events'), 3,
  'events sharing one write transaction page without a timestamp tie');
select is((select count(distinct event->>'messageId')
  from jsonb_array_elements((:'first_page'::jsonb->'events') || (:'second_page'::jsonb->'events')) event),
  5::bigint, 'strict composite keysets deliver each identity exactly once');
select is(rpc_chat_mutation_page(:'first_xid', :'first_event', 200), :'second_page'::jsonb,
  'repeating an interrupted page returns the same invalidation identities');
select ok(not exists (select 1 from jsonb_array_elements(:'second_page'::jsonb->'events') event
  where (event->>'peerId') is distinct from :'recipient' or (event - array['txid','eventId','peerId','messageId']) <> '{}'),
  'the feed contains scoped identities and no content or recipient metadata');

select set_config('request.jwt.claim.sub', :'other_sender', false);
select is(rpc_chat_mutation_page(:'first_xid', :'first_event', 200),
  '{"events":[],"hasMore":false,"resetRequired":true}'::jsonb,
  'another account cannot use an owner cursor');
insert into public.messages(sender_id, receiver_id, text, client_message_id) values
  (:'other_sender', :'other_recipient', 'Unrelated synthetic thread', 'm15-other') returning id as other_id \gset
select is(jsonb_array_length(rpc_chat_mutation_page()->'events'), 1,
  'unrelated account can recover only its own event');

select set_config('request.jwt.claim.sub', :'recipient', false);
select rpc_chat_mutation_page() as recipient_initial \gset
select :'recipient_initial'::jsonb #>> '{events,4,txid}' as recipient_xid,
  :'recipient_initial'::jsonb #>> '{events,4,eventId}' as recipient_event \gset
select is(jsonb_array_length(:'recipient_initial'::jsonb->'events'), 5,
  'the recipient gets distinct invalidations for the same persisted history');

set role service_role;
select set_config('request.jwt.claim.role', 'service_role', false);
select set_config('request.jwt.claim.sub', '', false);
select ok((public.rpc_service_edit_moderated_private_message(:'sender', :'edit_id', 'Edited while offline', 'ALLOW')->>'ok')::boolean,
  'the existing moderated edit remains compatible');

set role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', false);
select set_config('request.jwt.claim.sub', :'sender', false);
insert into public.message_reactions(message_id,user_id,emoji) values (:'edit_id', :'sender', '👍');
update public.message_reactions set emoji = '✨' where message_id = :'edit_id' and user_id = :'sender';
delete from public.message_reactions where message_id = :'edit_id' and user_id = :'sender';
select public.rpc_delete_chat_message_for_everyone(:'delete_id');

select set_config('request.jwt.claim.sub', :'recipient', false);
insert into public.message_hides(message_id,user_id,peer_id) values (:'hide_id', :'recipient', :'sender');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'edit_id'::uuid], true), 1,
  'the existing canonical receipt still writes only using its reader authority');

reset role;
delete from public.messages where id = :'hard_delete_id';

set role authenticated;
select set_config('request.jwt.claim.sub', :'recipient', false);
select rpc_chat_mutation_page(:'recipient_xid', :'recipient_event', 200) as recipient_delta \gset
select is((select count(*) from jsonb_array_elements(:'recipient_delta'::jsonb->'events') event
  where event->>'messageId' = :'edit_id'), 5::bigint,
  'old edit, reaction insertion/replacement/removal and canonical receipt are captured');
select is((select count(*) from jsonb_array_elements(:'recipient_delta'::jsonb->'events') event
  where event->>'messageId' in (:'hide_id', :'delete_id', :'hard_delete_id')), 3::bigint,
  'self hide, delete-for-all and canonical hard deletion survive disconnection');
select ok(not exists (select 1 from jsonb_array_elements(:'recipient_delta'::jsonb->'events') event
  where event->>'messageId' = :'other_id'), 'another conversation is never included');
select ok((select text = 'Edited while offline' and created_at = :'edit_created_at'::timestamptz
  and recipient_read_at is not null from public.messages where id = :'edit_id'),
  'canonical hydration shows the old edit and authenticated read proof');
select ok(not exists (select 1 from public.message_reactions where message_id = :'edit_id'),
  'hydration after a reaction removal resolves an empty set');
select ok((select deleted_for_all from public.messages where id = :'delete_id'),
  'delete-for-all hydrates a canonical tombstone');
select is((select count(*) from public.messages where id in (:'hide_id', :'hard_delete_id')), 0::bigint,
  'participant hydration reveals neither hidden nor removed content');

select set_config('request.jwt.claim.sub', :'sender', false);
select rpc_chat_mutation_page() as sender_before_private \gset
select event->>'txid' as sender_xid, event->>'eventId' as sender_event
  from jsonb_array_elements(:'sender_before_private'::jsonb->'events') with ordinality as entry(event, ord)
  order by ord desc limit 1 \gset
select is((select count(*) from public.messages where id = :'hide_id'), 1::bigint,
  'one device account hide does not change the other participant history');
select is((select count(*) from jsonb_array_elements(:'sender_before_private'::jsonb->'events') event
  where event->>'messageId' = :'hide_id'), 1::bigint,
  'the other participant does not receive a hide event');
select is(public.rpc_chat_record_private_seen(:'recipient', array[:'private_id'::uuid]), 0,
  'the sender cannot mark the recipient private position');

select set_config('request.jwt.claim.sub', :'recipient', false);
select is(public.rpc_set_chat_read_receipt_preference(false), false, 'the existing private sharing choice can suppress public read');
select unread_count as private_before from public.rpc_chat_private_unread(array[:'sender'::uuid]) \gset
select is(public.rpc_chat_record_private_seen(:'sender', array[:'private_id'::uuid, :'hide_id'::uuid,
  :'other_id'::uuid, :'delete_id'::uuid]), 1, 'private read records only the exact visible incoming row');
select is(public.rpc_chat_record_private_seen(:'sender', array[:'private_id'::uuid]), 0,
  'another device claiming the same private seen marker is idempotent');
select is((select unread_count from public.rpc_chat_private_unread(array[:'sender'::uuid])),
  :'private_before'::bigint - 1, 'recipient private unread counts resolve independently of public receipts');
select ok((select not is_read and recipient_delivered_at is null and recipient_read_at is null
  from public.messages where id = :'private_id'), 'private read creates no fabricated public delivery or read');
select is((select count(*) from public.rpc_chat_private_seen(array[:'private_id'::uuid])), 1::bigint,
  'another authenticated session for the recipient can read its private marker');

select set_config('request.jwt.claim.sub', :'sender', false);
select is((select count(*) from public.rpc_chat_private_seen(array[:'private_id'::uuid])), 0::bigint,
  'the sender cannot read private seen metadata');
select is(rpc_chat_mutation_page(:'sender_xid', :'sender_event', 200), '{"events":[],"hasMore":false}'::jsonb,
  'private seen never emits a sender-visible event');

begin;
insert into public.messages(sender_id, receiver_id, text, client_message_id) values
  (:'sender', :'recipient', 'Rolled back event', 'm15-rollback');
rollback;
select is(rpc_chat_mutation_page(:'sender_xid', :'sender_event', 200), '{"events":[],"hasMore":false}'::jsonb,
  'a rolled back message does not leave a durable invalidation');
select is(rpc_chat_mutation_page('1','1', 200),
  '{"events":[],"hasMore":false,"resetRequired":true}'::jsonb,
  'a stale cursor without an owner anchor requests reset');

reset role;
select * from finish();
