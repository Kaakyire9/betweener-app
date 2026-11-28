-- Synthetic Storage catalog rows only. Edge fixtures separately cover bytes and HTTP.
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions, pg_catalog;
select no_plan();

\set sender 'b0410000-0000-4000-8000-000000000001'
\set receiver 'b0410000-0000-4000-8000-000000000002'
\set unrelated 'b0410000-0000-4000-8000-000000000003'
\set receiver_profile 'b0420000-0000-4000-8000-000000000002'
\set album_group 'b0430000-0000-4000-8000-000000000101'
\set cancelled_group 'b0430000-0000-4000-8000-000000000102'
\set once_attachment 'b0430000-0000-4000-8000-000000000011'

insert into storage.buckets(id, name, public)
select bucket, bucket, false
from unnest(array['chat-media', 'voice-messages', 'chat-attachment-staging-v1-2']) as ids(bucket)
on conflict (id) do nothing;

select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('app.profile_guard_write', 'on', true);
insert into auth.users(id) values (:'sender'), (:'receiver'), (:'unrelated');
insert into public.notification_prefs(user_id, push_enabled, matches)
values (:'sender', false, false), (:'receiver', false, false), (:'unrelated', false, false)
on conflict (user_id) do update set push_enabled = false, matches = false;
insert into public.profiles(id, user_id, full_name, age, gender, profile_completed,
  verification_level, min_age_interest, max_age_interest, age_preference_confirmed_at,
  phone_verified, phone_number, identity_status, region)
values
  ('b0420000-0000-4000-8000-000000000001', :'sender', 'Sender Fixture', 30, 'MALE', true,
    1, 18, 99, now(), true, '+447500207041', 'active', 'London'),
  (:'receiver_profile', :'receiver', 'Recipient Fixture', 30, 'FEMALE', true,
    1, 18, 99, now(), true, '+447500207042', 'active', 'London'),
  ('b0420000-0000-4000-8000-000000000003', :'unrelated', 'Separate Fixture', 30, 'FEMALE', true,
    1, 18, 99, now(), true, '+447500207043', 'active', 'London');
select set_config('app.profile_guard_write', 'off', true);

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'sender', true);
select public.rpc_create_intent_request(:'receiver_profile', 'connect', null, null, null, '{}'::jsonb) as invite \gset
select set_config('request.jwt.claim.sub', :'receiver', true);
select public.rpc_decide_intent_request(:'invite', 'accept');
select ok(public.can_users_chat(:'sender', :'receiver'), 'the fixture uses mutual consent');

reset role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);

create temp table m14_assets as
with source(client_id, attachment_index, attachment_id, kind, managed, other_owner, wants_preview) as (
  values
    ('m14-legacy', 0, 'b0430000-0000-4000-8000-000000000001'::uuid, 'image', false, false, false),
    ('m14-candidate', 0, 'b0430000-0000-4000-8000-000000000002', 'image', true, false, true),
    ('m14-voice', 0, 'b0430000-0000-4000-8000-000000000003', 'audio', false, false, false),
    ('m14-album', 0, 'b0430000-0000-4000-8000-000000000004', 'image', true, false, true),
    ('m14-album', 1, 'b0430000-0000-4000-8000-000000000005', 'image', true, false, true),
    ('m14-cancelled', 0, 'b0430000-0000-4000-8000-000000000006', 'image', true, false, true),
    ('m14-cancelled', 1, 'b0430000-0000-4000-8000-000000000007', 'image', true, false, true),
    ('m14-expired', 0, 'b0430000-0000-4000-8000-000000000008', 'image', true, false, true),
    ('m14-unbound', 0, 'b0430000-0000-4000-8000-000000000009', 'image', false, true, true),
    ('m14-no-consent', 0, 'b0430000-0000-4000-8000-000000000010', 'image', true, false, false),
    ('m14-legacy-cancel', 0, 'b0430000-0000-4000-8000-000000000012', 'image', false, false, false)
), fingerprints as (
  select source.*, repeat(md5(attachment_id::text || 'original'), 2) as sha,
    repeat(md5(attachment_id::text || 'preview'), 2) as preview_sha,
    :'sender' || '/' || :'receiver' || '/' || client_id || '/' || attachment_id::text as prefix
  from source
)
select fingerprints.*,
  case when kind = 'audio' then 'voice-messages' else 'chat-media' end as bucket,
  case when kind = 'audio' then 'audio/mp4' else 'image/jpeg' end as mime,
  case when kind = 'audio' then 256 else 128 end as byte_size,
  prefix || case when managed then '-' || sha || '.jpg'
    when kind = 'audio' then '-attachment.m4a' else '-attachment.jpg' end as storage_path,
  case when wants_preview then prefix || '-preview-' || preview_sha || '.jpg' end as preview_path,
  prefix || '-attachment.jpg' as staging_path
