-- Run after the M1.2 migrations in the disposable schema-only database.
\set ON_ERROR_STOP on
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select no_plan();

insert into storage.buckets(id, name, public)
select bucket_id, bucket_id, false
from (values ('chat-media'), ('voice-messages'), ('chat-attachment-staging-v1-2')) as bucket(bucket_id)
where bucket_id <> 'chat-attachment-staging-v1-2' or exists (
  select 1 from pg_catalog.pg_policy
  where polrelid = 'storage.objects'::regclass and polname = 'v1.2 members stage own chat attachments'
)
on conflict (id) do nothing;

\set sender 'b0210000-0000-4000-8000-000000000001'
\set recipient 'b0210000-0000-4000-8000-000000000002'
\set unrelated 'b0210000-0000-4000-8000-000000000003'
\set recipient_profile 'b0220000-0000-4000-8000-000000000002'
\set photo_attachment 'b0230000-0000-4000-8000-000000000001'
\set voice_attachment 'b0230000-0000-4000-8000-000000000002'
\set once_attachment 'b0230000-0000-4000-8000-000000000003'

select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('app.profile_guard_write', 'on', true);
insert into auth.users(id) values (:'sender'), (:'recipient'), (:'unrelated');
insert into public.notification_prefs(user_id, push_enabled, matches)
values (:'sender', false, false), (:'recipient', false, false), (:'unrelated', false, false)
on conflict (user_id) do update set push_enabled = false, matches = false;
insert into public.profiles(id, user_id, full_name, age, gender, profile_completed,
  verification_level, min_age_interest, max_age_interest, age_preference_confirmed_at,
  phone_verified, phone_number, identity_status, region)
values
  ('b0220000-0000-4000-8000-000000000001', :'sender', 'Sender Fixture', 30, 'MALE', true,
    1, 18, 99, now(), true, '+447500207001', 'active', 'London'),
  (:'recipient_profile', :'recipient', 'Recipient Fixture', 30, 'FEMALE', true,
    1, 18, 99, now(), true, '+447500207002', 'active', 'London'),
  ('b0220000-0000-4000-8000-000000000003', :'unrelated', 'Separate Fixture', 30, 'FEMALE', true,
    1, 18, 99, now(), true, '+447500207003', 'active', 'London');
select set_config('app.profile_guard_write', 'off', true);

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'sender', true);
select public.rpc_create_intent_request(:'recipient_profile', 'connect', null, null, null, '{}'::jsonb) as invite \gset
select set_config('request.jwt.claim.sub', :'recipient', true);
select public.rpc_decide_intent_request(:'invite', 'accept');
select ok(public.can_users_chat(:'sender', :'recipient'), 'fixture pair has genuine mutual consent');

select
  :'sender' || '/' || :'recipient' || '/staged/file.jpg' as staged_path,
  :'sender' || '/' || :'recipient' || '/m12-photo/' || :'photo_attachment' || '-' || repeat('a', 64) || '.jpg' as photo_path,
  :'sender' || '/' || :'recipient' || '/m12-photo/' || :'photo_attachment' || '-preview-' || repeat('b', 64) || '.jpg' as preview_path,
  :'sender' || '/' || :'recipient' || '/m12-voice/' || :'voice_attachment' || '-audio.m4a' as voice_path,
  :'sender' || '/' || :'recipient' || '/m12-once/' || :'once_attachment' || '-once.enc' as once_path,
  :'sender' || '/' || :'recipient' || '/legacy-typed.jpg' as legacy_path,
  :'sender' || '/legacy-sender.jpg' as sender_only_path,
  :'sender' || '/' || :'recipient' || '/other-owned.jpg' as unowned_path
\gset

select set_config('request.jwt.claim.sub', :'sender', true);
select lives_ok(format('insert into storage.objects(bucket_id, name, owner_id, metadata) values (%L,%L,%L,%L)',
  'chat-media', :'staged_path', :'sender', '{"size":128,"mimetype":"image/jpeg"}'),
  'eligible sender can stage through the legacy bucket contract');
