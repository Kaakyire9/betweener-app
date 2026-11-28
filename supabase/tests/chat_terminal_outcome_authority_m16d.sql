-- Exercise the existing durable moderation facts used by the read-only Edge lookup.
\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions, pg_catalog;
select plan(15);

\set sender 'd6010000-0000-4000-8000-000000000001'
\set recipient 'd6010000-0000-4000-8000-000000000002'
\set other 'd6010000-0000-4000-8000-000000000003'
\set recipient_profile 'd6030000-0000-4000-8000-000000000002'
\set operation 'temp-image-1763580000000:D6020000-0000-4000-8000-000000000001'
\set blocked_attachment 'd6020000-0000-4000-8000-000000000001'
\set published_attachment 'd6020000-0000-4000-8000-000000000002'

select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('app.profile_guard_write', 'on', true);
insert into auth.users(id) values (:'sender'), (:'recipient'), (:'other');
insert into public.notification_prefs(user_id, push_enabled, matches)
values (:'sender', false, false), (:'recipient', false, false)
on conflict (user_id) do update set push_enabled = false, matches = false;
insert into public.profiles(id, user_id, full_name, age, gender, profile_completed,
  verification_level, min_age_interest, max_age_interest, age_preference_confirmed_at,
  phone_verified, phone_number, identity_status, region)
values
  ('d6030000-0000-4000-8000-000000000001', :'sender', 'Outcome Sender Fixture', 30, 'MALE', true,
    1, 18, 99, now(), true, '+447500207061', 'active', 'London'),
  (:'recipient_profile', :'recipient', 'Outcome Recipient Fixture', 30, 'FEMALE', true,
    1, 18, 99, now(), true, '+447500207062', 'active', 'London');
select set_config('app.profile_guard_write', 'off', true);

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'sender', true);
select public.rpc_create_intent_request(:'recipient_profile', 'connect', null, null, null, '{}'::jsonb) as invite \gset
select set_config('request.jwt.claim.sub', :'recipient', true);
select public.rpc_decide_intent_request(:'invite', 'accept');
reset role;

select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);
set local role service_role;
select public.rpc_service_record_content_moderation_event(
  :'sender', :'recipient', 'chat_image', null, :'operation', null, null,
  'BLOCK', '{}', 0, null, '{}', 'fixture', 'fixture', null, null
) as blocked_id \gset
select public.rpc_service_record_content_moderation_event(
  :'sender', :'other', 'chat_image', null, :'operation', null, null,
  'ALLOW', '{}', 0, null, '{}', 'fixture', 'fixture', null, null
) as repeated_id \gset
select public.rpc_service_record_content_moderation_event(
  :'other', :'recipient', 'chat_image', null, :'operation', null, null,
  'ALLOW', '{}', 0, null, '{}', 'fixture', 'fixture', null, null
) as other_id \gset
reset role;

select is(:'repeated_id'::uuid, :'blocked_id'::uuid, 'a duplicate writer retains the original event identity');
select isnt(:'other_id'::uuid, :'blocked_id'::uuid, 'identical client attachment aliases remain separate for each sender');
select results_eq(
  format('select actor_user_id, target_user_id, decision, status, failure_reason from public.content_moderation_events where id = %L', :'blocked_id'),
  format('values (%L::uuid, %L::uuid, ''BLOCK''::text, ''AUTO_CLOSED''::text, null::text)', :'sender', :'recipient'),
  'the durable automatic denial holds its original sender, recipient and typed decision without attachment bytes'
);
select results_eq(
  format('select decision, status from public.content_moderation_events where id = %L', :'other_id'),
  $$values ('ALLOW'::text, 'AUTO_CLOSED'::text)$$,
  'AUTO_CLOSED alone does not prove terminal denial'
);
select is((select count(*) from public.content_moderation_events
  where actor_user_id = :'sender' and target_user_id = :'other' and client_content_id = :'operation'),
  0::bigint, 'the stored evidence does not follow a changed recipient supplied on duplicate write');
select ok(not has_table_privilege('authenticated', 'public.content_moderation_events', 'select'),
  'authenticated users cannot read the raw outcome evidence');
