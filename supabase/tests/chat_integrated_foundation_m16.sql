-- Synthetic accounts and Storage metadata only. Use autocommit to exercise
-- the real committed-transaction cursor horizon in the disposable database.
\set ON_ERROR_STOP on
set search_path = public, extensions, pg_catalog;
select no_plan();

\set sender 'e0110000-0000-4000-8000-000000000001'
\set receiver 'e0110000-0000-4000-8000-000000000002'
\set outsider 'e0110000-0000-4000-8000-000000000019'
\set historical_receiver 'e0110000-0000-4000-8000-000000000028'
\set receiver_profile 'e0120000-0000-4000-8000-000000000002'

set role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', false);
select set_config('request.jwt.claim.sub', :'historical_receiver', false);
select ok((select is_read and delivered_at is not null and read_at is not null
  and recipient_delivered_at is null and recipient_read_at is null
  from public.messages where client_message_id = 'm16-historical-receipts'),
  'migration preserves legacy evidence without inventing canonical delivery or read');
select ok(not has_table_privilege('authenticated', 'public.matches', 'INSERT')
  and not has_table_privilege('authenticated', 'public.matches', 'UPDATE'),
  'installed direct match writes remain prohibited');

select set_config('request.jwt.claim.sub', :'sender', false);
select public.rpc_create_intent_request(:'receiver_profile', 'connect', null, null, null, '{}'::jsonb) as intent \gset
set role service_role;
select set_config('request.jwt.claim.role', 'service_role', false);
select set_config('request.jwt.claim.sub', '', false);
select throws_ok(format('select public.rpc_service_send_moderated_private_message(%L,%L,%L,%L)',
  :'sender', :'receiver', 'm16-text', 'Initial text'), '42501', 'MESSAGING_BLOCKED',
  'pending consent cannot create a canonical message');

set role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', false);
select set_config('request.jwt.claim.sub', :'receiver', false);
select public.rpc_decide_intent_request(:'intent', 'accept');
select ok(public.can_users_chat(:'sender', :'receiver'), 'the recipient decision establishes bilateral eligibility');

set role service_role;
select set_config('request.jwt.claim.role', 'service_role', false);
select set_config('request.jwt.claim.sub', '', false);
select public.rpc_service_send_moderated_private_message(:'sender', :'receiver', 'm16-text', 'Initial text') as sent \gset
select :'sent'::jsonb #>> '{message,id}' as text_id,
  :'sent'::jsonb #>> '{message,created_at}' as text_created \gset
select ok((select sender_id = :'sender' and receiver_id = :'receiver'
  and not is_read and recipient_delivered_at is null and recipient_read_at is null
  from public.messages where id = :'text_id'), 'successful durable send establishes Sent only');
select public.rpc_service_send_moderated_private_message(:'sender', :'receiver', 'm16-text', 'Initial text') as replay \gset
select ok((:'replay'::jsonb->>'idempotent')::boolean and :'replay'::jsonb #>> '{message,id}' = :'text_id',
  'retry after the original text response is lost keeps the canonical identity');
select is((select count(*) from public.messages where sender_id = :'sender' and client_message_id = 'm16-text'),
  1::bigint, 'text retry leaves one persisted message');

reset role;
insert into storage.buckets (id, name, public)
values ('chat-media', 'chat-media', false), ('chat-attachment-staging-v1-2', 'chat-attachment-staging-v1-2', false)
on conflict (id) do nothing;
create temp table m16_assets on commit preserve rows as
with assets (client_id, attachment_id, original_sha, preview_sha) as (values
  ('m16-photo', 'c1600000-0000-4000-8000-000000000001'::uuid, repeat('a', 64), repeat('b', 64)),
  ('m16-cancelled', 'c1600000-0000-4000-8000-000000000002'::uuid, repeat('c', 64), repeat('d', 64)),
  ('m16-blocked', 'c1600000-0000-4000-8000-000000000003'::uuid, repeat('e', 64), repeat('f', 64))
), paths as (
  select *, :'sender' || '/' || :'receiver' || '/' || client_id || '/' || attachment_id::text as prefix from assets
)
select *, prefix || '-attachment.jpg' as staged_path, prefix || '-' || original_sha || '.jpg' as original_path,
  prefix || '-preview-' || preview_sha || '.jpg' as preview_path from paths;