select exists (
  select 1 from pg_catalog.pg_policy
  where polrelid = 'storage.objects'::regclass and polname = 'v1.2 members stage own chat attachments'
) as has_v12_staging \gset
\if :has_v12_staging
select lives_ok(format('insert into storage.objects(bucket_id, name, owner_id, metadata) values (%L,%L,%L,%L)',
  'chat-attachment-staging-v1-2', :'staged_path', :'sender', '{"size":128,"mimetype":"image/jpeg"}'),
  'eligible sender can stage through the current owner-only bucket');
\else
select skip('the fixture uses the legacy bucket layout', 1);
\endif
select is((select count(*) from storage.objects where bucket_id = 'chat-media' and name = :'staged_path'),
  1::bigint, 'sender can read its unfinalized legacy upload');
select set_config('request.jwt.claim.sub', :'recipient', true);
select is((select count(*) from storage.objects where name = :'staged_path'),
  0::bigint, 'recipient cannot read a sender upload before publication');

reset role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);
insert into storage.objects(bucket_id, name, owner_id, metadata) values
  ('chat-media', :'photo_path', null, '{"size":128,"mimetype":"image/jpeg"}'),
  ('chat-media', :'preview_path', null, '{"size":64,"mimetype":"image/jpeg"}'),
  ('voice-messages', :'voice_path', :'sender', '{"size":256,"mimetype":"audio/mp4"}'),
  ('chat-media', :'once_path', :'sender', '{"size":96,"mimetype":"application/octet-stream"}'),
  ('chat-media', :'legacy_path', :'sender', '{"size":128,"mimetype":"image/jpeg"}'),
  ('chat-media', :'sender_only_path', :'sender', '{"size":128,"mimetype":"image/jpeg"}'),
  ('chat-media', :'unowned_path', :'unrelated', '{"size":128,"mimetype":"image/jpeg"}');

select ok(public.rpc_service_register_approved_chat_media(:'sender', :'recipient', 'm12-photo',
  :'photo_attachment', 'original', :'photo_path', repeat('a', 64), 128, 'image/jpeg'),
  'official publication registration establishes private photo provenance');
select ok(public.rpc_service_register_approved_chat_media(:'sender', :'recipient', 'm12-photo',
  :'photo_attachment', 'preview', :'preview_path', repeat('b', 64), 64, 'image/jpeg'),
  'official publication registration establishes private preview provenance');

select is((select count(*) from public.rpc_finalize_chat_attachment_batch(:'sender', :'recipient',
  'm12-photo', 'image', 1::smallint, jsonb_build_array(jsonb_build_object(
    'attachmentId', :'photo_attachment', 'attachmentIndex', 0, 'attachmentType', 'image',
    'bucketId', 'chat-media', 'storagePath', :'photo_path', 'mimeType', 'image/jpeg', 'byteSize', 128,
    'validationDetails', jsonb_build_object('byte_size_verified', true, 'signature_verified', true),
    'previewStoragePath', :'preview_path', 'previewMimeType', 'image/jpeg', 'previewByteSize', 64)))),
  1::bigint, 'supported legacy batch finalization still returns the canonical photo');
select is((select count(*) from public.rpc_finalize_chat_attachment_batch(:'sender', :'recipient',
  'm12-voice', 'audio', 1::smallint, jsonb_build_array(jsonb_build_object(
    'attachmentId', :'voice_attachment', 'attachmentIndex', 0, 'attachmentType', 'audio',
    'bucketId', 'voice-messages', 'storagePath', :'voice_path', 'mimeType', 'audio/mp4', 'byteSize', 256,
    'validationDetails', jsonb_build_object('byte_size_verified', true, 'signature_verified', true))))),
  1::bigint, 'supported legacy voice finalization returns the canonical voice message');

select id as once_message from public.rpc_finalize_chat_attachment(
  p_sender_id => :'sender', p_receiver_id => :'recipient', p_client_message_id => 'm12-once',
  p_attachment_id => :'once_attachment', p_attachment_type => 'image', p_bucket_id => 'chat-media',
  p_storage_path => :'once_path', p_original_name => 'fixture.enc', p_mime_type => 'image/jpeg',
  p_validation_details => jsonb_build_object('byte_size_verified', true, 'ciphertext_verified', true),
  p_byte_size => 96, p_is_view_once => true, p_encrypted_key_sender => 'sender-fixture-key',
  p_encrypted_key_receiver => 'recipient-fixture-key', p_encrypted_key_nonce => 'fixture-key-nonce',
  p_encrypted_media_nonce => 'fixture-media-nonce', p_encrypted_media_alg => 'nacl-secretbox',
  p_sender_public_key => 'fixture-public-key') \gset