select ok(not has_table_privilege('authenticated', 'public.content_moderation_events', 'update'),
  'authenticated users cannot directly alter the decision');
select ok(not has_table_privilege('anon', 'public.content_moderation_events', 'select'),
  'anonymous users cannot read the raw outcome evidence');
select ok(not has_function_privilege('authenticated',
  'public.rpc_service_record_content_moderation_event(uuid,uuid,text,uuid,text,text,text,text,text[],numeric,text,jsonb,text,text,text,text)',
  'execute'), 'authenticated users cannot write via the moderation service RPC');

insert into storage.buckets(id, name, public) values ('chat-media', 'chat-media', false) on conflict (id) do nothing;
insert into storage.objects(bucket_id, name, owner_id, metadata)
values
  ('chat-media', :'sender' || '/' || :'recipient' || '/temp-image-1763580000000/' || :'blocked_attachment' || '-fixture.jpg',
    :'sender', '{"size":128,"mimetype":"image/jpeg"}'),
  ('chat-media', :'sender' || '/' || :'recipient' || '/m16d-published/' || :'published_attachment' || '-fixture.jpg',
    :'sender', '{"size":128,"mimetype":"image/jpeg"}');

create function pg_temp.m16d_publish(p_sender uuid, p_recipient uuid, p_client_id text, p_attachment uuid)
returns uuid language sql set search_path = pg_catalog
as $$
  select message.id from public.rpc_finalize_chat_attachment_v3(
    p_sender_id => p_sender, p_receiver_id => p_recipient, p_client_message_id => p_client_id,
    p_attachment_id => p_attachment, p_attachment_type => 'image', p_bucket_id => 'chat-media',
    p_storage_path => p_sender::text || '/' || p_recipient::text || '/' || p_client_id || '/' || p_attachment::text || '-fixture.jpg',
    p_original_name => 'fixture.jpg', p_mime_type => 'image/jpeg', p_byte_size => 128,
    p_width => 24, p_height => 24, p_duration_ms => null, p_caption => '', p_reply_to_message_id => null,
    p_sha256 => null, p_validation_details => '{"byte_size_verified":true,"signature_verified":true}',
    p_is_view_once => false, p_encrypted_key_sender => null, p_encrypted_key_receiver => null,
    p_encrypted_key_nonce => null, p_encrypted_media_nonce => null, p_encrypted_media_alg => null,
    p_audio_waveform => null, p_sender_public_key => null,
    p_request_payload => '{"protocol":"attachment-finalization-v2","mode":"single"}'
  ) message
$$;

select ok(public.can_users_chat(:'sender', :'recipient'), 'the production publication fixture uses mutual consent');
select throws_ok(format('select pg_temp.m16d_publish(%L,%L,%L,%L)',
  :'sender', :'recipient', 'temp-image-1763580000000', :'blocked_attachment'), '23514', 'chat_media_terminal_denial',
  'a recorded definitive block wins over later publication regardless of attachment UUID casing');
select is((select count(*) from public.messages where sender_id = :'sender' and client_message_id = 'temp-image-1763580000000'),
  0::bigint, 'the refused publication transaction leaves no canonical message');

select pg_temp.m16d_publish(:'sender', :'recipient', 'm16d-published', :'published_attachment') as published_id \gset
select ok(:'published_id'::uuid is not null, 'a separately accepted image can publish normally');
select throws_ok(format($test$
  select public.rpc_service_record_content_moderation_event(
    %L, %L, 'chat_image', null, %L, null, null, 'BLOCK', '{}', 0, null, '{}', 'fixture', 'fixture', null, null)
  $test$, :'sender', :'recipient', 'm16d-published:' || :'published_attachment' || '-preview'),
  '23514', 'chat_media_outcome_already_published', 'late definitive preview refusal cannot contradict an already published image');
select is(pg_temp.m16d_publish(:'sender', :'recipient', 'm16d-published', :'published_attachment'),
  :'published_id'::uuid, 'the original canonical message stays idempotently replayable');

select * from finish();
rollback;