from fingerprints;

insert into storage.objects(bucket_id, name, owner_id, metadata, created_at)
select bucket, storage_path, case when other_owner then :'unrelated'::uuid
  when not managed then :'sender'::uuid end,
  jsonb_build_object('size', byte_size, 'mimetype', mime),
  case when client_id = 'm14-no-consent' then now() else now() - interval '2 days' end
from m14_assets
union all
select 'chat-media', preview_path, case when other_owner then :'sender'::uuid end,
  '{"size":64,"mimetype":"image/jpeg"}', now() - interval '2 days'
from m14_assets where wants_preview
union all
select 'chat-attachment-staging-v1-2', staging_path, :'sender'::uuid,
  '{"size":128,"mimetype":"image/jpeg"}', now() - interval '2 days'
from m14_assets where managed;

select storage_path as candidate_path, staging_path as candidate_stage,
  preview_path as candidate_preview, attachment_id as candidate_attachment
from m14_assets where client_id = 'm14-candidate' \gset
select storage_path as legacy_path from m14_assets where client_id = 'm14-legacy' \gset
select storage_path as voice_path from m14_assets where client_id = 'm14-voice' \gset
select storage_path as expired_path, preview_path as expired_preview, staging_path as expired_stage
from m14_assets where client_id = 'm14-expired' \gset
select staging_path as cancel_stage, attachment_id as cancel_attachment
from m14_assets where client_id = 'm14-cancelled' and attachment_index = 0 \gset
select staging_path as cancelled_single_stage, attachment_id as cancelled_single_attachment
from m14_assets where client_id = 'm14-legacy-cancel' \gset
select :'sender' || '/' || :'receiver' || '/m14-typed/history.jpg' as typed_path \gset
select :'sender' || '/' || :'receiver' || '/m14-once/' || :'once_attachment' || '-' || repeat('c', 64) || '.jpg' as once_path,
  :'sender' || '/' || :'receiver' || '/m14-legacy-nested/originals/nested.jpg' as nested_path,
  :'sender' || '/' || :'receiver' || '/m14-legacy-untyped/originals/history.jpg' as untyped_path,
  :'sender' || '/' || :'receiver' || '/m14-expired/terminal.jpg' as terminal_path \gset

insert into storage.objects(bucket_id, name, owner_id, metadata, created_at)
values
  ('chat-media', :'typed_path', :'sender', '{"size":128,"mimetype":"image/jpeg"}', now() - interval '2 days'),
  ('chat-media', :'once_path', null, '{"size":128,"mimetype":"image/jpeg"}', now() - interval '2 days'),
  ('chat-media', :'untyped_path', :'sender', '{"size":128,"mimetype":"image/jpeg"}', now() - interval '2 days'),
  ('chat-media', :'nested_path', :'sender', '{"size":128,"mimetype":"image/jpeg"}', now() - interval '2 days');
insert into public.messages(sender_id, receiver_id, text, message_type, storage_path, client_message_id)
values
  (:'sender', :'receiver', '', 'image', :'typed_path', 'm14-typed'),
  (:'sender', :'receiver', :'untyped_path', 'text', null, 'm14-untyped');
