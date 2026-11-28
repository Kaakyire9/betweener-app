\set ON_ERROR_STOP on
begin;
set local search_path = public, extensions, pg_catalog;
set local timezone = 'America/New_York';
select plan(33);

\set sender 'da110000-0000-4000-8000-000000000001'
\set recipient 'da110000-0000-4000-8000-000000000002'
\set reviewer 'da110000-0000-4000-8000-000000000003'
\set expired 'da110100-0000-4000-8000-000000000003'
\set unreliable 'da110100-0000-4000-8000-000000000004'
\set delayed 'legacy-delayed:da110200-0000-4000-8000-000000000001'
\set other 'legacy-delayed:da110200-0000-4000-8000-000000000002'
\set within 'legacy-within:da110200-0000-4000-8000-000000000001'
\set unknown 'legacy-unreliable:da110200-0000-4000-8000-000000000001'
\set automatic 'auto:da110200-0000-4000-8000-000000000001'
\set manual 'manual:da110200-0000-4000-8000-000000000001'

select set_config('request.jwt.claim.role', 'service_role', true);
select is(public.rpc_service_get_chat_image_recovery_state(:'sender', :'recipient', array[:'delayed']),
  'TERMINALLY_REJECTED', 'the retained 169h submission and 1h human decision recover from reviewed_at');
select is(public.rpc_service_get_chat_image_recovery_state(:'sender', :'reviewer', array[:'delayed']),
  'UNKNOWN', 'a different recipient does not resolve the exact denial');
select is(public.rpc_service_get_chat_image_recovery_state(:'reviewer', :'recipient', array[:'delayed']),
  'UNKNOWN', 'a different actor does not resolve the exact denial');
select is(public.rpc_service_get_chat_image_recovery_state(:'sender', :'recipient', array[:'other']),
  'UNKNOWN', 'a different attachment cannot recover the denial');
select is(public.rpc_service_get_chat_image_recovery_state(:'sender', :'recipient', array[:'unknown']),
  'UNKNOWN', 'a historical record with an incoherent clock does not fabricate a recovery deadline');
select is(public.rpc_service_get_chat_image_recovery_state(:'sender', :'recipient', array[:'unknown'], true),
  'TERMINALLY_REJECTED', 'the immutable refusal still applies when its legacy clock is unreliable');

select ok(not has_function_privilege('authenticated',
  'public.rpc_service_get_chat_image_recovery_state(uuid,uuid,text[],boolean)', 'execute'),
  'clients cannot supply identities or expiry overrides to the service function');
select ok(not has_table_privilege('authenticated','private.chat_image_terminal_decisions','update')
  and not has_table_privilege('service_role','private.chat_image_terminal_decisions','insert'),
  'decision timestamps are database-owned');

select clock_timestamp()::text as before_write \gset
select public.rpc_service_record_content_moderation_event(
  :'sender', :'recipient', 'chat_image', null, :'automatic', null, null,
  'BLOCK', '{}', 0, null, '{}', 'fixture', 'fixture', null, null) as auto_id \gset
select public.rpc_service_record_content_moderation_event(
  :'sender', :'recipient', 'chat_image', null, :'manual', null, null,
  'REVIEW', '{}', 0, null, '{}', 'fixture', 'fixture', null, null) as manual_id \gset
select is(public.rpc_service_get_chat_image_recovery_state(:'sender', :'recipient', array[:'manual']),
  'PENDING', 'human review has no terminal result until a decision is written');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', :'reviewer', true);
select public.rpc_admin_resolve_content_moderation_event(:'manual_id', 'REJECT', null);
reset role;

select count(*)::integer as before_count from private.chat_image_terminal_decisions
  where event_id in (:'auto_id', :'manual_id') and decided_at is not null \gset
select is(:'before_count'::integer, 0, 'new decision clocks are deferred until transaction finalization');
set constraints private.chat_image_record_terminal_decision immediate;
select ok((select count(*) = 2 and min(decided_at) >= :'before_write'::timestamptz
    and max(decided_at) <= clock_timestamp() from private.chat_image_terminal_decisions
    where event_id in (:'auto_id', :'manual_id')), 'both terminal paths use a typed database wall clock in a non-UTC session');

select decided_at::text as decision_at from private.chat_image_terminal_decisions where event_id = :'manual_id' \gset
select is(private.chat_image_recovery_state(:'sender', :'recipient', array[:'manual'],
  :'decision_at'::timestamptz + interval '168 hours' - interval '1 microsecond'),
  'TERMINALLY_REJECTED', 'manual decision recovers one microsecond inside the seven-day boundary');
select is(private.chat_image_recovery_state(:'sender', :'recipient', array[:'manual'],
  :'decision_at'::timestamptz + interval '168 hours'), 'UNKNOWN', 'exactly 168 elapsed hours is expired');
select is(private.chat_image_recovery_state(:'sender', :'recipient', array[:'manual'],
  :'decision_at'::timestamptz + interval '168 hours' + interval '1 microsecond'),
  'UNKNOWN', 'manual decision stays expired beyond the boundary');
select is(private.chat_image_recovery_state(:'sender', :'recipient', array[:'manual'], null),
  'TERMINALLY_REJECTED', 'publication refusal does not expire with the status window');
