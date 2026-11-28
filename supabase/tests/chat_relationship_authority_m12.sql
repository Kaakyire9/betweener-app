-- Run after the M1.2 migrations in a disposable database. All data is synthetic.
\set ON_ERROR_STOP on
begin;

create function pg_temp.require(p_result boolean, p_label text) returns void
language plpgsql as $$
begin
  if p_result is not true then raise exception 'Chat consent assertion failed: %', p_label; end if;
end;
$$;

create function pg_temp.expect_denial(p_statement text, p_error text) returns void
language plpgsql as $$
begin
  begin
    execute p_statement;
  exception when insufficient_privilege then
    if sqlerrm = p_error then return; end if;
    raise;
  end;
  raise exception 'Expected Chat consent denial: %', p_error;
end;
$$;

select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('app.profile_guard_write', 'on', true);
insert into auth.users(id)
select ('e1210000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
from generate_series(1, 4) n;

insert into public.notification_prefs(user_id, push_enabled, matches)
select id, false, false from auth.users where id::text like 'e1210000-%';

insert into public.profiles(
  id, user_id, full_name, age, gender, profile_completed, verification_level,
  min_age_interest, max_age_interest, age_preference_confirmed_at, phone_verified,
  phone_number, identity_status, region
)
select ('e1220000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
  ('e1210000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
  'Chat consent fixture ' || n, 30,
  (case when n % 2 = 1 then 'MALE' else 'FEMALE' end)::public.gender,
  true, 1, 18, 99, now(), true, '+4475019' || lpad(n::text, 5, '0'), 'active', 'London'
from generate_series(1, 4) n;
select set_config('app.profile_guard_write', 'off', true);

insert into public.subscriptions(user_id, type, ends_at)
values ('e1210000-0000-4000-8000-000000000001', 'SILVER', now() + interval '1 day'),
       ('e1210000-0000-4000-8000-000000000003', 'SILVER', now() + interval '1 day');
insert into public.matches(user1_id, user2_id, status)
values ('e1220000-0000-4000-8000-000000000003', 'e1220000-0000-4000-8000-000000000004', 'PENDING');

select pg_temp.require(
  not has_table_privilege('authenticated', 'public.matches', 'INSERT, UPDATE')
  and not has_any_column_privilege('authenticated', 'public.matches', 'INSERT, UPDATE'),
  'participants cannot create or promote accepted matches through the legacy table'
);

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e1210000-0000-4000-8000-000000000001', true);
select pg_temp.expect_denial($q$update public.matches set status = 'ACCEPTED' where false$q$,
  'permission denied for table matches');
select public.rpc_create_intent_request('e1220000-0000-4000-8000-000000000002', 'connect') as request_id \gset

select pg_temp.require(not public.can_users_chat(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002'),
  'a sender request without a recipient decision does not permit publishing');

select pg_temp.expect_denial(format(
  'select public.rpc_decide_intent_request(%L, %L)', :'request_id', 'accept'
), 'intent_decision_forbidden');

set local role service_role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);
select pg_temp.expect_denial($q$select public.rpc_service_send_moderated_private_message(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002',
  'chat-m12-no-consent', 'Plain fixture message'
)$q$, 'MESSAGING_BLOCKED');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e1210000-0000-4000-8000-000000000002', true);
select public.rpc_decide_intent_request(:'request_id', 'accept');
select pg_temp.require(public.rpc_is_relationship_mutually_verified('e1220000-0000-4000-8000-000000000001'),
  'independent sender and recipient decisions establish authoritative acceptance');

select set_config('request.jwt.claim.sub', 'e1210000-0000-4000-8000-000000000003', true);
select pg_temp.require(not public.can_users_chat(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002'),
  'an unrelated participant cannot query a different pair');

select pg_temp.expect_denial($q$select * from public.rpc_send_date_plan(
  p_recipient_profile_id => 'e1220000-0000-4000-8000-000000000004',
  p_scheduled_for => now() + interval '1 day', p_place_name => 'Fixture venue',
  p_response_kind => 'initial'
)$q$, 'MESSAGING_BLOCKED');

select set_config('request.jwt.claim.sub', 'e1210000-0000-4000-8000-000000000001', true);
select pg_temp.require(public.can_users_chat(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002'),
  'an authorized participant can use the installed-client eligibility signature');

insert into public.messages(sender_id, receiver_id, text, is_read)
values ('e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002', 'Legacy message', false)
returning id as legacy_message_id \gset

select pg_temp.require((select count(*) from public.edit_message(:'legacy_message_id', 'Legacy edit')) = 1,
  'legacy direct insert and sender edit RPC stay compatible for an accepted pair');

select pg_temp.require((select count(*) from public.rpc_send_date_plan(
  p_recipient_profile_id => 'e1220000-0000-4000-8000-000000000002',
  p_scheduled_for => now() + interval '1 day', p_place_name => 'Fixture venue',
  p_response_kind => 'initial'
)) = 1, 'the current Date Plan signature can publish to an accepted relationship');

insert into public.messages(sender_id, receiver_id, text, message_type, is_read)
values ('e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002',
  E'LIVE:2099-12-31T23:59:00.000Z\n51,-1\nFixture location', 'location', false)
returning id as location_message_id \gset

set local role service_role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);
select pg_temp.require(public.can_users_chat(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002'),
  'the service eligibility signature stays compatible');
select pg_temp.require((public.rpc_service_send_moderated_private_message(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002',
  'chat-m12-match-message', 'Guarded message'
)->>'ok')::boolean, 'moderated text publishes for an accepted pair');

select pg_temp.require((public.rpc_service_send_provider_expression(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002',
  'chat-m12-match-expression',
  '{"schemaVersion":1,"provider":"giphy","providerMediaId":"fixture_gif","title":"Fixture GIF","kind":"giphy_gif","width":24,"height":24}',
  'giphy_gif'
)->>'ok')::boolean, 'provider expression publishes for an accepted pair');

-- Synthetic pending legacy media attached to an existing canonical message.
insert into storage.buckets(id, name, public)
values ('voice-messages', 'voice-messages', false)
on conflict (id) do nothing;
select 'e1210000-0000-4000-8000-000000000001/e1210000-0000-4000-8000-000000000002/'
  'chat-m12-pending-voice/e1230000-0000-4000-8000-000000000001-voice.m4a' as pending_path \gset
insert into storage.objects(bucket_id, name, owner_id, metadata)
values ('voice-messages', :'pending_path', 'e1210000-0000-4000-8000-000000000001',
  '{"size":128,"mimetype":"audio/mp4"}');
insert into public.messages(sender_id, receiver_id, text, message_type, client_message_id)
values ('e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002',
  '', 'voice', 'chat-m12-pending-voice') returning id as pending_message_id \gset
insert into public.message_attachments(id, message_id, sender_id, receiver_id, client_message_id,
    bucket_id, storage_path, attachment_type, mime_type, byte_size, lifecycle_status, validation_status)
values ('e1230000-0000-4000-8000-000000000001', :'pending_message_id',
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002',
  'chat-m12-pending-voice', 'voice-messages', :'pending_path', 'audio', 'audio/mp4', 128, 'pending', 'pending');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e1210000-0000-4000-8000-000000000002', true);
insert into public.blocks(blocker_id, blocked_id)
values ('e1210000-0000-4000-8000-000000000002', 'e1210000-0000-4000-8000-000000000001');

select pg_temp.require(not public.can_users_chat(
  'e1210000-0000-4000-8000-000000000002', 'e1210000-0000-4000-8000-000000000001'),
  'a block stops new publication in the blocker-to-peer direction');
select pg_temp.require((select count(*) from public.messages where id = :'legacy_message_id') = 1,
  'a block does not itself erase authorized historical reads');

select set_config('request.jwt.claim.sub', 'e1210000-0000-4000-8000-000000000001', true);
select pg_temp.require(not public.can_users_chat(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002'),
  'a block stops new publication in the peer-to-blocker direction');
select pg_temp.expect_denial(format('select * from public.edit_message(%L, %L)',
  :'legacy_message_id', 'Changed after block'), 'MESSAGING_BLOCKED');

select pg_temp.expect_denial(format('update public.messages set text = %L where id = %L',
  E'LIVE:2099-12-31T23:59:00.000Z\n51,-2\nFixture location', :'location_message_id'),
  'MESSAGING_BLOCKED');
update public.messages set text = E'LIVE:2020-01-01T00:00:00.000Z\n51,-1\nFixture location'
where id = :'location_message_id';
select pg_temp.require((select text from public.messages where id = :'location_message_id')
  = E'LIVE:2020-01-01T00:00:00.000Z\n51,-1\nFixture location',
  'sender can stop sharing without publishing new coordinates after a block');

set local role service_role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);
select pg_temp.expect_denial($q$update public.message_attachments set lifecycle_status = 'ready'
  where id = 'e1230000-0000-4000-8000-000000000001'$q$, 'MESSAGING_BLOCKED');
update public.message_attachments set lifecycle_status = 'deleted'
where id = 'e1230000-0000-4000-8000-000000000001';
select pg_temp.require((select lifecycle_status from public.message_attachments
  where id = 'e1230000-0000-4000-8000-000000000001') = 'deleted',
  'consent revocation blocks publication on an existing message while allowing cleanup');
select pg_temp.expect_denial($q$select public.rpc_service_send_provider_expression(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002',
  'chat-m12-blocked-expression',
  '{"schemaVersion":1,"provider":"giphy","providerMediaId":"fixture_gif","title":"Fixture GIF","kind":"giphy_gif","width":24,"height":24}',
  'giphy_gif'
)$q$, 'MESSAGING_BLOCKED');

select pg_temp.require((public.rpc_service_send_moderated_private_message(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002',
  'chat-m12-match-message', 'Guarded message'
)->>'idempotent')::boolean, 'a lost-response retry returns the already accepted message');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e1210000-0000-4000-8000-000000000002', true);
delete from public.blocks
where blocker_id = 'e1210000-0000-4000-8000-000000000002'
  and blocked_id = 'e1210000-0000-4000-8000-000000000001';
select pg_temp.require(not public.can_users_chat(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002'),
  'removing a block cannot revive revoked acceptance by itself');
select pg_temp.require(public.rpc_reconfirm_relationship('e1220000-0000-4000-8000-000000000001') is false,
  'one reconfirmation does not restore delivery');

select set_config('request.jwt.claim.sub', 'e1210000-0000-4000-8000-000000000001', true);
select pg_temp.require(public.rpc_reconfirm_relationship('e1220000-0000-4000-8000-000000000002'),
  'independent reconfirmation restores verified consent');
select pg_temp.require(public.can_users_chat(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002'),
  'new publication resumes only after both participants reconfirm');

-- Drive the real weighted enforcement trigger through synthetic decisions.
set local role service_role;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claim.sub', '', true);
select public.rpc_service_record_content_moderation_event(
  'e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002',
  'private_message', null, 'chat-m12-fixture-restriction-' || n, null, null,
  'BLOCK', '{}'::text[], 1, null, '{}'::jsonb, 'fixture', 'fixture', 'fixture-' || n
) from generate_series(1, 3) n;
select pg_temp.require((select restricted_until > clock_timestamp() from public.content_safety_actor_state
  where user_id = 'e1210000-0000-4000-8000-000000000001'), 'synthetic moderation decisions establish a restriction');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e1210000-0000-4000-8000-000000000001', true);
select pg_temp.expect_denial($q$insert into public.messages(sender_id, receiver_id, text, is_read)
  values ('e1210000-0000-4000-8000-000000000001', 'e1210000-0000-4000-8000-000000000002', 'Legacy fixture', false)
$q$, 'MESSAGING_TEMPORARILY_RESTRICTED');
select pg_temp.expect_denial(format('select * from public.edit_message(%L, %L)',
  :'legacy_message_id', 'Edit while temporarily restricted'), 'MESSAGING_TEMPORARILY_RESTRICTED');

select * from public.rpc_delete_chat_message_for_everyone(:'legacy_message_id');
select pg_temp.require((select deleted_for_all from public.messages where id = :'legacy_message_id'),
  'sender tombstone remains possible after a publication restriction');

rollback;