insert into public.chat_attachment_finalization_keys(sender_id, client_message_id, request_payload, request_hash, status)
select :'sender', 'm14-legacy-nested', request, md5(request::text), 'abandoned'
from (select jsonb_build_object('receiverId', :'receiver') as request) payload;
insert into public.view_once_moderation_receipts(
  sender_user_id, receiver_user_id, client_message_id, attachment_id, mime_type, plaintext_sha256,
  encrypted_storage_path, encrypted_byte_size, encrypted_key_sender, encrypted_key_receiver,
  encrypted_key_nonce, encrypted_media_nonce, encryption_public_key, moderation_provider, moderation_model
) values (:'sender', :'receiver', 'm14-once', :'once_attachment',
  'image/jpeg', repeat('a', 64), :'once_path', 128, 'sender-fixture-key', 'recipient-fixture-key',
  'fixture-key-nonce', 'fixture-media-nonce', 'fixture-public-key', 'fixture', 'fixture');

create function pg_temp.m14_approve(p_sender uuid, p_receiver uuid, p_client_id text, p_variant text)
returns boolean language sql set search_path = pg_catalog
as $$
  select bool_and(public.rpc_service_register_approved_chat_media(
    p_sender, p_receiver, asset.client_id, asset.attachment_id, p_variant,
    case when p_variant = 'preview' then asset.preview_path else asset.storage_path end,
    case when p_variant = 'preview' then asset.preview_sha else asset.sha end,
    case when p_variant = 'preview' then 64 else asset.byte_size end, asset.mime))
  from pg_temp.m14_assets asset where asset.client_id = p_client_id
$$;

create function pg_temp.m14_items(p_client_id text)
returns jsonb language sql set search_path = pg_catalog
as $$
  select jsonb_agg(jsonb_build_object(
    'attachmentId', asset.attachment_id, 'attachmentIndex', asset.attachment_index,
    'attachmentType', asset.kind, 'bucketId', asset.bucket,
    'storagePath', asset.storage_path, 'mimeType', asset.mime, 'byteSize', asset.byte_size,
    'sha256', case when asset.managed then asset.sha end,
    'validationDetails', jsonb_build_object('byte_size_verified', true, 'signature_verified', true),
    'previewStoragePath', asset.preview_path,
    'previewMimeType', case when asset.wants_preview then 'image/jpeg' end,
    'previewByteSize', case when asset.wants_preview then 64 end,
    'previewWidth', case when asset.wants_preview then 24 end,
    'previewHeight', case when asset.wants_preview then 24 end
  ) order by asset.attachment_index)
  from pg_temp.m14_assets asset where asset.client_id = p_client_id
$$;

create function pg_temp.m14_batch(p_sender uuid, p_receiver uuid, p_client_id text, p_kind text)
returns uuid language sql set search_path = pg_catalog
as $$
  select message.id
  from public.rpc_finalize_chat_attachment_batch_v3(
    p_sender, p_receiver, p_client_id, p_kind, 1::smallint, pg_temp.m14_items(p_client_id), '', null,
    jsonb_build_object('protocol', 'attachment-finalization-v2', 'mode', 'batch', 'attachments', pg_temp.m14_items(p_client_id))
  ) message
$$;

create function pg_temp.m14_legacy(p_sender uuid, p_receiver uuid, p_client_id text)
returns uuid language sql set search_path = pg_catalog
as $$
  select message.id
  from pg_temp.m14_assets asset
  cross join lateral public.rpc_finalize_chat_attachment_v3(
    p_sender_id => p_sender, p_receiver_id => p_receiver, p_client_message_id => p_client_id,
    p_attachment_id => asset.attachment_id, p_attachment_type => 'image',
    p_bucket_id => 'chat-media', p_storage_path => asset.storage_path, p_original_name => 'fixture.jpg',
    p_mime_type => 'image/jpeg', p_byte_size => 128, p_width => 24, p_height => 24, p_duration_ms => null,
    p_caption => '', p_reply_to_message_id => null, p_sha256 => null,
    p_validation_details => '{"byte_size_verified":true,"signature_verified":true}'::jsonb,
    p_is_view_once => false, p_encrypted_key_sender => null, p_encrypted_key_receiver => null,
    p_encrypted_key_nonce => null, p_encrypted_media_nonce => null, p_encrypted_media_alg => null,
    p_audio_waveform => null, p_sender_public_key => null,
    p_request_payload => '{"protocol":"attachment-finalization-v2","mode":"single"}'
  ) message
  where asset.client_id = p_client_id
