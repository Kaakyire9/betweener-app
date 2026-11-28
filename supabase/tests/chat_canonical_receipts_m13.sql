-- M1.3 on the network-disabled schema-only fixture, with synthetic users only.
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions, pg_catalog;
select no_plan();

\set sender 'e0110000-0000-4000-8000-000000000003'
\set recipient 'e0110000-0000-4000-8000-000000000004'
\set other_sender 'e0110000-0000-4000-8000-000000000021'
\set other_recipient 'e0110000-0000-4000-8000-000000000022'

select ok(has_function_privilege('authenticated', 'public.rpc_ack_chat_receipts(uuid,uuid[],boolean)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.rpc_ack_chat_receipts(uuid,uuid[],boolean)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.rpc_ack_chat_receipts(uuid,uuid[],boolean)', 'EXECUTE'),
  'only the authenticated API role can call the receipt endpoint');
select ok(not pg_has_role('authenticated', 'chat_receipt_writer', 'MEMBER')
  and not pg_has_role('service_role', 'chat_receipt_writer', 'MEMBER')
  and not has_column_privilege('authenticated', 'public.messages', 'recipient_delivered_at', 'UPDATE')
  and not has_column_privilege('authenticated', 'public.messages', 'recipient_read_at', 'UPDATE'),
  'API roles cannot assume the receipt writer identity or directly set its fields');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'sender', true);

insert into public.messages(sender_id, receiver_id, text, client_message_id) values
  (:'sender', :'recipient', 'Legacy push fixture', 'm13-push'),
  (:'sender', :'recipient', 'Delivery first', 'm13-delivery-first'),
  (:'sender', :'recipient', 'Read first', 'm13-read-first'),
  (:'sender', :'recipient', 'Unseen message', 'm13-unseen'),
  (:'sender', :'recipient', 'Private read', 'm13-private'),
  (:'sender', :'recipient', 'Unnormalized older private read', 'm13-private-legacy'),
  (:'sender', :'recipient', 'Deleted message', 'm13-deleted'),
  (:'sender', :'recipient', 'Hidden message', 'm13-hidden'),
  (:'sender', :'recipient', 'Delivery after block', 'm13-blocked');
select id as push_id from public.messages where client_message_id = 'm13-push' \gset
select id as delivered_id from public.messages where client_message_id = 'm13-delivery-first' \gset
select id as read_id from public.messages where client_message_id = 'm13-read-first' \gset
select id as unseen_id from public.messages where client_message_id = 'm13-unseen' \gset
select id as private_id from public.messages where client_message_id = 'm13-private' \gset
select id as private_legacy_id from public.messages where client_message_id = 'm13-private-legacy' \gset
select id as deleted_id from public.messages where client_message_id = 'm13-deleted' \gset
select id as hidden_id from public.messages where client_message_id = 'm13-hidden' \gset
select id as blocked_id from public.messages where client_message_id = 'm13-blocked' \gset

select ok((select created_at is not null and recipient_delivered_at is null and recipient_read_at is null
  from public.messages where id = :'delivered_id'), 'durably persisted send does not imply Delivered or Read');
select is(public.rpc_ack_chat_receipts(:'recipient', array[:'delivered_id'::uuid], true), 0,
  'sender cannot acknowledge a message as its recipient');
select public.rpc_delete_chat_message_for_everyone(:'deleted_id');

set local role service_role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);
select throws_ok(format('update public.messages set recipient_delivered_at = now() where id = %L', :'push_id'),
  '42501', 'chat_receipt_write_forbidden', 'service/provider workers cannot write canonical receipts');
select throws_ok(format('insert into public.messages (sender_id,receiver_id,text,recipient_delivered_at) values (%L,%L,%L,now())',
  :'sender', :'recipient', 'Forged provider receipt'), '42501', 'chat_receipt_write_forbidden',
  'trusted publication roles also cannot create delivered messages');

-- Simulate an installed push worker's ticket and delayed receipt bookkeeping.
update public.messages set delivered_at = transaction_timestamp() where id = :'push_id';
select ok((select delivered_at is not null and recipient_delivered_at is null and recipient_read_at is null
  from public.messages where id = :'push_id'), 'legacy push ticket handoff is separate from delivery evidence');
