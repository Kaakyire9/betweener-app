-- Synthetic rows only; run against a disposable, fully migrated local database.
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions, pg_catalog;
select no_plan();
select ok(private.chat_dr2_ordinary_open(), 'fixture is in ordinary Chat generation');
select set_config('request.jwt.claim.role', 'service_role', true);

insert into public.chat_attachment_cleanup_queue(bucket_id,storage_path,reason,delete_after)
values ('chat-media','cleanup-fence-test/a','expired',clock_timestamp()) returning id as queue_id \gset
set local role service_role;
select queue_id as claimed_id, claim_token as token1 from public.rpc_claim_chat_attachment_cleanup_fenced(1) \gset
reset role;
select is(:'claimed_id'::bigint, :'queue_id'::bigint, 'claims due row');
select ok(public.rpc_chat_attachment_cleanup_claim_is_current_fenced(:'queue_id',:'token1'), 'new token is current');
select ok(not public.rpc_chat_attachment_cleanup_claim_is_current_fenced(:'queue_id',null), 'null token is not current');
select ok(not public.rpc_complete_chat_attachment_cleanup_fenced(:'queue_id',gen_random_uuid()), 'wrong token cannot complete');
select is(public.rpc_fail_chat_attachment_cleanup_fenced(:'queue_id',null,'error'), 'stale', 'null token cannot fail');

-- Existing cancellation and consume writers reset the claim when rescheduling.
update public.chat_attachment_cleanup_queue set status = 'scheduled', processing_started_at = null
where id = :'queue_id';
select ok(not public.rpc_chat_attachment_cleanup_claim_is_current_fenced(:'queue_id',:'token1'), 'reschedule invalidates token');
select claim_token as token2 from public.rpc_claim_chat_attachment_cleanup_fenced(1) \gset
select isnt(:'token1'::uuid, :'token2'::uuid, 'reclaim uses new token');
select is(public.rpc_fail_chat_attachment_cleanup_fenced(:'queue_id',:'token1','old worker'), 'stale', 'old failure cannot change newer claim');
select ok(not public.rpc_complete_chat_attachment_cleanup_fenced(:'queue_id',:'token1'), 'old completion cannot change newer claim');
update public.chat_attachment_cleanup_queue set storage_path = 'cleanup-fence-test/changed' where id = :'queue_id';
select ok(not public.rpc_chat_attachment_cleanup_claim_is_current_fenced(:'queue_id',:'token2'), 'changing the target invalidates claim');

-- An expired lease is reclaimed with a new token, not completed by its owner.
update public.chat_attachment_cleanup_queue set status='scheduled',processing_started_at=null where id=:'queue_id';
select claim_token as token3 from public.rpc_claim_chat_attachment_cleanup_fenced(1) \gset
-- Model an elapsed claim without disabling the invalidation trigger: replace
-- both the start time and token and then exercise the resulting stale lease.
update public.chat_attachment_cleanup_queue set processing_started_at=clock_timestamp()-interval '16 minutes',claim_token=gen_random_uuid()
where id=:'queue_id' returning claim_token as expired_token \gset
select ok(not public.rpc_chat_attachment_cleanup_claim_is_current_fenced(:'queue_id',:'expired_token'), 'elapsed lease is not current');
select ok(not public.rpc_complete_chat_attachment_cleanup_fenced(:'queue_id',:'expired_token'), 'expired owner cannot complete');
select claim_token as token4 from public.rpc_claim_chat_attachment_cleanup_fenced(1) \gset
select isnt(:'expired_token'::uuid, :'token4'::uuid, 'expired lease is reclaimed with a new token');
select is(public.rpc_fail_chat_attachment_cleanup_fenced(:'queue_id',:'token4','fixture'), 'failed', 'active failure is recorded');
update public.chat_attachment_cleanup_queue set status='scheduled',attempts=11,processing_started_at=null where id=:'queue_id';
select claim_token as token5 from public.rpc_claim_chat_attachment_cleanup_fenced(1) \gset
select is(public.rpc_fail_chat_attachment_cleanup_fenced(:'queue_id',:'token5','fixture'), 'dead_letter', 'twelfth failure is dead lettered');