$$;

create function pg_temp.m14_album(p_sender uuid, p_receiver uuid, p_client_id text, p_group_id uuid)
returns uuid language sql set search_path = pg_catalog
as $$
  select message.id
  from public.rpc_finalize_chat_media_album_v4(
    p_sender, p_receiver, p_client_id, p_group_id, 2::smallint, pg_temp.m14_items(p_client_id), '', null,
    jsonb_build_object('protocol', 'attachment-finalization-v2', 'mode', 'batch', 'attachments', pg_temp.m14_items(p_client_id))
  ) message
$$;

insert into public.chat_image_moderation_receipts(sender_user_id, client_message_id, attachment_id,
  sha256, mime_type, policy_version, decision, provider, provider_model)
select :'sender', client_id, attachment_id::text, sha, mime, 'fixture', 'ALLOW', 'fixture', 'fixture'
from m14_assets where client_id = 'm14-candidate';
select ok(pg_temp.m14_approve(:'sender', :'receiver', 'm14-candidate', 'original'),
  'the service binds exactly one captured original to the candidate message');
select ok(pg_temp.m14_approve(:'sender', :'receiver', 'm14-candidate', 'preview'),
  'the service binds the candidate preview separately');
select ok(pg_temp.m14_approve(:'sender', :'receiver', 'm14-candidate', 'original'),
  'same-byte approval is safely replayable');
select is((select count(*) from public.approved_chat_media_objects where client_message_id = 'm14-candidate'),
  2::bigint, 'replayed approval creates no duplicate provenance');
select ok((select last_revalidated_at >= approved_at from public.approved_chat_media_objects
  where client_message_id = 'm14-candidate' and variant = 'original'),
  'same-byte retry refreshes the retention lease while retaining first approval');
select throws_ok(format('select pg_temp.m14_approve(%L,%L,%L,%L)',
  :'sender', :'unrelated', 'm14-candidate', 'original'), '22023', 'INVALID_APPROVED_CHAT_MEDIA_PATH',
  'approved provenance cannot bind the exact object to a different recipient');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'receiver', true);
select is((select count(*) from storage.objects where name in (:'candidate_stage', :'candidate_path', :'candidate_preview')),
  0::bigint, 'an approved but unpublished candidate object and its source remain private');
select ok(not has_table_privilege(current_user, 'public.chat_image_moderation_receipts', 'SELECT'),
  'recipient has no direct moderation evidence access');

reset role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);
select pg_temp.m14_batch(:'sender', :'receiver', 'm14-candidate', 'image') as candidate_message \gset
select is((select canonical_message_id from public.chat_attachment_finalization_keys
  where sender_id = :'sender' and client_message_id = 'm14-candidate' and status = 'completed'),
  :'candidate_message'::uuid, 'candidate photo and finalization identity commit together');
select is(pg_temp.m14_batch(:'sender', :'receiver', 'm14-candidate', 'image'), :'candidate_message'::uuid,
  'retry after lost response returns the same persisted candidate photo');
select is((select count(*) from public.message_attachments where message_id = :'candidate_message'),
  1::bigint, 'candidate replay leaves one attachment');

select pg_temp.m14_legacy(:'sender', :'receiver', 'm14-legacy') as legacy_message \gset
select is((select message_type from public.messages where id = :'legacy_message'), 'image',
  'legacy single-photo shape retains the established canonical result');
