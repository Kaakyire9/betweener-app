-- Inserted into the M1.2 disposable fixture after publication, before block.
-- The Auth row update models soft deletion; it is not an Auth API test.
reset role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.jwt.claim.sub', '', true);
select set_config('app.profile_guard_write', 'on', true);
update public.profiles set public_key = 'synthetic-profile-public-key' where user_id = :'sender';
select set_config('app.profile_guard_write', 'off', true);
select :'sender' || '/' || :'recipient' || '/retention-once/b0230000-0000-4000-8000-000000000010-once.enc' as retention_once_path \gset
insert into storage.objects(bucket_id, name, owner_id, metadata)
values ('chat-media', :'retention_once_path', :'sender', '{"size":96,"mimetype":"application/octet-stream"}');
select id as retention_once_message from public.rpc_finalize_chat_attachment(
  p_sender_id => :'sender', p_receiver_id => :'recipient', p_client_message_id => 'retention-once',
  p_attachment_id => 'b0230000-0000-4000-8000-000000000010', p_attachment_type => 'image',
  p_bucket_id => 'chat-media', p_storage_path => :'retention_once_path', p_original_name => 'fixture.enc',
  p_mime_type => 'image/jpeg', p_validation_details => jsonb_build_object('byte_size_verified', true, 'ciphertext_verified', true),
  p_byte_size => 96, p_is_view_once => true, p_encrypted_key_sender => 'synthetic-sender-key',
  p_encrypted_key_receiver => 'synthetic-recipient-key', p_encrypted_key_nonce => 'synthetic-key-nonce',
  p_encrypted_media_nonce => 'synthetic-media-nonce', p_encrypted_media_alg => 'nacl-secretbox',
  p_sender_public_key => 'synthetic-sender-public-key') \gset

savepoint retention_missing_sender_key;
update public.message_attachment_secrets set sender_public_key = null
where attachment_id = 'b0230000-0000-4000-8000-000000000010';
set local role authenticated;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'recipient', true);
select throws_ok(format('select public.rpc_claim_view_once_attachment(%L)', :'retention_once_message'),
  'P0002', 'view_once_sender_key_not_found', 'missing sender snapshot is rejected before a view-once claim');
select is((select count(*) from public.message_views where message_id = :'retention_once_message'),
  0::bigint, 'a missing sender snapshot does not consume the view-once message');
rollback to savepoint retention_missing_sender_key;

savepoint retention_sender_deletion;
insert into public.account_deletion_requests(id, user_id, profile_id, reason_keys, status)
values ('b0240000-0000-4000-8000-000000000001', :'sender',
  'b0220000-0000-4000-8000-000000000001', array['privacy_concerns'], 'requested');
set local role service_role;
select public.rpc_mask_account_deletion_profile('b0240000-0000-4000-8000-000000000001');
reset role;
delete from public.matches where user1_id = 'b0220000-0000-4000-8000-000000000001'
  or user2_id = 'b0220000-0000-4000-8000-000000000001';
update auth.users set deleted_at = clock_timestamp() where id = :'sender';
select is((select count(*) from public.message_attachment_secrets
  where attachment_id = 'b0230000-0000-4000-8000-000000000010'
    and sender_public_key = 'synthetic-sender-public-key'), 1::bigint,
  'sender masking leaves the message-specific view-once sender key snapshot intact');
select ok((select public_key is null from public.profiles where user_id = :'sender'),
  'sender profile key is cleared by the actual deletion mask');
select is((select count(*) from private.relationship_acceptance_proofs
  where profile_a_id = least('b0220000-0000-4000-8000-000000000001'::uuid, :'recipient_profile'::uuid)
    and profile_b_id = greatest('b0220000-0000-4000-8000-000000000001'::uuid, :'recipient_profile'::uuid)),
  0::bigint, 'removing the match also removes its original acceptance proof');
set local role authenticated;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'recipient', true);
select is((select count(*) from storage.objects where name in (:'photo_path', :'preview_path', :'voice_path', :'legacy_path')),
  4::bigint, 'remaining recipient can read published ordinary and typed legacy objects after sender soft-deletion');
select is((select count(*) from public.messages where client_message_id in ('m12-photo','m12-voice','m12-typed')),
  3::bigint, 'remaining recipient can read their retained message rows after sender soft-deletion');
select ok(exists(select 1 from public.rpc_get_chat_conversation_summaries(200, 0)
  where other_user_id = :'sender'), 'remaining recipient can discover a retained conversation summary');
select throws_ok(format('select public.rpc_claim_view_once_attachment(%L)', :'retention_once_message'),
  '42501', 'view_once_access_denied', 'unopened view-once is denied after sender match removal');
select is((select count(*) from public.message_views where message_id = :'retention_once_message'),
  0::bigint, 'denied view-once claim does not consume the message');
select set_config('request.jwt.claim.sub', :'unrelated', true);
select is((select count(*) from storage.objects where name in (:'photo_path', :'preview_path', :'voice_path', :'legacy_path')),
  0::bigint, 'an unrelated principal remains unable to read retained media');
select is((select count(*) from public.messages where client_message_id in ('m12-photo','m12-voice','m12-typed')),
  0::bigint, 'an unrelated principal remains unable to read retained message rows');
rollback to savepoint retention_sender_deletion;

savepoint retention_recipient_deletion;
reset role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select set_config('request.jwt.claim.sub', '', true);
insert into public.account_deletion_requests(id, user_id, profile_id, reason_keys, status)
values ('b0240000-0000-4000-8000-000000000002', :'recipient', :'recipient_profile', array['privacy_concerns'], 'requested');
set local role service_role;
select public.rpc_mask_account_deletion_profile('b0240000-0000-4000-8000-000000000002');
reset role;
delete from public.matches where user1_id = :'recipient_profile' or user2_id = :'recipient_profile';
update auth.users set deleted_at = clock_timestamp() where id = :'recipient';
set local role authenticated;
select set_config('request.jwt.claims', '', true);
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'sender', true);
select is((select count(*) from storage.objects where name in (:'photo_path', :'preview_path', :'voice_path', :'legacy_path')),
  4::bigint, 'remaining sender can read published ordinary and typed legacy objects after recipient soft-deletion');
select is((select count(*) from public.messages where client_message_id in ('m12-photo','m12-voice','m12-typed')),
  3::bigint, 'remaining sender can read their retained message rows after recipient soft-deletion');
select ok(exists(select 1 from public.rpc_get_chat_conversation_summaries(200, 0)
  where other_user_id = :'recipient'), 'remaining sender can discover a retained conversation summary');
select set_config('request.jwt.claim.sub', :'unrelated', true);
select is((select count(*) from storage.objects where name in (:'photo_path', :'preview_path', :'voice_path', :'legacy_path')),
  0::bigint, 'an unrelated principal remains unable to read media after recipient deletion');
rollback to savepoint retention_recipient_deletion;
set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'recipient', true);
