\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions, pg_catalog;
select no_plan();
\set sender 'e0110000-0000-4000-8000-000000000003'
\set recipient 'e0110000-0000-4000-8000-000000000004'
\set generation 'aa000000-0000-4000-8000-000000000001'
\set target 'bb000000-0000-4000-8000-000000000001'

set local role authenticated;
select set_config('request.jwt.claim.sub', :'sender', true);
insert into public.messages(sender_id,receiver_id,text,client_message_id)
  values (:'sender',:'recipient','synthetic unread before deletion','cleanup-unread-before');
select set_config('request.jwt.claim.sub', :'recipient', true);
select public.rpc_set_chat_read_receipt_preference(false);
select (public.rpc_chat_private_unread_snapshot(array[:'sender'::uuid],:'generation',:'target')->>'revision')::bigint as original_revision \gset
reset role;
insert into public.account_deletion_requests(id,user_id,reason_keys,status,requested_at)
  values ('e0330000-0000-4000-8000-000000000001',:'recipient',array['test'],'requested',clock_timestamp()-interval '1 hour');
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(public.rpc_prepare_chat_preference_cleanup('e0330000-0000-4000-8000-000000000001',:'generation',:'target')->>'state',
  'pending', 'cleanup captures the unread revision before soft deletion');
reset role;
update auth.users set deleted_at=clock_timestamp() where id=:'recipient';
set local role service_role;
select is(public.rpc_retry_chat_preference_cleanup_jobs(),1,'service retry runs without recipient login');
reset role;
select is((select count(*)::int from private.chat_private_unread_revision where owner_user_id=:'recipient'),0,
  'completed cleanup removes the captured unread revision row');
select is((select state from private.chat_read_preference_cleanup_jobs where request_id='e0330000-0000-4000-8000-000000000001'),
  'completed','job is durably marked completed');
-- Auth soft deletion is not reversibly exposed by Supabase; this synthetic
-- reactivation tests the defensive behavior of restored or manipulated data.
update auth.users set deleted_at=null where id=:'recipient';
set local role authenticated;
select set_config('request.jwt.claim.sub', :'recipient', true);
select is((public.rpc_chat_private_unread_snapshot(array[:'sender'::uuid],:'generation',:'target')->>'revision')::bigint,
  :'original_revision'::bigint,'reactivation preserves the completed unread revision floor');
select set_config('request.jwt.claim.sub', :'sender', true);
insert into public.messages(sender_id,receiver_id,text,client_message_id)
  values (:'sender',:'recipient','synthetic unread after reactivation','cleanup-unread-after');
select set_config('request.jwt.claim.sub', :'recipient', true);
select ok((public.rpc_chat_private_unread_snapshot(array[:'sender'::uuid],:'generation',:'target')->>'revision')::bigint > :'original_revision'::bigint,
  'the next qualifying message advances beyond the tombstone');
reset role;
delete from public.account_deletion_requests where id='e0330000-0000-4000-8000-000000000001';
select is((select count(*)::int from private.chat_read_preference_cleanup_jobs where request_id='e0330000-0000-4000-8000-000000000001'),1,
  'request retention cannot silently remove a completed revision tombstone');

insert into public.account_deletion_requests(id,user_id,reason_keys,status,requested_at)
  values ('e0330000-0000-4000-8000-000000000002',:'recipient',array['test'],'requested',clock_timestamp());
set local role service_role;
select is(public.rpc_prepare_chat_preference_cleanup('e0330000-0000-4000-8000-000000000002',:'generation',:'target')->>'state',
  'pending','a new deletion captures the current unread revision');
set local role authenticated;
select set_config('request.jwt.claim.sub', :'sender', true);
insert into public.messages(sender_id,receiver_id,text,client_message_id)
  values (:'sender',:'recipient','synthetic unread after cleanup capture','cleanup-unread-race');
reset role;
update auth.users set deleted_at=clock_timestamp() where id=:'recipient';
set local role service_role;
select is(public.rpc_retry_chat_preference_cleanup_jobs(),1,'retry detects intervening unread activity');
reset role;
select is((select state from private.chat_read_preference_cleanup_jobs where request_id='e0330000-0000-4000-8000-000000000002'),
  'superseded','a stale cleanup is not rebased to newer unread activity');
select is((select count(*)::int from private.chat_private_unread_revision where owner_user_id=:'recipient'),1,
  'intervening unread activity is never erased by the older job');
select * from finish();
rollback;
