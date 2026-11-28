-- This fixture only runs in the disposable, socket-only schema clone.
do $$ begin
  if current_database() <> 'chat_m12_fixture' or inet_server_addr() is not null
    or current_setting('listen_addresses') <> '' then
    raise exception 'Synthetic fixture requires an isolated test database';
  end if;
end $$;

begin;
insert into auth.sessions(id, user_id, created_at, updated_at, not_after)
values ('d2200000-0000-4000-8000-000000000001', 'e0110000-0000-4000-8000-000000000028', now(), now(), now() + interval '1 hour');
set local role authenticated;
set local request.jwt.claim.sub = 'e0110000-0000-4000-8000-000000000028';
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claims = '{"sub":"e0110000-0000-4000-8000-000000000028","role":"authenticated","session_id":"d2200000-0000-4000-8000-000000000001"}';
do $$
declare generation jsonb; preference jsonb; updated jsonb; outcome jsonb; message_id uuid;
begin
  generation := public.rpc_chat_recovery_generation();
  if generation->>'state' <> 'normal' then raise exception 'Normal generation not admitted'; end if;
  perform public.rpc_chat_mutation_page();
  select id into strict message_id from public.messages where client_message_id = 'm16-historical-receipts';
  perform public.rpc_set_chat_read_receipt_preference(false);
  preference := public.rpc_get_chat_read_preference_snapshot();
  outcome := public.rpc_ack_chat_read_if_preference_unchanged(
    'e0110000-0000-4000-8000-000000000027', array[message_id], preference->>'revision',
    (generation->>'generationId')::uuid, (generation->>'targetId')::uuid);
  if outcome->>'kind' <> 'privacy_suppressed' then raise exception 'Opt-out was not respected'; end if;
  perform public.rpc_mark_message_read(message_id);
  perform public.rpc_chat_private_unread_snapshot(
    array['e0110000-0000-4000-8000-000000000027'::uuid],
    (generation->>'generationId')::uuid, (generation->>'targetId')::uuid);
  updated := public.rpc_set_chat_read_preference_if_revision(true, preference->>'revision',
    (generation->>'generationId')::uuid, (generation->>'targetId')::uuid);
  if updated->>'kind' <> 'applied' then raise exception 'Versioned opt-in failed'; end if;
  outcome := public.rpc_ack_chat_read_if_preference_unchanged(
    'e0110000-0000-4000-8000-000000000027', array[message_id], preference->>'revision',
    (generation->>'generationId')::uuid, (generation->>'targetId')::uuid);
  if outcome->>'kind' <> 'withheld' then raise exception 'Prior read revision accepted'; end if;
end $$;
rollback;

-- A distinct operator fences the fresh synthetic generation. This proves the
-- normal admission/read and unread paths hold; it does not promote recovery.
begin;
create role bmre_synthetic_operator nologin;
grant chat_recovery_operator to bmre_synthetic_operator;
create temporary table bmre_fence_arguments as
select generation_id, target_id, (select system_identifier::text from pg_control_system()) as system_id,
  (select count(*) from private.chat_mutation_events) as event_count,
  coalesce((select max(event_id) from private.chat_mutation_events), 0) as max_id
from private.chat_feed_generations where segment = 1;
grant select on bmre_fence_arguments to bmre_synthetic_operator;
set session authorization bmre_synthetic_operator;
select private.chat_dr2_fence('d2200000-0000-4000-8000-000000000002', generation_id, target_id,
  'd2200000-0000-4000-8000-000000000003', 'd2200000-0000-4000-8000-000000000004',
  system_id, repeat('a',64), event_count, max_id) from bmre_fence_arguments;
reset session authorization;
set local role authenticated;
set local request.jwt.claim.sub = 'e0110000-0000-4000-8000-000000000028';
set local request.jwt.claim.role = 'authenticated';
set local request.jwt.claims = '{"sub":"e0110000-0000-4000-8000-000000000028","role":"authenticated"}';
do $$ declare held boolean := false;
begin
  if public.rpc_chat_recovery_generation()->>'state' <> 'hold' then
    raise exception 'Fenced generation unexpectedly admitted';
  end if;
  begin
    perform public.rpc_chat_mutation_page();
  exception when sqlstate 'PT426' then held := true; end;
  if not held then raise exception 'Fenced feed unexpectedly admitted'; end if;
  held := false;
  begin
    perform public.rpc_chat_private_unread_snapshot(
      array['e0110000-0000-4000-8000-000000000027'::uuid],
      'd2200000-0000-4000-8000-000000000003', 'd2200000-0000-4000-8000-000000000004');
  exception when sqlstate 'PT426' then held := true; end;
  if not held then raise exception 'Fenced unread unexpectedly admitted'; end if;
end $$;
rollback;