select pg_temp.m14_batch(:'sender', :'receiver', 'm14-voice', 'audio') as voice_message \gset
select is((select audio_path from public.messages where id = :'voice_message'), :'voice_path',
  'ordinary voice publication preserves authoritative playable storage');

select ok(pg_temp.m14_approve(:'sender', :'receiver', 'm14-album', 'original'),
  'all album originals carry provenance');
select ok(pg_temp.m14_approve(:'sender', :'receiver', 'm14-album', 'preview'),
  'all album previews carry provenance');
select pg_temp.m14_album(:'sender', :'receiver', 'm14-album', :'album_group') as album_message \gset
select is(pg_temp.m14_album(:'sender', :'receiver', 'm14-album', :'album_group'), :'album_message'::uuid,
  'atomic album replay returns only its original message');
select is((select array_agg(attachment_index order by attachment_index) from public.message_attachments
  where message_id = :'album_message'), array[0,1]::smallint[], 'album binds each attachment once in composition order');

select ok(pg_temp.m14_approve(:'sender', :'receiver', 'm14-cancelled', 'original'),
  'an in-progress album may have already published immutable bytes');
select ok(pg_temp.m14_approve(:'sender', :'receiver', 'm14-cancelled', 'preview'),
  'in-progress previews remain separate from canonical publication');
select is(public.rpc_cancel_chat_media_album_item(:'sender', :'receiver', 'm14-cancelled', :'cancel_attachment'),
  jsonb_build_object('cancelled', true, 'attachmentId', :'cancel_attachment'::uuid),
  'the service tombstones the exact cancelled album item');
select throws_ok(format('select pg_temp.m14_album(%L,%L,%L,%L)',
  :'sender', :'receiver', 'm14-cancelled', :'cancelled_group'), '22023', 'attachment_album_item_cancelled',
  'a late finalization cannot republish the cancelled album item');
select is((select count(*) from public.messages where client_message_id = 'm14-cancelled'), 0::bigint,
  'cancellation does not leave a partially published album');
select ok(public.rpc_cancel_chat_attachment_batch(:'sender', :'receiver', 'm14-cancelled',
  jsonb_build_array(jsonb_build_object('attachmentId', :'cancel_attachment',
    'bucketId', 'chat-attachment-staging-v1-2', 'storagePath', :'cancel_stage'))),
  'whole-draft cancellation schedules source cleanup in the candidate staging bucket');
select ok(public.rpc_cancel_chat_attachment_batch(:'sender', :'receiver', 'm14-legacy-cancel',
  jsonb_build_array(jsonb_build_object('attachmentId', :'cancelled_single_attachment',
    'bucketId', 'chat-attachment-staging-v1-2', 'storagePath', :'cancelled_single_stage'))),
  'single-draft cancellation leaves an authoritative tombstone for its identity');
select throws_ok(format('select pg_temp.m14_legacy(%L,%L,%L)',
  :'sender', :'receiver', 'm14-legacy-cancel'), '22023', 'attachment_batch_cancelled',
  'a late legacy single-photo request also respects the tombstone');

select throws_ok(format('select pg_temp.m14_batch(%L,%L,%L,%L)',
  :'sender', :'receiver', 'm14-unbound', 'image'), '23514', 'attachment_storage_owner_invalid',
  'finalization rejects an object lacking independently verified sender binding');
select is((select count(*) from public.messages where client_message_id = 'm14-unbound'), 0::bigint,
  'failed binding rolls back the whole canonical message');

select ok(pg_temp.m14_approve(:'sender', :'receiver', 'm14-expired', 'original'),
  'a fresh approval grants the current attempt time to complete');
select ok(pg_temp.m14_approve(:'sender', :'receiver', 'm14-expired', 'preview'),
  'the same attempt protects its freshly approved preview');
