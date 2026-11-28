\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions, pg_catalog;
select no_plan();
\set sender 'e0110000-0000-4000-8000-000000000003'
\set recipient 'e0110000-0000-4000-8000-000000000004'
\set generation 'aa000000-0000-4000-8000-000000000001'
\set target 'bb000000-0000-4000-8000-000000000001'

select ok(not has_function_privilege('authenticated','private.rpc_ack_chat_receipts_bmre_legacy(uuid,uuid[],boolean)','execute'),
  'authenticated clients cannot call the original read writer');
select ok(not has_function_privilege('anon','public.rpc_ack_chat_receipts(uuid,uuid[],boolean)','execute')
  and has_function_privilege('authenticated','public.rpc_ack_chat_receipts(uuid,uuid[],boolean)','execute'),
  'public delivery wrapper retains authenticated-only access');
set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'sender', true);
insert into public.messages(sender_id,receiver_id,text,client_message_id) values
  (:'sender',:'recipient','synthetic old read','legacy-containment-one'),
  (:'sender',:'recipient','synthetic delivery','legacy-containment-two'),
  (:'sender',:'recipient','synthetic direct update','legacy-containment-three'),
  (:'sender',:'recipient','synthetic guarded read','legacy-containment-four'),
  (:'sender',:'recipient','synthetic thread read','legacy-containment-five'),
  (:'sender',:'recipient','synthetic recovered read','legacy-containment-six');
select id as first_id from public.messages where client_message_id = 'legacy-containment-one' \gset
select id as delivery_id from public.messages where client_message_id = 'legacy-containment-two' \gset
select id as direct_id from public.messages where client_message_id = 'legacy-containment-three' \gset
select id as guarded_id from public.messages where client_message_id = 'legacy-containment-four' \gset
select id as thread_id from public.messages where client_message_id = 'legacy-containment-five' \gset
select id as recovered_id from public.messages where client_message_id = 'legacy-containment-six' \gset
select set_config('request.jwt.claim.sub', :'recipient', true);
select set_config('test.legacy_fenced', 'true', true);
select throws_ok(format('select public.rpc_mark_message_read(%L)', :'first_id'), 'P0001', 'CHAT_GENERATION_FENCED',
  'legacy private-seen calls respect the normal-generation fence');
select throws_ok(format('select public.rpc_ack_chat_receipts(%L, array[%L::uuid], true)', :'sender', :'delivery_id'),
  'P0001', 'CHAT_GENERATION_FENCED', 'legacy delivery calls respect the normal-generation fence');
select throws_ok('select public.rpc_set_chat_read_receipt_preference(false)', 'P0001', 'CHAT_GENERATION_FENCED',
  'legacy preference calls respect the normal-generation fence');
select set_config('test.legacy_fenced', '', true);
select ok(not public.rpc_set_chat_read_receipt_preference(false), 'recipient disables public reads');
select (public.rpc_get_chat_read_preference_snapshot()->>'revision') as offline_revision \gset
select throws_ok('select public.rpc_set_chat_read_receipt_preference(true)', '0A000',
  'CHAT_LEGACY_OPT_IN_REQUIRES_VERSIONED_CLIENT', 'a delayed legacy opt-in cannot undo opt-out');
select ok(not (public.rpc_get_chat_read_preference_snapshot()->>'enabled')::boolean,
  'the rejected legacy opt-in leaves sharing disabled');
select is(public.rpc_set_chat_read_preference_if_revision(true, :'offline_revision', :'generation', :'target')->>'kind',
  'applied', 'the recipient can re-enable sharing through the versioned path');
select (public.rpc_get_chat_read_preference_snapshot()->>'revision') as current_revision \gset
select ok(public.rpc_set_chat_read_receipt_preference(true), 'legacy opt-in is idempotent while already enabled');
select is(public.rpc_get_chat_read_preference_snapshot()->>'revision', :'current_revision',
  'an idempotent old opt-in does not overwrite or increment the current preference');
select is(public.rpc_mark_message_read(:'first_id'), 1, 'legacy single-read call records private seen');
select is(public.rpc_mark_message_read(:'first_id'), 0, 'legacy private-seen recording is idempotent');
select is((select count(*)::integer from public.rpc_chat_private_seen(array[:'first_id'::uuid])), 1,
  'the recipient can recover the private-seen record');