insert into storage.objects (bucket_id, name, owner_id, metadata, created_at)
select 'chat-media', original_path, null, '{"size":128,"mimetype":"image/jpeg"}'::jsonb, now() - interval '2 days'
from m16_assets union all
select 'chat-media', preview_path, null, '{"size":64,"mimetype":"image/jpeg"}'::jsonb, now() - interval '2 days'
from m16_assets union all
select 'chat-attachment-staging-v1-2', staged_path, :'sender', '{"size":128,"mimetype":"image/jpeg"}'::jsonb, now()
from m16_assets;

select original_path as photo_path, preview_path as photo_preview, staged_path as photo_stage
from m16_assets where client_id = 'm16-photo' \gset
select attachment_id as cancelled_attachment, staged_path as cancelled_stage
from m16_assets where client_id = 'm16-cancelled' \gset
select original_path as blocked_path from m16_assets where client_id = 'm16-blocked' \gset
select :'sender' || '/' || :'receiver' || '/m16-unproven/history.jpg' as unproven_path \gset
insert into storage.objects (bucket_id, name, owner_id, metadata, created_at)
values ('chat-media', :'unproven_path', :'sender', '{"size":128,"mimetype":"image/jpeg"}', now() - interval '2 days');
insert into public.messages (sender_id, receiver_id, text, message_type, client_message_id)
values (:'sender', :'receiver', :'unproven_path', 'text', 'm16-unproven-history');

create function pg_temp.m16_finalize(p_sender uuid, p_receiver uuid, p_client text)
returns uuid language sql set search_path = pg_catalog
as $$
  with requested as (
    select jsonb_build_array(jsonb_build_object(
      'attachmentId', attachment_id, 'attachmentIndex', 0, 'attachmentType', 'image',
      'bucketId', 'chat-media', 'storagePath', original_path, 'mimeType', 'image/jpeg',
      'byteSize', 128, 'sha256', original_sha,
      'validationDetails', jsonb_build_object('byte_size_verified', true, 'signature_verified', true),
      'previewStoragePath', preview_path, 'previewMimeType', 'image/jpeg',
      'previewByteSize', 64, 'previewWidth', 24, 'previewHeight', 24
    )) as items from pg_temp.m16_assets where client_id = p_client
  )
  select message.id from requested cross join lateral public.rpc_finalize_chat_attachment_batch_v3(
    p_sender, p_receiver, p_client, 'image', 1::smallint, items, '', null,
    jsonb_build_object('protocol', 'attachment-finalization-v2', 'mode', 'batch', 'attachments', items)
  ) message
$$;

select set_config('request.jwt.claim.role', 'service_role', false);
select set_config('request.jwt.claim.sub', '', false);
select ok(bool_and(public.rpc_service_register_approved_chat_media(
  :'sender', :'receiver', client_id, attachment_id, 'original', original_path, original_sha, 128, 'image/jpeg')),
  'candidate originals have independently registered approval') from m16_assets;
select ok(bool_and(public.rpc_service_register_approved_chat_media(
  :'sender', :'receiver', client_id, attachment_id, 'preview', preview_path, preview_sha, 64, 'image/jpeg')),
  'candidate previews have independently registered approval') from m16_assets;

set role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', false);
select set_config('request.jwt.claim.sub', :'receiver', false);
select is((select count(*) from storage.objects where name in (:'photo_stage', :'photo_path', :'photo_preview')),
  0::bigint, 'approval and staging alone grant no access to the recipient');

reset role;
select set_config('request.jwt.claim.role', 'service_role', false);
select set_config('request.jwt.claim.sub', '', false);
select pg_temp.m16_finalize(:'sender', :'receiver', 'm16-photo') as photo_id \gset
select is(pg_temp.m16_finalize(:'sender', :'receiver', 'm16-photo'), :'photo_id'::uuid,
  'publication replay after response loss returns the same exact photo');
select is((select count(*) from public.message_attachments where message_id = :'photo_id' and storage_path = :'photo_path'),
  1::bigint, 'one canonical photo owns exactly one original');
select ok((select not is_read and recipient_delivered_at is null and recipient_read_at is null
  from public.messages where id = :'photo_id'), 'publication cannot manufacture a receipt');