select public.rpc_schedule_orphaned_chat_attachments(100);
select is((select count(*) from public.chat_attachment_cleanup_queue where storage_path in (:'expired_path', :'expired_preview')),
  0::bigint, 'a current revalidation protects old immutable bytes during retry');
update public.approved_chat_media_objects set approved_at = now() - interval '2 days'
where client_message_id = 'm14-expired';
select public.rpc_schedule_orphaned_chat_attachments(100);
select is((select count(*) from public.chat_attachment_cleanup_queue where storage_path in
  (:'expired_path', :'expired_preview', :'expired_stage') and reason = 'orphaned'),
  3::bigint, 'retention finds failed three-folder originals, previews and staged source');
select throws_ok(format('select pg_temp.m14_approve(%L,%L,%L,%L)',
  :'sender', :'receiver', 'm14-expired', 'original'), '22023', 'attachment_upload_expired',
  'an old attempt cannot renew a path already reserved for cleanup');
select throws_ok(format('select pg_temp.m14_batch(%L,%L,%L,%L)',
  :'sender', :'receiver', 'm14-expired', 'image'), '22023', 'attachment_upload_expired',
  'finalization cannot race already-reserved asynchronous deletion');
select is((select count(*) from public.messages where client_message_id = 'm14-expired'), 0::bigint,
  'expired finalization leaves no visible message');
select is((select count(*) from public.chat_attachment_cleanup_queue where storage_path in
  (:'candidate_path', :'candidate_preview', :'legacy_path', :'voice_path', :'typed_path')),
  0::bigint, 'retention scheduling protects canonical previews and typed historical media');
select is((select count(*) from public.chat_attachment_cleanup_queue where storage_path = :'once_path'),
  0::bigint, 'an unexpired view-once receipt protects exact ciphertext awaiting finalization');
select is((select count(*) from public.chat_attachment_cleanup_queue where storage_path = :'nested_path'),
  1::bigint, 'an abandoned nested path with canonical lifecycle evidence is still scheduled');
select is((select count(*) from public.chat_attachment_cleanup_queue where storage_path = :'untyped_path'),
  0::bigint, 'legacy text-only history without disposition authority remains outside automatic cleanup');

insert into public.chat_attachment_cleanup_queue(bucket_id, storage_path, reason, delete_after)
values
  ('chat-media', :'candidate_preview', 'orphaned', now() - interval '1 minute'),
  ('chat-media', :'untyped_path', 'orphaned', now() - interval '1 minute');
update public.chat_attachment_cleanup_queue
set status = 'processing', attempts = 1, processing_started_at = now() - interval '30 minutes'
where storage_path = :'nested_path';
insert into public.chat_attachment_cleanup_queue(
  bucket_id, storage_path, reason, status, attempts, processing_started_at
) values ('chat-media', :'terminal_path', 'orphaned', 'processing', 12, now() - interval '30 minutes');
create temp table m14_cleanup_claim as select * from public.rpc_claim_chat_attachment_cleanup(100);
select is((select count(*) from m14_cleanup_claim where storage_path in (:'expired_path', :'expired_preview', :'expired_stage')),
  3::bigint, 'the worker can claim expired orphan bytes for deletion');
select is((select count(*) from m14_cleanup_claim where storage_path = :'candidate_preview'),
  0::bigint, 'an old cleanup ticket cannot delete a now-published preview');
select is((select count(*) from m14_cleanup_claim where storage_path = :'untyped_path'),
  0::bigint, 'a preexisting cleanup ticket alone cannot remove unverified historical bytes');
select is((select count(*) from m14_cleanup_claim where storage_path = :'nested_path'),
  1::bigint, 'a worker restart can reclaim a stale processing lease');
select is((select status from public.chat_attachment_cleanup_queue where storage_path = :'terminal_path'),
  'dead_letter', 'an exhausted stale cleanup lease is made visible for operator recovery');
select is((select count(*) from public.messages where id in (:'candidate_message', :'legacy_message', :'voice_message', :'album_message')
  and recipient_delivered_at is null and recipient_read_at is null),
  4::bigint, 'authoritative media publication alone establishes Sent');