-- Historical metadata comes from fixtures, never from existing user history.
insert into public.messages(sender_id, receiver_id, text, message_type, storage_path, client_message_id)
values
  (:'sender', :'recipient', '', 'image', :'legacy_path', 'm12-typed'),
  (:'sender', :'recipient', '', 'image', :'sender_only_path', 'm12-sender-only'),
  (:'sender', :'recipient', '', 'image', :'unowned_path', 'm12-unbound');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'recipient', true);
select is((select count(*) from storage.objects where name in (:'photo_path', :'preview_path', :'voice_path', :'legacy_path')),
  4::bigint, 'recipient can read exact published and independently owned typed objects');
select is((select count(*) from storage.objects where name in (:'once_path', :'unowned_path', :'sender_only_path')),
  0::bigint, 'direct reads exclude view-once and historical objects with insufficient recipient provenance');
select ok(not public.can_access_chat_storage_object('chat-media', :'photo_path', :'sender'),
  'helper cannot evaluate another principal');
select set_config('request.jwt.claim.sub', :'unrelated', true);
select is((select count(*) from storage.objects where name in (:'photo_path', :'preview_path', :'voice_path', :'once_path', :'legacy_path')),
  0::bigint, 'an unrelated user cannot read participant attachments or previews');
select throws_ok(format('select public.rpc_claim_view_once_attachment(%L)', :'once_message'), '42501',
  'view_once_access_denied', 'an unrelated user cannot claim view-once');
select set_config('request.jwt.claim.sub', :'sender', true);
select is((select count(*) from storage.objects where name = :'sender_only_path'),
  1::bigint, 'historical sender-only object remains visible to its independently verified owner');
select ok(not public.is_chat_attachment_object_mutable('chat-media', :'preview_path', :'sender'),
  'a canonical preview is immutable after publication');
select ok(not public.is_chat_attachment_object_mutable('chat-media', :'legacy_path', :'sender'),
  'a published typed legacy object is immutable');
select ok(not has_function_privilege('authenticated', (
  select p.oid from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'private' and p.proname = 'rpc_claim_view_once_attachment'
), 'EXECUTE'),
  'the internal atomic claim is never callable directly by the client');

select set_config('request.jwt.claim.sub', :'recipient', true);
select is((select attachment_id from public.rpc_claim_view_once_attachment(:'once_message')), :'once_attachment'::uuid,
  'the existing view-once RPC returns the exact recipient-bound claim');
select throws_ok(format('select public.rpc_claim_view_once_attachment(%L)', :'once_message'), '22023',
  'view_once_already_consumed', 'the existing transactional receipt still prevents a second claim');
select lives_ok(format('insert into public.blocks(blocker_id, blocked_id) values (%L,%L)', :'recipient', :'sender'),
  'recipient applies a bilateral block');
select is((select count(*) from storage.objects where name in (:'photo_path', :'preview_path', :'voice_path', :'legacy_path')),
  4::bigint, 'blocking preserves legitimate ordinary attachment history');
select throws_ok(format('select public.rpc_claim_view_once_attachment(%L)', :'once_message'), '42501',
  'view_once_access_denied', 'block makes the dedicated disclosure endpoint unavailable');
select lives_ok(format(
  'insert into public.message_hides(user_id, peer_id, message_id)
   select %L, %L, id from public.messages where client_message_id = %L',
  :'recipient', :'sender', 'm12-photo'), 'recipient can hide a retained message');
select is((select count(*) from storage.objects where name in (:'photo_path', :'preview_path')),
  0::bigint, 'a local history hide stops new signed access for that participant');
select set_config('request.jwt.claim.sub', :'sender', true);
select is((select count(*) from storage.objects where name in (:'photo_path', :'preview_path')),
  2::bigint, 'the other participant still sees the independently retained photo');
select ok(not public.can_stage_chat_storage_object('chat-media', :'staged_path', :'sender'),
  'block prevents new sender staging');

select * from finish();
rollback;
