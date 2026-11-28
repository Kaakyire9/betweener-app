\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions, pg_catalog;
select no_plan();
\set sender 'e0110000-0000-4000-8000-000000000003'
\set recipient 'e0110000-0000-4000-8000-000000000004'
\set generation 'aa000000-0000-4000-8000-000000000001'
\set target 'bb000000-0000-4000-8000-000000000001'

select ok(not has_function_privilege('anon', 'public.rpc_get_chat_read_preference_snapshot()', 'execute')
  and not has_function_privilege('service_role', 'public.rpc_get_chat_read_preference_snapshot()', 'execute')
  and has_function_privilege('authenticated', 'public.rpc_get_chat_read_preference_snapshot()', 'execute'),
  'only authenticated clients can fetch their own preference snapshot');
select ok(not has_function_privilege('anon', 'public.rpc_ack_chat_read_if_preference_unchanged(uuid,uuid[],text,uuid,uuid)', 'execute')
  and not has_function_privilege('service_role', 'public.rpc_ack_chat_read_if_preference_unchanged(uuid,uuid[],text,uuid,uuid)', 'execute'),
  'guarded read is unavailable to anonymous and service clients');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'sender', true);
insert into public.messages(sender_id,receiver_id,text,client_message_id) values
  (:'sender', :'recipient', 'synthetic guarded read one', 'revision-one'),
  (:'sender', :'recipient', 'synthetic guarded read two', 'revision-two'),
  (:'sender', :'recipient', 'synthetic guarded hidden read', 'revision-hidden');
select id as first_id from public.messages where client_message_id = 'revision-one' \gset
select id as second_id from public.messages where client_message_id = 'revision-two' \gset
select id as hidden_id from public.messages where client_message_id = 'revision-hidden' \gset
select set_config('request.jwt.claim.sub', :'recipient', true);
select (public.rpc_get_chat_read_preference_snapshot()->>'revision') as initial_revision \gset
select ok(public.rpc_get_chat_read_receipt_preference(), 'legacy getter remains enabled by default');
select is(public.rpc_ack_chat_read_if_preference_unchanged(:'sender',array[:'first_id'::uuid],:'initial_revision',:'generation',:'target')->>'kind',
  'submitted', 'unchanged enabled revision permits an authenticated read submission');
select ok((select recipient_read_at is not null and recipient_delivered_at is not null from public.messages where id = :'first_id'),
  'guarded read persists canonical recipient evidence');
select is((public.rpc_ack_chat_read_if_preference_unchanged(:'sender',array[:'first_id'::uuid],:'initial_revision',:'generation',:'target')->>'changed')::integer,
  0, 'repeat submission is idempotent');
select is(public.rpc_ack_chat_read_if_preference_unchanged(:'sender',array[:'first_id'::uuid],:'initial_revision',:'generation',:'target')->>'kind',
  'already_confirmed', 'repeat submission has an explicit canonical outcome');
insert into public.message_hides(message_id,user_id,peer_id) values (:'hidden_id', :'recipient', :'sender');
select is(public.rpc_ack_chat_read_if_preference_unchanged(:'sender',array[:'hidden_id'::uuid],:'initial_revision',:'generation',:'target')->>'kind',
  'ineligible', 'hidden message cannot be acknowledged or misclassified as confirmed');
select throws_ok(format('select public.rpc_ack_chat_read_if_preference_unchanged(%L, array[%L::uuid,%L::uuid], %L, %L, %L)',
  :'sender', :'first_id', :'second_id', :'initial_revision', :'generation', :'target'),
  '22023', 'chat_receipt_invalid_batch', 'mixed-message outcomes are rejected');
select ok(not public.rpc_set_chat_read_receipt_preference(false), 'legacy opt-out still works');
select is(public.rpc_ack_chat_read_if_preference_unchanged(:'sender',array[:'second_id'::uuid],:'initial_revision',:'generation',:'target')->>'kind',
  'privacy_suppressed', 'an old enabled snapshot cannot bypass opt-out');