select ok(not private.chat_image_evidence_redaction_due(event, 'infinity',
  :'decision_at'::timestamptz - interval '1 microsecond'), 'cleanup is barred immediately before expiry')
  from public.content_moderation_events event where id = :'manual_id';
select ok(not private.chat_image_evidence_redaction_due(event, 'infinity',
  :'decision_at'::timestamptz), 'cleanup is barred at the exact expiry instant')
  from public.content_moderation_events event where id = :'manual_id';
select ok(private.chat_image_evidence_redaction_due(event, 'infinity',
  :'decision_at'::timestamptz + interval '1 microsecond'), 'cleanup can be eligible immediately after expiry')
  from public.content_moderation_events event where id = :'manual_id';

select set_config('request.jwt.claim.role', 'service_role', true);
select is(public.rpc_service_record_content_moderation_event(
  :'sender', :'reviewer', 'chat_image', null, :'automatic', null, null,
  'BLOCK', '{}', 0, null, '{}', 'fixture', 'fixture', null, null), :'auto_id'::uuid,
  'a repeated write preserves the original event and its recipient');
select is((select decided_at::text from private.chat_image_terminal_decisions where event_id = :'manual_id'),
  :'decision_at', 'repeated reads do not move the timestamp');
select throws_ok(format($sql$update public.content_moderation_events set target_user_id = %L where id = %L$sql$,
  :'reviewer', :'auto_id'), '23514', 'chat_image_terminal_decision_immutable',
  'an existing denial cannot be reassigned to a different participant');
select throws_ok(format($sql$delete from public.content_moderation_events where id = %L$sql$, :'auto_id'),
  '23514', 'chat_image_terminal_decision_immutable', 'a routine delete cannot drop the rejection latch');

select id as legacy_id, reviewed_at::text as legacy_decided_at from public.content_moderation_events
  where client_content_id = :'delayed' \gset
set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select public.rpc_admin_reverse_content_moderation_event(:'manual_id', 'Synthetic account appeal');
select public.rpc_admin_reverse_content_moderation_event(:'legacy_id', 'Synthetic legacy account appeal');
reset role;
select set_config('request.jwt.claim.role', 'service_role', true);
select is((select status from public.content_moderation_events where id = :'manual_id'), 'APPROVED',
  'the authorized moderation appeal can still update moderation state');
select is(private.chat_image_recovery_state(:'sender', :'recipient', array[:'manual'], null),
  'TERMINALLY_REJECTED', 'appeal approval cannot reopen the previously refused upload operation');
select ok((select decided_at = :'legacy_decided_at'::timestamptz from private.chat_image_terminal_decisions
  where event_id = :'legacy_id') and public.rpc_service_get_chat_image_recovery_state(:'sender', :'recipient',
  array[:'delayed']) = 'TERMINALLY_REJECTED', 'an approved legacy appeal preserves the original reliable rejection time');

insert into public.child_safety_reviewers(user_id) values (:'reviewer');
update public.content_moderation_events set evidence_hold = true, legal_hold = true, evidence_state = 'EVIDENCE_HOLD'
where id = :'auto_id';
select decided_at::text as automatic_decided_at from private.chat_image_terminal_decisions where event_id = :'auto_id' \gset
set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select public.rpc_child_safety_resolve_evidence(:'auto_id', 'Synthetic authorized hold release', true);
reset role;
select set_config('request.jwt.claim.role', 'service_role', true);
select ok((select not evidence_hold and not legal_hold and status = 'REJECTED'
  from public.content_moderation_events where id = :'auto_id'), 'the authorized legal workflow can release the evidence hold');
select ok((select decided_at = :'automatic_decided_at'::timestamptz
  from private.chat_image_terminal_decisions where event_id = :'auto_id')
  and private.chat_image_recovery_state(:'sender', :'recipient', array[:'automatic'], null) = 'TERMINALLY_REJECTED',
  'legal resolution preserves the original decision clock and upload denial');

select public.rpc_service_claim_moderation_evidence_retention(250, interval '1 hour');
select ok((select evidence_retention_claim_id is null from public.content_moderation_events
  where client_content_id = :'within'), 'cleanup cannot claim evidence just before the mandatory floor');
select ok((select evidence_retention_claim_id is not null from public.content_moderation_events
  where id = :'expired'), 'optional cleanup can claim approved evidence after the floor');
select ok((select evidence_retention_claim_id is null from public.content_moderation_events
  where id = :'unreliable'), 'an unknown legacy decision time does not establish eligibility for normal cleanup');
update public.content_moderation_events set evidence_redacted_at = clock_timestamp(), storage_path = null
where id = :'expired';
select is(private.chat_image_recovery_state(:'sender', :'recipient',
  array['legacy-expired:da110200-0000-4000-8000-000000000001'], null),
  'TERMINALLY_REJECTED', 'optional redaction leaves the exact expired denial authoritative');

delete from auth.users where id = :'recipient';
select ok((select target_user_id is null from public.content_moderation_events where id = :'auto_id'),
  'target erasure can anonymize the recipient binding through the foreign key');
delete from auth.users where id = :'sender';
select is((select count(*) from private.chat_image_terminal_decisions where event_id in (:'manual_id', :'auto_id')),
  0::bigint, 'actor erasure cascades to the evidence and private decision clocks');

select * from finish();
rollback;