select ok(public.rpc_service_register_approved_chat_media(:'sender', :'receiver', 'm14-once',
  :'once_attachment', 'original', :'once_path', repeat('c', 64), 128, 'image/jpeg'),
  'an unexpired view-once receipt can resume its service-owned ciphertext publication');
select id as once_message from public.rpc_finalize_chat_attachment_v3(
  p_sender_id => :'sender', p_receiver_id => :'receiver', p_client_message_id => 'm14-once',
  p_attachment_id => :'once_attachment', p_attachment_type => 'image', p_bucket_id => 'chat-media',
  p_storage_path => :'once_path', p_original_name => 'fixture.jpg', p_mime_type => 'image/jpeg',
  p_byte_size => 128, p_width => null, p_height => null, p_duration_ms => null,
  p_caption => '', p_reply_to_message_id => null, p_sha256 => repeat('c', 64),
  p_validation_details => '{"byte_size_verified":true,"ciphertext_verified":true}'::jsonb,
  p_is_view_once => true, p_encrypted_key_sender => 'sender-fixture-key',
  p_encrypted_key_receiver => 'recipient-fixture-key', p_encrypted_key_nonce => 'fixture-key-nonce',
  p_encrypted_media_nonce => 'fixture-media-nonce', p_encrypted_media_alg => 'nacl-secretbox',
  p_audio_waveform => null, p_sender_public_key => 'fixture-public-key',
  p_request_payload => '{"protocol":"attachment-finalization-v2","mode":"view_once_plaintext"}') \gset

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'receiver', true);
select is((select count(*) from storage.objects where name in
  (:'candidate_path', :'candidate_preview', :'legacy_path', :'voice_path', :'typed_path')),
  5::bigint, 'recipient can retrieve exactly published and independently bound historical media');
select is((select count(*) from storage.objects where name in (:'once_path', :'untyped_path')),
  0::bigint, 'ordinary recipient Storage read still denies opaque view-once and text-only history');
select is((select storage_path from public.rpc_claim_view_once_attachment(:'once_message')), :'once_path',
  'view-once access still requires the canonical one-time claim');
select ok(not public.is_chat_attachment_object_mutable('chat-media', :'candidate_path', :'receiver'),
  'recipient cannot mutate immutable publication');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'candidate_message'::uuid], false), 1,
  'canonical recipient acknowledgement advances a published photo');
select set_config('request.jwt.claim.sub', :'unrelated', true);
select is((select count(*) from storage.objects where name in
  (:'candidate_path', :'candidate_preview', :'legacy_path', :'voice_path', :'typed_path', :'candidate_stage')),
  0::bigint, 'unrelated account cannot retrieve exact publications or staging');
select set_config('request.jwt.claim.sub', :'receiver', true);
insert into public.blocks(blocker_id, blocked_id) values (:'receiver', :'sender');

reset role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);
select ok(pg_temp.m14_approve(:'sender', :'receiver', 'm14-no-consent', 'original'),
  'late service copy alone grants no message or read authorization');
select throws_ok(format('select pg_temp.m14_batch(%L,%L,%L,%L)',
  :'sender', :'receiver', 'm14-no-consent', 'image'), '42501', 'messaging_unavailable',
  'a block arriving before finalization prevents publication');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'receiver', true);
delete from public.blocks where blocker_id = :'receiver' and blocked_id = :'sender';
select ok(not public.can_users_chat(:'sender', :'receiver'), 'eligibility still requires renewed consent after unblock');

reset role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);
select throws_ok(format('select pg_temp.m14_batch(%L,%L,%L,%L)',
  :'sender', :'receiver', 'm14-no-consent', 'image'), '42501', 'messaging_unavailable',
  'consent revocation remains effective at the publication boundary');
select is((select count(*) from public.messages where client_message_id = 'm14-no-consent'), 0::bigint,
  'denied new publication cannot leak a message');

select * from finish();
rollback;
