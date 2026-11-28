-- Inserted into the synthetic M1.2 sender-deletion savepoint before masking.
select ok(not has_function_privilege('authenticated',
  'public.rpc_test_capture_view_once_departure_draft(uuid,uuid,uuid,uuid)', 'EXECUTE'),
  'authenticated clients cannot manufacture departure evidence');
set local role service_role;
select throws_ok(format('select public.rpc_test_capture_view_once_departure_draft(%L,%L,%L,%L)',
  'b0240000-0000-4000-8000-000000000001', :'retention_once_message',
  'b0250000-0000-4000-8000-000000000003','b0250000-0000-4000-8000-000000000002'),
  '42501', 'generation_mismatch', 'wrong generation cannot capture evidence');
reset role;
savepoint draft_missing_key;
update public.message_attachment_secrets set sender_public_key=null
  where attachment_id='b0230000-0000-4000-8000-000000000010';
set local role service_role;
select is(public.rpc_test_capture_view_once_departure_draft('b0240000-0000-4000-8000-000000000001',
  :'retention_once_message','b0250000-0000-4000-8000-000000000001','b0250000-0000-4000-8000-000000000002'),
  false, 'missing sender snapshot is not captured');
rollback to savepoint draft_missing_key;
savepoint draft_revoked_consent;
reset role;
update private.relationship_acceptance_proofs set revoked_at=clock_timestamp()
  where profile_a_id=least('b0220000-0000-4000-8000-000000000001'::uuid,:'recipient_profile'::uuid)
    and profile_b_id=greatest('b0220000-0000-4000-8000-000000000001'::uuid,:'recipient_profile'::uuid);
set local role service_role;
select is(public.rpc_test_capture_view_once_departure_draft('b0240000-0000-4000-8000-000000000001',
  :'retention_once_message','b0250000-0000-4000-8000-000000000001','b0250000-0000-4000-8000-000000000002'),
  false, 'revoked relationship cannot create evidence');
rollback to savepoint draft_revoked_consent;
savepoint draft_unverified_label;
reset role;
delete from private.relationship_acceptance_proofs
  where profile_a_id=least('b0220000-0000-4000-8000-000000000001'::uuid,:'recipient_profile'::uuid)
    and profile_b_id=greatest('b0220000-0000-4000-8000-000000000001'::uuid,:'recipient_profile'::uuid);
set local role service_role;
select is(public.rpc_test_capture_view_once_departure_draft('b0240000-0000-4000-8000-000000000001',
  :'retention_once_message','b0250000-0000-4000-8000-000000000001','b0250000-0000-4000-8000-000000000002'),
  false, 'a legacy accepted label without independent consent is not captured');
rollback to savepoint draft_unverified_label;
savepoint draft_blocked;
reset role;
insert into public.blocks(blocker_id,blocked_id) values (:'recipient',:'sender');
set local role service_role;
select is(public.rpc_test_capture_view_once_departure_draft('b0240000-0000-4000-8000-000000000001',
  :'retention_once_message','b0250000-0000-4000-8000-000000000001','b0250000-0000-4000-8000-000000000002'),
  false, 'a blocked relationship cannot create evidence');
rollback to savepoint draft_blocked;
set local role service_role;
select is(public.rpc_test_capture_view_once_departure_draft('b0240000-0000-4000-8000-000000000001',
  :'retention_once_message','b0250000-0000-4000-8000-000000000001','b0250000-0000-4000-8000-000000000002'),
  true, 'verified sender and exact encrypted attachment can be captured before masking');
select is(public.rpc_test_capture_view_once_departure_draft('b0240000-0000-4000-8000-000000000001',
  :'retention_once_message','b0250000-0000-4000-8000-000000000001','b0250000-0000-4000-8000-000000000002'),
  false, 'a conflicting duplicate is not silently accepted as a new capture');
reset role;
select is((select count(*) from private.chat_view_once_departure_evidence_draft where message_id=:'retention_once_message'
  and receiver_id=:'recipient' and sender_id=:'sender' and sender_public_key='synthetic-sender-public-key'),
  1::bigint, 'only the exact recipient and message key were snapshotted');