select ok(public.rpc_cancel_chat_attachment_batch(:'sender', :'receiver', 'm16-cancelled',
  jsonb_build_array(jsonb_build_object('attachmentId', :'cancelled_attachment',
    'bucketId', 'chat-attachment-staging-v1-2', 'storagePath', :'cancelled_stage'))),
  'cancellation durably records the staged attachment for cleanup');
select throws_ok(format('select pg_temp.m16_finalize(%L,%L,%L)', :'sender', :'receiver', 'm16-cancelled'),
  '22023', 'attachment_batch_cancelled', 'cancellation prevents asynchronous publication');
select is((select count(*) from public.messages where client_message_id = 'm16-cancelled'),
  0::bigint, 'cancelled publication leaves no message row');

insert into public.chat_attachment_cleanup_queue (bucket_id, storage_path, reason, delete_after)
values ('chat-media', :'photo_preview', 'orphaned', now() - interval '1 minute'),
  ('chat-media', :'unproven_path', 'orphaned', now() - interval '1 minute');
create temp table m16_claims as select * from public.rpc_claim_chat_attachment_cleanup(100);
select is((select count(*) from m16_claims where storage_path in (:'photo_preview', :'unproven_path')),
  0::bigint, 'retention cannot claim a live canonical preview or unverified historical object');

set role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', false);
select set_config('request.jwt.claim.sub', :'sender', false);
select is(public.rpc_ack_chat_receipts(:'receiver', array[:'text_id'::uuid], true), 0,
  'sender cannot create recipient delivery or read proof');

select set_config('request.jwt.claim.sub', :'receiver', false);
select is((select count(*) from storage.objects where name in (:'photo_path', :'photo_preview')),
  2::bigint, 'publication opens exact original and preview to the authorized recipient');
select is((select count(*) from storage.objects where name = :'unproven_path'), 0::bigint,
  'historical bytes without verified recipient binding remain private');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'text_id'::uuid], false), 1,
  'recipient authenticated delivery moves the persisted text to Delivered');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'text_id'::uuid], true), 1,
  'recipient selective read moves the exact text to Read');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'text_id'::uuid], false), 0,
  'an out-of-order duplicate delivery leaves confirmed Read intact');
select recipient_delivered_at as first_delivered, recipient_read_at as first_read
from public.messages where id = :'text_id' \gset

select set_config('request.jwt.claim.sub', :'sender', false);
select event->>'txid' as sender_xid, event->>'eventId' as sender_event
from jsonb_array_elements(public.rpc_chat_mutation_page()->'events') with ordinality entry(event, ord)
order by ord desc limit 1 \gset
select set_config('request.jwt.claim.sub', :'receiver', false);
select is(public.rpc_set_chat_read_receipt_preference(false), false, 'recipient can restrict public read sharing');
select unread_count as unread_before from public.rpc_chat_private_unread(array[:'sender'::uuid]) \gset
select is(public.rpc_chat_record_private_seen(:'sender', array[:'photo_id'::uuid]), 1,
  'private seen accepts the selected incoming photo');
select is(public.rpc_chat_record_private_seen(:'sender', array[:'photo_id'::uuid]), 0,
  'replayed seen acknowledgement from another device is idempotent');
select is((select unread_count from public.rpc_chat_private_unread(array[:'sender'::uuid])),
  :'unread_before'::bigint - 1, 'private unread converges without a public receipt');
select ok((select not is_read and recipient_delivered_at is null and recipient_read_at is null
  from public.messages where id = :'photo_id'), 'private seen does not change canonical public photo receipts');
select is((select count(*) from public.rpc_chat_private_seen(array[:'photo_id'::uuid])), 1::bigint,
  'another same-account session can recover private seen');
select event->>'txid' as receiver_xid, event->>'eventId' as receiver_event
from jsonb_array_elements(public.rpc_chat_mutation_page()->'events') with ordinality entry(event, ord)
order by ord desc limit 1 \gset

select set_config('request.jwt.claim.sub', :'sender', false);
select is((select count(*) from public.rpc_chat_private_seen(array[:'photo_id'::uuid])), 0::bigint,
  'sender cannot recover private recipient seen');
select is(public.rpc_chat_mutation_page(:'sender_xid', :'sender_event', 200), '{"events":[],"hasMore":false}'::jsonb,
  'private seen emits no sender-visible event');