select ok((select recipient_read_at is null from public.messages where id = :'second_id'), 'opt-out does not disclose read');
select ok(public.rpc_set_chat_read_receipt_preference(true), 'legacy opt-in still works');
select is(public.rpc_ack_chat_read_if_preference_unchanged(:'sender',array[:'second_id'::uuid],:'initial_revision',:'generation',:'target')->>'kind',
  'withheld', 'toggle away and back invalidates an older snapshot');
select (public.rpc_get_chat_read_preference_snapshot()->>'revision') as fresh_revision \gset
select isnt(:'fresh_revision'::text, :'initial_revision'::text, 'preference revision advances monotonically');
select is(public.rpc_ack_chat_read_if_preference_unchanged(:'sender',array[:'second_id'::uuid],:'fresh_revision',
  'aa000000-0000-4000-8000-000000000002',:'target')->>'kind', 'withheld',
  'a matching preference revision cannot cross a different generation');
select is(public.rpc_ack_chat_read_if_preference_unchanged(:'sender',array[:'second_id'::uuid],:'fresh_revision',
  :'generation','bb000000-0000-4000-8000-000000000002')->>'kind', 'withheld',
  'a matching preference revision cannot cross a different target');
select ok((select recipient_read_at is null from public.messages where id = :'second_id'),
  'a generation or target mismatch leaves read unpublished');
select is(public.rpc_ack_chat_read_if_preference_unchanged(:'sender',array[:'second_id'::uuid],:'fresh_revision',:'generation',:'target')->>'kind',
  'submitted', 'a fresh enabled snapshot is accepted');
select ok((select recipient_read_at is not null from public.messages where id = :'second_id'), 'fresh snapshot publishes read');
select throws_ok(format('select public.rpc_ack_chat_read_if_preference_unchanged(%L, array[%L::uuid], %L, %L, %L)',
  :'sender', :'second_id', 'invalid', :'generation', :'target'), '22023', 'chat_receipt_invalid_batch', 'invalid revisions fail closed');
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000021', true);
select is(public.rpc_ack_chat_read_if_preference_unchanged(:'sender',array[:'second_id'::uuid],:'fresh_revision',:'generation',:'target')->>'kind',
  'ineligible', 'a nonparticipant cannot acknowledge another recipient message');
select set_config('request.jwt.claim.sub', '', true);
select throws_ok('select public.rpc_get_chat_read_preference_snapshot()', '42501', 'chat_receipt_auth_required',
  'a missing identity cannot obtain a preference snapshot');
select set_config('request.jwt.claim.sub', :'recipient', true);
reset role;
select throws_ok(format('delete from private.chat_read_receipt_preferences where user_id = %L', :'recipient'),
  '42501', 'chat_preference_use_setter', 'direct preference deletion is rejected');
set local role authenticated;
select ok(public.rpc_set_chat_read_receipt_preference(false) = false, 'legacy setter retains preference control');
select isnt(public.rpc_get_chat_read_preference_snapshot()->>'revision', :'fresh_revision',
  'a subsequent setter cannot reuse a prior revision');
select ok(not (public.rpc_get_chat_read_preference_snapshot()->>'enabled')::boolean,
  'updated preference is visible in a fresh owner snapshot');
select (public.rpc_get_chat_read_preference_snapshot()->>'revision') as cas_revision \gset
select is(public.rpc_set_chat_read_preference_if_revision(true, :'cas_revision', :'generation', :'target')->>'kind',
  'applied', 'a generation-bound CAS applies the current desired preference');
select is(public.rpc_set_chat_read_preference_if_revision(false, :'cas_revision', :'generation', :'target')->>'kind',
  'conflict', 'a late older CAS cannot overwrite a newer successful preference');
select ok((public.rpc_get_chat_read_preference_snapshot()->>'enabled')::boolean,
  'the stale request did not change the newer preference');