update public.messages set delivered_at = transaction_timestamp() + interval '1 minute' where id = :'push_id';
select ok((select recipient_delivered_at is null and recipient_read_at is null
  from public.messages where id = :'push_id'), 'a later provider receipt is still separate from device acknowledgement');
update public.messages set read_at = transaction_timestamp() where id = :'private_legacy_id';

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'other_sender', true);
insert into public.messages(sender_id, receiver_id, text, client_message_id)
values (:'other_sender', :'other_recipient', 'Separate pair', 'm13-separate') returning id as other_id \gset
select is(public.rpc_ack_chat_receipts(:'sender', array[:'delivered_id'::uuid], false), 0,
  'an unrelated authenticated account cannot acknowledge another pair');

select set_config('request.jwt.claim.sub', :'recipient', true);
insert into public.messages(sender_id, receiver_id, text, client_message_id)
values (:'recipient', :'sender', 'Reverse direction', 'm13-reverse') returning id as reverse_id \gset
insert into public.message_hides(message_id, user_id, peer_id) values (:'hidden_id', :'recipient', :'sender');
select unread_count as baseline_unread from public.rpc_get_chat_conversation_summaries(10, 0)
where other_user_id = :'sender' \gset
select ok(public.rpc_get_chat_read_receipt_preference(), 'current accounts default to sharing canonical read receipts');
select throws_ok(format('select public.rpc_ack_chat_receipts(%L, array[]::uuid[], false)', :'sender'),
  '22023', 'chat_receipt_invalid_batch', 'a receipt requires explicit message IDs');
select throws_ok(format('select public.rpc_ack_chat_receipts(%L, array_fill(%L::uuid, array[201]), false)',
  :'sender', :'delivered_id'), '22023', 'chat_receipt_invalid_batch', 'receipt requests are bounded');
select is(public.rpc_ack_chat_receipts(:'other_sender', array[:'delivered_id'::uuid, :'other_id'::uuid], true), 0,
  'wrong-peer and cross-account IDs do not change receipts');

select is(public.rpc_ack_chat_receipts(:'sender', array[:'delivered_id'::uuid, :'delivered_id'::uuid], false), 1,
  'duplicate IDs in an authenticated delivery batch affect the exact canonical row once');
select recipient_delivered_at as first_delivery from public.messages where id = :'delivered_id' \gset
select ok((select recipient_delivered_at >= transaction_timestamp() and recipient_read_at is null and not is_read
  from public.messages where id = :'delivered_id'), 'recipient delivery is timestamped by the database and is not read');
select ok((select delivered_at is null and not is_read from public.messages where id = :'delivered_id'),
  'canonical delivery alone does not set the legacy delivery fields used by the recorded old sender');
select is((select unread_count::integer from public.rpc_get_chat_conversation_summaries(10, 0)
  where other_user_id = :'sender'), :'baseline_unread'::integer, 'delivery alone leaves the recipient unread count unchanged');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'delivered_id'::uuid], false), 0,
  'a second device or retry after lost response is idempotent');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'delivered_id'::uuid, :'other_id'::uuid], true), 1,
  'selective read acknowledges the matching visible message in the requested conversation');
select recipient_read_at as first_read from public.messages where id = :'delivered_id' \gset
select ok((select is_read and recipient_delivered_at = :'first_delivery'::timestamptz
  and recipient_read_at >= recipient_delivered_at from public.messages where id = :'delivered_id'),
  'read preserves first delivery and records server read time');
select ok((select is_read and read_at is not null from public.messages where id = :'delivered_id'),
  'canonical public read still updates the legacy fields used by the recorded old sender');
select ok((select not is_read and recipient_read_at is null and recipient_delivered_at is null
  from public.messages where id = :'unseen_id'), 'opening or reading one row cannot mark an unseen neighbor');