select ok((select not is_read and read_at is null and recipient_read_at is null from public.messages where id = :'first_id'),
  'unknown read-time preference never produces public read');
select is(public.rpc_ack_chat_receipts(:'sender',array[:'delivery_id'::uuid],true), 1,
  'legacy public ack still records recipient delivery');
select ok((select recipient_delivered_at is not null and recipient_read_at is null and not is_read and read_at is null
  from public.messages where id = :'delivery_id'), 'legacy ack flag cannot publish a read');
select throws_ok(format('select public.rpc_chat_recovered_ack_receipts(%L,%L,%L,%L,array[%L::uuid],true)',
  :'generation', :'target', 'cc000000-0000-4000-8000-000000000002', :'sender', :'recovered_id'),
  'P0001', 'bad permit', 'recovery acknowledgements still validate their permit');
select is(public.rpc_chat_recovered_ack_receipts(:'generation',:'target','cc000000-0000-4000-8000-000000000001',
  :'sender',array[:'recovered_id'::uuid],true), 1, 'valid recovery legacy ack records delivery');
select ok((select recipient_delivered_at is not null and recipient_read_at is null and not is_read and read_at is null
  from public.messages where id = :'recovered_id'), 'recovery legacy ack cannot publish an unversioned read');
update public.messages set is_read = true, read_at = clock_timestamp() where id = :'direct_id';
select ok((select not is_read and read_at is null and recipient_read_at is null from public.messages where id = :'direct_id'),
  'direct legacy receipt writes cannot publish a read');
select is(public.rpc_ack_chat_read_if_preference_unchanged(:'sender', array[:'guarded_id'::uuid], :'offline_revision', :'generation', :'target')->>'kind',
  'withheld', 'stale preference revision is withheld even after opt-in');
select (public.rpc_get_chat_read_preference_snapshot()->>'revision') as fresh_revision \gset
select is(public.rpc_ack_chat_read_if_preference_unchanged(:'sender', array[:'guarded_id'::uuid], :'fresh_revision', :'generation', :'target')->>'kind',
  'submitted', 'current versioned read can publish through the guarded path');
select ok((select is_read and read_at is not null and recipient_read_at is not null from public.messages where id = :'guarded_id'),
  'guarded read reaches both canonical and legacy sender fields');
select is(public.rpc_mark_messages_read(array[:'direct_id'::uuid, :'delivery_id'::uuid]), 2,
  'legacy batch read stores private seen for each owned message');
select ok((select count(*) = 2 from public.rpc_chat_private_seen(array[:'direct_id'::uuid, :'delivery_id'::uuid])),
  'private-seen batch is queryable independently of public reads');
select unread_count as legacy_summary_before from public.rpc_get_chat_conversation_summaries(200,0)
  where other_user_id = :'sender' \gset
select ok(public.rpc_mark_chat_thread_read(:'sender') >= 1, 'legacy thread call records remaining private seen');
select ok((select count(*) = 1 from public.rpc_chat_private_seen(array[:'thread_id'::uuid])),
  'thread-wide private-seen uses the same owner-scoped contract');
select ok((select not is_read and read_at is null and recipient_read_at is null from public.messages where id = :'thread_id'),
  'legacy thread read does not disclose a sender-visible read');
select is((select unread_count from public.rpc_chat_private_unread(array[:'sender'::uuid])), 0::bigint,
  'private unread clears after the legacy thread read');
select ok(:'legacy_summary_before'::integer > 0 and
  (select unread_count from public.rpc_get_chat_conversation_summaries(200,0) where other_user_id = :'sender') = :'legacy_summary_before'::integer,
  'legacy shared-field summary remains stale rather than erasing unread unconditionally');
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000021', true);
select is(public.rpc_mark_message_read(:'first_id'), 0, 'another account cannot mark the message private seen');
select is((select count(*)::integer from public.rpc_chat_private_seen(array[:'first_id'::uuid])), 0,
  'another account cannot inspect the recipient private-seen marker');
reset role;
select * from finish();
rollback;