select (public.rpc_get_chat_read_preference_snapshot()->>'revision') as cas_new_revision \gset
select is(public.rpc_set_chat_read_preference_if_revision(false, :'cas_new_revision',
  'aa000000-0000-4000-8000-000000000002', :'target')->>'kind', 'withheld',
  'a CAS cannot cross a restored generation');
reset role;
insert into auth.users(id) values ('e0110000-0000-4000-8000-999999999999');
set local role authenticated;
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-999999999999', true);
select public.rpc_set_chat_read_receipt_preference(false);
reset role;
insert into public.account_deletion_requests(id,user_id,reason_keys,status)
  values ('e0110000-0000-4000-8000-888888888888','e0110000-0000-4000-8000-999999999999',array['test'],'requested');
set local role service_role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select is(public.rpc_prepare_chat_preference_cleanup('e0110000-0000-4000-8000-888888888888', :'generation', :'target')->>'state',
  'pending', 'deletion cleanup is prepared before Auth deletion');
select is(public.rpc_prepare_chat_preference_cleanup('e0110000-0000-4000-8000-888888888888', :'generation', :'target')->>'state',
  'pending', 'preparing the same deletion request is idempotent');
select is(public.rpc_retry_chat_preference_cleanup_jobs(), 1, 'a retry before Auth deletion preserves the pending job');
select throws_ok($q$select public.rpc_clear_deleted_chat_preference_revision(
  'e0110000-0000-4000-8000-888888888888', 'e0110000-0000-4000-8000-999999999999')$q$,
  '55000', 'ACCOUNT_DELETION_CLEANUP_PENDING', 'cleanup waits while the account is still active');
reset role;
update auth.users set deleted_at = clock_timestamp() where id = 'e0110000-0000-4000-8000-999999999999';
set local role authenticated;
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-999999999999', true);
select throws_ok('select public.rpc_get_chat_read_preference_snapshot()', '42501', 'chat_receipt_auth_required',
  'an unexpired token for a soft-deleted account cannot obtain a snapshot');
reset role;
set local role service_role;
select throws_ok($q$select public.rpc_clear_deleted_chat_preference_revision(
  'e0110000-0000-4000-8000-888888888888', 'e0110000-0000-4000-8000-000000000004')$q$,
  '22023', 'ACCOUNT_DELETION_REQUEST_INVALID', 'cleanup rejects a different owner');
reset role;
update private.chat_read_preference_cleanup_jobs set next_attempt_at=clock_timestamp()
  where request_id='e0110000-0000-4000-8000-888888888888';
set local role service_role;
select is(public.rpc_retry_chat_preference_cleanup_jobs(), 1, 'durable retry completes after Auth deletion without owner login');
select lives_ok($q$select public.rpc_clear_deleted_chat_preference_revision(
  'e0110000-0000-4000-8000-888888888888', 'e0110000-0000-4000-8000-999999999999')$q$,
  'service cleanup accepts a matching soft-deleted account');
reset role;
update public.account_deletion_requests set status = 'completed'
  where id = 'e0110000-0000-4000-8000-888888888888';
set local role service_role;
select lives_ok($q$select public.rpc_clear_deleted_chat_preference_revision(
  'e0110000-0000-4000-8000-888888888888', 'e0110000-0000-4000-8000-999999999999')$q$,
  'service cleanup is idempotent after the request completes');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-999999999999', true);
select throws_ok('select public.rpc_set_chat_read_receipt_preference(true)', '42501', 'chat_receipt_auth_required',
  'a soft-deleted account cannot recreate its ledger with an unexpired token');
reset role;
select ok((select not share_read_receipts from private.chat_read_receipt_preferences
  where user_id = 'e0110000-0000-4000-8000-999999999999'), 'pre-existing privacy setting is retained');
select is((select count(*)::integer from private.chat_read_preference_revision_ledger
  where user_id = 'e0110000-0000-4000-8000-999999999999'), 0, 'soft-delete cleanup removes the new ledger');