insert into auth.users(id) values ('e4510000-0000-4000-8000-000000000001'),('e4510000-0000-4000-8000-000000000002');
select set_config('app.profile_guard_write', 'on', true);
insert into public.notification_prefs(user_id,push_enabled,matches)
values ('e4510000-0000-4000-8000-000000000001',false,false),('e4510000-0000-4000-8000-000000000002',false,false)
on conflict (user_id) do update set push_enabled=false,matches=false;
insert into public.profiles(id,user_id,full_name,age,gender,profile_completed,verification_level,
  min_age_interest,max_age_interest,age_preference_confirmed_at,phone_verified,phone_number,identity_status,region)
values
  ('e4520000-0000-4000-8000-000000000001','e4510000-0000-4000-8000-000000000001','Cleanup Sender',30,'MALE',true,1,18,99,now(),true,'+447500207451','active','London'),
  ('e4520000-0000-4000-8000-000000000002','e4510000-0000-4000-8000-000000000002','Cleanup Receiver',30,'FEMALE',true,1,18,99,now(),true,'+447500207452','active','London');
select set_config('app.profile_guard_write', 'off', true);
set local role authenticated;
select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','e4510000-0000-4000-8000-000000000001',true);
select public.rpc_create_intent_request('e4520000-0000-4000-8000-000000000002','connect',null,null,null,'{}'::jsonb) as invitation \gset
select set_config('request.jwt.claim.sub','e4510000-0000-4000-8000-000000000002',true);
select public.rpc_decide_intent_request(:'invitation','accept');
reset role;
select set_config('request.jwt.claim.role','service_role',true);
select set_config('request.jwt.claim.sub','',true);
set local role service_role;
select ok(public.can_users_chat('e4510000-0000-4000-8000-000000000001','e4510000-0000-4000-8000-000000000002'), 'fixture has mutual consent');
reset role;
insert into storage.buckets(id,name,public) values ('chat-media','chat-media',false) on conflict (id) do nothing;
select 'e4510000-0000-4000-8000-000000000001/e4510000-0000-4000-8000-000000000002/cleanup-fence-test/e4530000-0000-4000-8000-000000000001-photo.jpg' as attachment_path \gset
insert into storage.objects(bucket_id,name,owner_id,metadata)
values ('chat-media',:'attachment_path','e4510000-0000-4000-8000-000000000001','{"size":128,"mimetype":"application/octet-stream"}');
-- Exercise the same real finalizer used by the previously passing opaque-photo
-- fixture. This creates a ready view-once image and its matching secrets.
set local role service_role;
select id as message_id from public.rpc_finalize_chat_attachment_v3(
  p_sender_id => 'e4510000-0000-4000-8000-000000000001',
  p_receiver_id => 'e4510000-0000-4000-8000-000000000002',
  p_client_message_id => 'cleanup-fence-test',
  p_attachment_id => 'e4530000-0000-4000-8000-000000000001',
  p_attachment_type => 'image', p_bucket_id => 'chat-media', p_storage_path => :'attachment_path',
  p_original_name => 'fixture.jpg', p_mime_type => 'image/jpeg', p_byte_size => 128,
  p_width => null, p_height => null, p_duration_ms => null, p_caption => '',
  p_reply_to_message_id => null, p_sha256 => repeat('c',64),
  p_validation_details => '{"byte_size_verified":true,"ciphertext_verified":true}'::jsonb,
  p_is_view_once => true, p_encrypted_key_sender => 'sender-key', p_encrypted_key_receiver => 'receiver-key',
  p_encrypted_key_nonce => 'key-nonce', p_encrypted_media_nonce => 'media-nonce',
  p_encrypted_media_alg => 'nacl-secretbox', p_audio_waveform => null, p_sender_public_key => 'sender-public-key',
  p_request_payload => '{"protocol":"attachment-finalization-v2","mode":"single","fixture":"cleanup-fence-test"}'::jsonb
) \gset
reset role;
insert into public.chat_attachment_cleanup_queue(attachment_id,bucket_id,storage_path,reason,delete_after)
values ('e4530000-0000-4000-8000-000000000001','chat-media',:'attachment_path','view_once_consumed',clock_timestamp()) returning id as attached_queue \gset
select claim_token as attached_token from public.rpc_claim_chat_attachment_cleanup_fenced(1) \gset
select ok(not public.rpc_complete_chat_attachment_cleanup_fenced(:'attached_queue',gen_random_uuid()), 'bad claim cannot complete an attachment');
select is((select lifecycle_status from public.message_attachments where id='e4530000-0000-4000-8000-000000000001'),'ready','bad claim cannot alter attachment');
select ok(public.rpc_complete_chat_attachment_cleanup_fenced(:'attached_queue',:'attached_token'), 'valid claim completes');
select is((select status from public.chat_attachment_cleanup_queue where id=:'attached_queue'),'deleted','completion marks queue deleted');
select is((select lifecycle_status from public.message_attachments where id='e4530000-0000-4000-8000-000000000001'),'expired','completion atomically expires consumed attachment');
select ok(not public.rpc_complete_chat_attachment_cleanup_fenced(:'attached_queue',:'attached_token'), 'completion is not replayed as a new success');

