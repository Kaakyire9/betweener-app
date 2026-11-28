\set ON_ERROR_STOP on
begin;
set local search_path=public,extensions,pg_catalog;
select no_plan();
select ok(to_regclass('private.chat_private_unread_revision') is null,'fixture begins without unread revision infrastructure');
insert into auth.users(id) values ('e0440000-0000-4000-8000-000000000001');
insert into public.account_deletion_requests(id,user_id,reason_keys,status)
  values ('e0440000-0000-4000-8000-000000000002','e0440000-0000-4000-8000-000000000001',array['test'],'requested');
set local role authenticated;
select set_config('request.jwt.claim.sub','e0440000-0000-4000-8000-000000000001',true);
select public.rpc_set_chat_read_receipt_preference(false);
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is(public.rpc_prepare_chat_preference_cleanup('e0440000-0000-4000-8000-000000000002',
  'aa000000-0000-4000-8000-000000000001','bb000000-0000-4000-8000-000000000001')->>'state',
  'pending','job captures absence of unread infrastructure');
reset role;
create table private.chat_private_unread_revision(owner_user_id uuid primary key,revision bigint not null);
insert into private.chat_private_unread_revision values ('e0440000-0000-4000-8000-000000000001',3);
update auth.users set deleted_at=clock_timestamp() where id='e0440000-0000-4000-8000-000000000001';
set local role service_role;
select is(public.rpc_retry_chat_preference_cleanup_jobs(),1,'retry checks for unread infrastructure changes');
reset role;
select is((select state from private.chat_read_preference_cleanup_jobs where request_id='e0440000-0000-4000-8000-000000000002'),
  'superseded','cleanup is withheld when unread infrastructure appeared later');
select is((select revision from private.chat_private_unread_revision where owner_user_id='e0440000-0000-4000-8000-000000000001'),
  3::bigint,'later unread state remains intact');
select is((select count(*)::int from private.chat_read_preference_revision_ledger where user_id='e0440000-0000-4000-8000-000000000001'),
  1,'preference ledger is not partially erased');
select * from finish();
rollback;