-- A synthetic reactivation models recovery from an older snapshot.  Auth
-- soft deletion itself is not reversible through the supported Auth API.
select chat_preference_revision as before_cleanup_revision
  from private.chat_read_receipt_preferences
  where user_id = 'e0110000-0000-4000-8000-999999999999' \gset
update auth.users set deleted_at = null where id = 'e0110000-0000-4000-8000-999999999999';
set local role authenticated;
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-999999999999', true);
select is((public.rpc_get_chat_read_preference_snapshot()->>'revision')::bigint, :'before_cleanup_revision'::bigint,
  'cleanup cannot reset the revision on synthetic reactivation');
select public.rpc_set_chat_read_receipt_preference(true);
select ok((public.rpc_get_chat_read_preference_snapshot()->>'revision')::bigint > :'before_cleanup_revision'::bigint,
  'recreated ledger advances beyond the deleted ledger revision');
reset role;
delete from auth.users where id = 'e0110000-0000-4000-8000-999999999999';
select is((select count(*)::integer from private.chat_read_preference_revision_ledger
  where user_id = 'e0110000-0000-4000-8000-999999999999'), 0, 'account erasure cascades the private revision ledger');

-- A stale operation must not clean a newer generation or a later request.
insert into auth.users(id) values ('e0110000-0000-4000-8000-999999999998');
insert into public.account_deletion_requests(id,user_id,reason_keys,status,requested_at)
  values ('e0110000-0000-4000-8000-888888888887','e0110000-0000-4000-8000-999999999998',array['test'],'requested',clock_timestamp()-interval '1 hour');
set local role authenticated;
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-999999999998', true);
select public.rpc_set_chat_read_receipt_preference(false);
set local role service_role;
select public.rpc_prepare_chat_preference_cleanup('e0110000-0000-4000-8000-888888888887', :'generation', :'target');
reset role;
update auth.users set deleted_at=clock_timestamp() where id='e0110000-0000-4000-8000-999999999998';
select set_config('test.cleanup_generation','aa000000-0000-4000-8000-000000000002',true);
set local role service_role;
select is(public.rpc_retry_chat_preference_cleanup_jobs(),1,'a stale generation is processed conservatively');
reset role;
select is((select state from private.chat_read_preference_cleanup_jobs where request_id='e0110000-0000-4000-8000-888888888887'),
  'superseded','old generation cannot authorize cleanup');
select is((select count(*)::int from private.chat_read_preference_revision_ledger where user_id='e0110000-0000-4000-8000-999999999998'),
  1,'stale generation leaves the ledger intact');
select set_config('test.cleanup_generation','',true);
update auth.users set deleted_at=null where id='e0110000-0000-4000-8000-999999999998';
insert into public.account_deletion_requests(id,user_id,reason_keys,status,requested_at)
  values ('e0110000-0000-4000-8000-888888888886','e0110000-0000-4000-8000-999999999998',array['test'],'requested',clock_timestamp()-interval '30 minutes');
set local role service_role;
select public.rpc_prepare_chat_preference_cleanup('e0110000-0000-4000-8000-888888888886', :'generation', :'target');
reset role;
insert into public.account_deletion_requests(id,user_id,reason_keys,status,requested_at)
  values ('e0110000-0000-4000-8000-888888888885','e0110000-0000-4000-8000-999999999998',array['test'],'requested',clock_timestamp());
update auth.users set deleted_at=clock_timestamp() where id='e0110000-0000-4000-8000-999999999998';
set local role service_role;
select is(public.rpc_retry_chat_preference_cleanup_jobs(),1,'an older deletion request is examined on retry');
reset role;
select is((select state from private.chat_read_preference_cleanup_jobs where request_id='e0110000-0000-4000-8000-888888888886'),
  'superseded','later deletion operation supersedes the old job');
select is((select count(*)::int from private.chat_read_preference_revision_ledger where user_id='e0110000-0000-4000-8000-999999999998'),
  1,'old operation cannot erase later account state');
select * from finish();
rollback;