-- If updating the attachment fails, the earlier queue update must roll back too.
create function pg_temp.fail_attachment_update() returns trigger language plpgsql as $$
begin
  if current_setting('test.cleanup_fail',true) = 'on' then raise exception 'fixture_attachment_failure'; end if;
  return new;
end;
$$;
create trigger fixture_fail_attachment before update on public.message_attachments
for each row execute function pg_temp.fail_attachment_update();
update public.chat_attachment_cleanup_queue set status='scheduled',reason='message_deleted',processing_started_at=null where id=:'attached_queue';
select claim_token as retry_token from public.rpc_claim_chat_attachment_cleanup_fenced(1) \gset
select set_config('test.cleanup_fail','on',true);
select throws_ok(format('select public.rpc_complete_chat_attachment_cleanup_fenced(%L,%L)', :'attached_queue', :'retry_token'), 'P0001', 'fixture_attachment_failure', 'attachment failure aborts completion');
select is((select status from public.chat_attachment_cleanup_queue where id=:'attached_queue'),'processing','attachment failure rolls queue update back');
select is((select lifecycle_status from public.message_attachments where id='e4530000-0000-4000-8000-000000000001'),'expired','attachment failure rolls attachment update back');
select set_config('test.cleanup_fail','off',true);
set local role service_role;
select public.rpc_complete_chat_attachment_cleanup_fenced(:'attached_queue',:'retry_token') as service_completed \gset
reset role;
select ok(:'service_completed'::boolean, 'service role completes claim at runtime');
select is((select lifecycle_status from public.message_attachments where id='e4530000-0000-4000-8000-000000000001'),'deleted','message deletion marks attachment deleted');
drop trigger fixture_fail_attachment on public.message_attachments;
delete from public.message_attachments where id='e4530000-0000-4000-8000-000000000001';
select is((select count(*) from public.chat_attachment_cleanup_queue where id=:'attached_queue'),0::bigint,'attachment cascade removes its queue row');

select ok(not has_function_privilege('authenticated','public.rpc_claim_chat_attachment_cleanup_fenced(integer)','execute'), 'authenticated cannot claim');
select ok(not has_function_privilege('anon','public.rpc_complete_chat_attachment_cleanup_fenced(bigint,uuid)','execute'), 'anonymous cannot complete');
select ok(has_function_privilege('service_role','public.rpc_fail_chat_attachment_cleanup_fenced(bigint,uuid,text)','execute'), 'service role may fail a claim');

-- A generation mismatch models a held recovery target in this disposable DB.
select system_identifier as original_system_id from private.chat_feed_generations where segment=1 \gset
update private.chat_feed_generations set system_identifier='cleanup-fence-test-held' where segment=1;
select throws_ok('select public.rpc_claim_chat_attachment_cleanup_fenced(1)', 'PT426', 'CHAT_CLIENT_UPGRADE_REQUIRED', 'recovery hold prevents claim');
select throws_ok(format('select public.rpc_chat_attachment_cleanup_claim_is_current_fenced(%L,%L)', :'queue_id', :'token1'), 'PT426', 'CHAT_CLIENT_UPGRADE_REQUIRED', 'recovery hold prevents validity check');
select throws_ok(format('select public.rpc_complete_chat_attachment_cleanup_fenced(%L,%L)', :'queue_id', :'token1'), 'PT426', 'CHAT_CLIENT_UPGRADE_REQUIRED', 'recovery hold prevents completion');
select throws_ok(format('select public.rpc_fail_chat_attachment_cleanup_fenced(%L,%L,%L)', :'queue_id', :'token1', 'fixture'), 'PT426', 'CHAT_CLIENT_UPGRADE_REQUIRED', 'recovery hold prevents failure update');
update private.chat_feed_generations set system_identifier=:'original_system_id' where segment=1;
select * from finish();
rollback;