select set_config('request.jwt.claim.sub', :'outsider', false);
select is((select count(*) from public.messages where id in (:'text_id', :'photo_id')), 0::bigint,
  'unrelated authenticated account cannot hydrate either canonical message');
select is((select count(*) from storage.objects where name in (:'photo_path', :'photo_preview')), 0::bigint,
  'unrelated authenticated account cannot access published media');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'text_id'::uuid], false), 0,
  'unrelated authenticated account cannot acknowledge another conversation');
select is(public.rpc_chat_mutation_page(:'receiver_xid', :'receiver_event', 200),
  '{"events":[],"hasMore":false,"resetRequired":true}'::jsonb, 'a cursor is scoped to its authenticated account');

set role service_role;
select set_config('request.jwt.claim.role', 'service_role', false);
select set_config('request.jwt.claim.sub', '', false);
select ok((public.rpc_service_edit_moderated_private_message(:'sender', :'text_id', 'Edited while offline', 'ALLOW')->>'ok')::boolean,
  'moderated edit on an older message remains compatible');
set role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', false);
select set_config('request.jwt.claim.sub', :'sender', false);
insert into public.message_reactions (message_id, user_id, emoji) values (:'text_id', :'sender', '👍');
select public.rpc_delete_chat_message_for_everyone(:'photo_id');

select set_config('request.jwt.claim.sub', :'receiver', false);
select public.rpc_chat_mutation_page(:'receiver_xid', :'receiver_event', 200) as delta \gset
select is((select count(distinct event->>'messageId') from jsonb_array_elements(:'delta'::jsonb->'events') event
  where event->>'messageId' in (:'text_id', :'photo_id')), 2::bigint,
  'reconnection finds the edit and tombstone at the last durable cursor');
select is(public.rpc_chat_mutation_page(:'receiver_xid', :'receiver_event', 200), :'delta'::jsonb,
  'a repeated recovery page returns the same invalidations');
select ok((select text = 'Edited while offline' and created_at = :'text_created'::timestamptz
  and recipient_delivered_at = :'first_delivered'::timestamptz and recipient_read_at = :'first_read'::timestamptz
  from public.messages where id = :'text_id'), 'rehydration preserves identity, original time and authenticated receipt times');
select is((select emoji from public.message_reactions where message_id = :'text_id' and user_id = :'sender'),
  '👍', 'another device sees the reaction after hydration');
select ok((select deleted_for_all from public.messages where id = :'photo_id'),
  'deleted photo hydrates as a canonical tombstone');
select is((select count(*) from storage.objects where name in (:'photo_path', :'photo_preview')), 0::bigint,
  'deleted publication no longer exposes original or preview to the recipient');
select is(public.rpc_ack_chat_receipts(:'sender', array[:'photo_id'::uuid], true), 0,
  'delete-for-all prevents a delayed recipient read acknowledgement');

insert into public.blocks (blocker_id, blocked_id) values (:'receiver', :'sender');
select ok(not public.can_users_chat(:'sender', :'receiver'), 'recipient block invalidates active consent for new content');
reset role;
select set_config('request.jwt.claim.role', 'service_role', false);
select set_config('request.jwt.claim.sub', '', false);
select throws_ok(format('select pg_temp.m16_finalize(%L,%L,%L)', :'sender', :'receiver', 'm16-blocked'),
  '42501', 'messaging_unavailable', 'approved bytes cannot publish after a block');
select throws_ok(format('select public.rpc_service_send_moderated_private_message(%L,%L,%L,%L)',
  :'sender', :'receiver', 'm16-retry-after-block', 'Previously queued'), '42501', 'MESSAGING_BLOCKED',
  'offline new text retry also fails at the current consent boundary');

set role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', false);
select set_config('request.jwt.claim.sub', :'receiver', false);
delete from public.blocks where blocker_id = :'receiver' and blocked_id = :'sender';
select ok(not public.can_users_chat(:'sender', :'receiver'), 'unblocking does not reinstate expired consent');
select is((select count(*) from public.messages where id = :'text_id'), 1::bigint,
  'accepted historical text remains available to its participant after consent revocation');
select is((select count(*) from storage.objects where name = :'blocked_path'), 0::bigint,
  'blocked publication never opens its approved bytes to the recipient');

reset role;
select * from finish();