select is((select unread_count::integer from public.rpc_get_chat_conversation_summaries(10, 0)
  where other_user_id = :'sender'), :'baseline_unread'::integer - 1, 'selective read reconciles exactly one unread message');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'read_id'::uuid], true), 1,
  'a valid read received first also establishes delivery');
select ok((select recipient_read_at is not null and recipient_read_at = recipient_delivered_at
  from public.messages where id = :'read_id'), 'read first establishes both timestamps in one write');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'delivered_id'::uuid, :'read_id'::uuid], false), 0,
  'out-of-order delivery cannot degrade existing Read');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'delivered_id'::uuid, :'read_id'::uuid], true), 0,
  'out-of-order and repeated reads preserve previous receipt timestamps');
select ok((select recipient_delivered_at = :'first_delivery'::timestamptz
  and recipient_read_at = :'first_read'::timestamptz from public.messages where id = :'delivered_id'),
  'first confirmed timestamps survive retry and duplicate devices');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'hidden_id'::uuid, :'deleted_id'::uuid], true), 0,
  'hidden history and deletion tombstones cannot produce new receipts');

select is(public.rpc_mark_message_read(:'push_id'), 1, 'installed client read endpoint remains compatible by default');
select ok((select is_read and read_at is not null and recipient_read_at is null and recipient_delivered_at is null
  from public.messages where id = :'push_id'), 'legacy read lacks definitive canonical evidence');
select is(public.rpc_set_chat_read_receipt_preference(false), false, 'recipient can opt out of sharing read receipts');
select is(public.rpc_get_chat_read_receipt_preference(), false, 'recipient opt-out remains active on later requests');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'private_id'::uuid], true), 1,
  'opted-out read can confirm delivery');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'private_id'::uuid], true), 0,
  'repeat opted-out read makes no change after delivery is known');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'private_legacy_id'::uuid], true), 1,
  'an opted-out read acknowledges receipt even when unnormalized legacy timestamps exist');
select ok((select recipient_delivered_at is not null and recipient_read_at is null and not is_read
  and read_at = transaction_timestamp() from public.messages where id = :'private_legacy_id'),
  'delivery does not normalize or promote sender-visible legacy read fields for an opted-out recipient');
select is(public.rpc_mark_messages_read(array[:'private_id'::uuid]), 0,
  'privacy preference applies to installed-client batch reads');
select is(public.rpc_mark_message_read(:'private_id'), 0,
  'privacy preference applies to installed-client individual reads');
update public.messages set is_read = true where id = :'private_id';
select is(public.rpc_mark_chat_thread_read(:'sender'), 0, 'privacy preference applies to legacy thread-wide reads');

set local role authenticated;
select set_config('request.jwt.claim.sub', :'sender', true);
select ok(public.rpc_get_chat_read_receipt_preference(), 'another account cannot change this account read preference');
select ok((select recipient_delivered_at is not null and recipient_read_at is null and not is_read and read_at is null
  from public.messages where id = :'private_id'), 'sender cannot see opt-out reads via canonical or legacy columns');
select ok((select recipient_read_at = :'first_read'::timestamptz from public.messages where id = :'delivered_id'),
  'opt-out does not rewrite an earlier legitimately shared read');

insert into public.blocks(blocker_id, blocked_id) values (:'sender', :'recipient');
select is(public.rpc_ack_chat_receipts(:'recipient', array[:'reverse_id'::uuid], false), 0,
  'a block prevents new acknowledgements from blocker to peer');
select set_config('request.jwt.claim.sub', :'recipient', true);
select is(public.rpc_ack_chat_receipts(:'sender', array[:'blocked_id'::uuid], true), 0,
  'a block prevents new acknowledgements from peer to blocker');
select ok((select recipient_read_at is not null from public.messages where id = :'delivered_id'),
  'blocking preserves already recorded evidence and participant history');

reset role;
select ok(not exists (select from public.messages where id in (:'hidden_id', :'deleted_id', :'other_id', :'reverse_id', :'blocked_id')
  and (recipient_delivered_at is not null or recipient_read_at is not null)), 'all excluded rows remain unchanged');
select * from finish();
rollback;
