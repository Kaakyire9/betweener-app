-- Fence legacy Chat at the database transport boundary. Recovered clients use
-- owner/session/generation-scoped recovery RPCs and an explicit receipt path.
begin;

create function private.chat_dr2_require_ordinary()
returns void
language plpgsql stable security definer
set search_path = pg_catalog
as $$
begin
  if private.chat_dr2_ordinary_open() is not true then
    raise exception 'CHAT_CLIENT_UPGRADE_REQUIRED' using errcode = 'PT426',
      hint = 'Upgrade Betweener and reopen Chat to verify recovery.';
  end if;
end;
$$;

revoke all on function private.chat_dr2_require_ordinary() from public, anon, authenticated, service_role;
grant execute on function private.chat_dr2_require_ordinary(), private.chat_dr2_ordinary_open(),
  private.chat_dr2_assert_ordinary_write() to postgres;

-- Restrictive policies cannot be bypassed by permissive policies added for
-- particular operations or buckets. Existing participant RLS remains active.
do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'messages', 'message_edits', 'message_reactions', 'message_hides', 'message_pins', 'message_views',
    'message_attachments', 'message_attachment_secrets', 'chat_conversation_summaries',
    'chat_prefs', 'chat_typing_state', 'system_messages'
  ] loop
    if not exists (select 1 from pg_catalog.pg_class where oid = to_regclass('public.' || v_table) and relrowsecurity) then
      raise exception 'DR2 Chat relation requires existing RLS: %', v_table;
    end if;
    execute format('create policy chat_dr2_legacy_route_hold on public.%I as restrictive for all to anon, authenticated
      using ((select private.chat_dr2_ordinary_open())) with check ((select private.chat_dr2_ordinary_open()))', v_table);
  end loop;
end;
$$;

-- The mixed-purpose report table can carry a copied Chat message body.
-- Keep generic safety reports available and hide Chat-bearing evidence.
create policy chat_dr2_legacy_chat_evidence_hold on public.reports as restrictive for all to anon, authenticated
using ((select private.chat_dr2_ordinary_open()) or (
  evidence_message_id is null and evidence_message_text is null and evidence_message_sender_id is null
  and coalesce(evidence->>'source', '') <> 'chat_message'
))
with check ((select private.chat_dr2_ordinary_open()) or (
  evidence_message_id is null and evidence_message_text is null and evidence_message_sender_id is null
  and coalesce(evidence->>'source', '') <> 'chat_message'
));

create policy chat_dr2_private_chat_storage_hold on storage.objects as restrictive for all to anon, authenticated
using ((select private.chat_dr2_ordinary_open()) or bucket_id not in (
  'chat-media', 'voice-messages', 'chat-attachment-staging-v1-2', 'view-once-moderation'
))
with check ((select private.chat_dr2_ordinary_open()) or bucket_id not in (
  'chat-media', 'voice-messages', 'chat-attachment-staging-v1-2', 'view-once-moderation'
));

create policy chat_dr2_legacy_chat_topic_hold on realtime.messages as restrictive for all to anon, authenticated
using ((select private.chat_dr2_ordinary_open()) or (
  coalesce(topic, '') !~ '(^|:)user:[^:]+:chat$' and coalesce((select realtime.topic()), '') !~ '(^|:)user:[^:]+:chat$'
))
with check ((select private.chat_dr2_ordinary_open()) or (
  coalesce(topic, '') !~ '(^|:)user:[^:]+:chat$' and coalesce((select realtime.topic()), '') !~ '(^|:)user:[^:]+:chat$'
));

-- Protect actual writes made by old SECURITY DEFINER and service-role routes.
-- The least-privileged canonical writer is the only restored write exception.
-- Trigger callers need no USAGE on the private schema.
create function public.chat_dr2_require_legacy_write_trigger()
returns void language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if pg_trigger_depth() < 1 then
    raise exception 'CHAT_DR2_TRIGGER_CONTEXT_REQUIRED' using errcode = '42501';
  end if;
  perform private.chat_dr2_assert_ordinary_write();
end;
$$;

revoke all on function public.chat_dr2_require_legacy_write_trigger() from public, anon, authenticated, service_role;
grant execute on function public.chat_dr2_require_legacy_write_trigger() to anon, authenticated, service_role,
  supabase_storage_admin, postgres;

create function private.chat_dr2_fence_legacy_write()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_relid = 'public.messages'::regclass and tg_op = 'UPDATE' and current_user = 'chat_receipt_writer'
    and (to_jsonb(new) - array['recipient_delivered_at','recipient_read_at','is_read','read_at'])
      is not distinct from (to_jsonb(old) - array['recipient_delivered_at','recipient_read_at','is_read','read_at']) then
    return new;
  end if;
  perform public.chat_dr2_require_legacy_write_trigger();
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

revoke all on function private.chat_dr2_fence_legacy_write() from public, anon, authenticated, service_role;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'messages','message_edits','message_reactions','message_hides','message_pins','message_views',
    'message_attachments','message_attachment_secrets','chat_prefs','chat_typing_state',
    'approved_chat_media_objects','chat_attachment_cancellations','chat_attachment_cleanup_queue',
    'chat_attachment_finalization_keys','chat_media_album_item_cancellations','chat_image_moderation_receipts',
    'view_once_moderation_receipts'
  ] loop
    execute format('create trigger chat_a_dr2_fence_write before insert or update or delete on public.%I
      for each row execute function private.chat_dr2_fence_legacy_write()', v_table);
  end loop;
end;
$$;

-- The original protected writers remain the sole implementations. Move the
-- legacy functions out of the API schema, retaining their ACL/owner semantics
-- for internal callers. Public wrappers never confer permission to a legacy
-- client in a restored generation.
do $receipt_move$
declare
  v_writer oid := 'chat_receipt_writer'::regrole;
  v_executor text := current_user;
  v_prior_role text := current_setting('role');
  v_function oid := to_regprocedure('public.rpc_ack_chat_receipts(uuid,uuid[],boolean)');
begin
  if v_function is null or not exists (
    select 1 from pg_catalog.pg_proc where oid = v_function and proowner = v_writer
  ) then
    raise exception 'CHAT_DR2_RECEIPT_OWNER_UNEXPECTED';
  end if;
  -- Use a newly created transaction-local identity rather than grant and
  -- revoke privileges on existing roles. Concurrent grants to those roles
  -- must never be removed by this migration. A collision or any failure
  -- aborts the migration; CREATE ROLE and its grants roll back with it.
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'bmre_dr2_receipt_move_v1') then
    raise exception 'CHAT_DR2_RECEIPT_MOVE_ROLE_EXISTS';
  end if;
  execute 'create role bmre_dr2_receipt_move_v1 nologin inherit';
  execute 'grant chat_receipt_writer to bmre_dr2_receipt_move_v1 with inherit true, set true';
  execute format('grant bmre_dr2_receipt_move_v1 to %I with inherit false, set true', v_executor);
  execute 'grant create on schema private to bmre_dr2_receipt_move_v1';
  execute 'set local role bmre_dr2_receipt_move_v1';
  execute 'alter function public.rpc_ack_chat_receipts(uuid,uuid[],boolean) set schema private';
  if v_prior_role = 'none' then
    execute 'set local role none';
  else
    execute format('set local role %I', v_prior_role);
  end if;
  execute 'revoke create on schema private from bmre_dr2_receipt_move_v1';
  execute 'revoke chat_receipt_writer from bmre_dr2_receipt_move_v1';
  execute format('revoke bmre_dr2_receipt_move_v1 from %I', v_executor);
  execute 'drop role bmre_dr2_receipt_move_v1';
end;
$receipt_move$;
revoke all on function private.rpc_ack_chat_receipts(uuid,uuid[],boolean) from public, anon, authenticated, service_role;

alter function public.rpc_chat_record_private_seen(uuid,uuid[]) set schema private;
revoke all on function private.rpc_chat_record_private_seen(uuid,uuid[]) from public, anon, authenticated, service_role;
grant execute on function private.rpc_ack_chat_receipts(uuid,uuid[],boolean),
  private.rpc_chat_record_private_seen(uuid,uuid[]) to postgres;

create function public.rpc_ack_chat_receipts(p_peer_user_id uuid,p_message_ids uuid[],p_read boolean default false)
returns integer language plpgsql security definer set search_path = pg_catalog
as $$
begin
  perform private.chat_dr2_assert_ordinary_write();
  return private.rpc_ack_chat_receipts(p_peer_user_id,p_message_ids,p_read);
end;
$$;

create function public.rpc_chat_record_private_seen(p_peer_user_id uuid,p_message_ids uuid[])
returns integer language plpgsql security definer set search_path = pg_catalog
as $$
begin
  perform private.chat_dr2_assert_ordinary_write();
  return private.rpc_chat_record_private_seen(p_peer_user_id,p_message_ids);
end;
$$;

create function public.rpc_chat_recovered_ack_receipts(
  p_generation_id uuid,p_target_id uuid,p_permit uuid,p_peer_user_id uuid,p_message_ids uuid[],p_read boolean default false
)
returns integer language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_owner uuid := auth.uid();
begin
  perform private.chat_recovery_check_promoted_session(p_generation_id,p_target_id,p_permit);
  perform private.chat_dr2_assert_recovery_write(p_generation_id,p_target_id);
  perform private.chat_recovery_check_promoted_session(p_generation_id,p_target_id,p_permit);
  if private.chat_dr1_peer_visible(v_owner,p_peer_user_id) is not true then
    raise exception 'CHAT_RECOVERY_VISIBILITY_CHANGED' using errcode = '42501';
  end if;
  return private.rpc_ack_chat_receipts(p_peer_user_id,p_message_ids,p_read);
end;
$$;

create function public.rpc_chat_recovered_record_private_seen(
  p_generation_id uuid,p_target_id uuid,p_permit uuid,p_peer_user_id uuid,p_message_ids uuid[]
)
returns integer language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_owner uuid := auth.uid();
begin
  perform private.chat_recovery_check_promoted_session(p_generation_id,p_target_id,p_permit);
  perform private.chat_dr2_assert_recovery_write(p_generation_id,p_target_id);
  perform private.chat_recovery_check_promoted_session(p_generation_id,p_target_id,p_permit);
  if private.chat_dr1_peer_visible(v_owner,p_peer_user_id) is not true then
    raise exception 'CHAT_RECOVERY_VISIBILITY_CHANGED' using errcode = '42501';
  end if;
  return private.rpc_chat_record_private_seen(p_peer_user_id,p_message_ids);
end;
$$;

revoke all on function public.rpc_ack_chat_receipts(uuid,uuid[],boolean), public.rpc_chat_record_private_seen(uuid,uuid[]),
  public.rpc_chat_recovered_ack_receipts(uuid,uuid,uuid,uuid,uuid[],boolean),
  public.rpc_chat_recovered_record_private_seen(uuid,uuid,uuid,uuid,uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.rpc_ack_chat_receipts(uuid,uuid[],boolean), public.rpc_chat_record_private_seen(uuid,uuid[]),
  public.rpc_chat_recovered_ack_receipts(uuid,uuid,uuid,uuid,uuid[],boolean),
  public.rpc_chat_recovered_record_private_seen(uuid,uuid,uuid,uuid,uuid[]) to authenticated;

-- Retain the old summary return shape without copying its select list. The
-- original body and privileges stay in a schema unavailable to old callers.
do $$
declare
  v_oid oid := 'public.rpc_get_chat_conversation_summaries(integer,integer)'::regprocedure;
  v_arguments text := pg_get_function_arguments(v_oid);
  v_result text := pg_get_function_result(v_oid);
begin
  alter function public.rpc_get_chat_conversation_summaries(integer,integer) set schema private;
  revoke all on function private.rpc_get_chat_conversation_summaries(integer,integer) from public, anon, authenticated, service_role;
  grant execute on function private.rpc_get_chat_conversation_summaries(integer,integer) to postgres;
  execute format($ddl$create function public.rpc_get_chat_conversation_summaries(%s)
    returns %s language plpgsql stable security definer set search_path = pg_catalog
    as $guarded$ begin
      perform private.chat_dr2_require_ordinary();
      return query select * from private.rpc_get_chat_conversation_summaries($1,$2);
    end; $guarded$ $ddl$, v_arguments, v_result);
end;
$$;

revoke all on function public.rpc_get_chat_conversation_summaries(integer,integer) from public, anon, authenticated, service_role;
grant execute on function public.rpc_get_chat_conversation_summaries(integer,integer) to authenticated, service_role;

-- Prepend the transport guard to this exact inventory of existing PL/pgSQL
-- endpoints. This preserves their named arguments, owner, ACL, search path,
-- volatility, and participant/moderation checks. Missing or incompatible
-- critical contracts abort the migration rather than leaving a partial gate.
do $$
declare
  v_name text;
  v_proc record;
  v_body text;
  v_definition text;
  v_at integer;
begin
  foreach v_name in array array[
    'edit_message','rpc_delete_chat_message_for_everyone','rpc_mark_chat_thread_read','rpc_mark_message_read',
    'rpc_mark_messages_read','rpc_acknowledge_messages_delivered','rpc_debug_message_delivery_receipt',
    'rpc_set_chat_typing_state','rpc_chat_private_seen','rpc_chat_private_unread','rpc_send_date_plan','rpc_submit_report',
    'rpc_claim_view_once_attachment','rpc_prepare_view_once_attachment','rpc_complete_view_once_attachment',
    'rpc_service_send_moderated_private_message','rpc_service_edit_moderated_private_message',
    'rpc_service_send_provider_expression',
    'rpc_finalize_chat_attachment','rpc_finalize_chat_attachment_v3','rpc_finalize_chat_attachment_batch',
    'rpc_finalize_chat_attachment_batch_v3','rpc_finalize_chat_attachment_batch_v4','rpc_finalize_chat_media_album_v4',
    'rpc_append_chat_album_attachment','rpc_cancel_chat_attachment_batch','rpc_cancel_chat_media_album_item',
    'rpc_claim_chat_attachment_finalization','rpc_abandon_stale_chat_attachment_finalizations',
    'rpc_service_get_chat_image_recovery_state','rpc_service_register_approved_chat_media',
    'rpc_schedule_orphaned_chat_attachments','rpc_claim_chat_attachment_cleanup','rpc_fail_chat_attachment_cleanup',
    'rpc_service_list_stale_view_once_moderation_objects','rpc_service_purge_expired_chat_image_moderation_receipts',
    'invoke_chat_attachment_retention_worker'
  ] loop
    if not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = v_name) then
      raise exception 'DR2 Chat routine missing: %', v_name;
    end if;
    for v_proc in select proc.oid, proc.prosrc, proc.provolatile, proc.prosecdef, lang.lanname
      from pg_proc proc join pg_language lang on lang.oid = proc.prolang
      where proc.pronamespace = 'public'::regnamespace and proc.proname = v_name
    loop
      v_body := regexp_replace(v_proc.prosrc, '(^[[:blank:]]*begin)[[:blank:]]*$',
        E'\\1\n  ' || case when v_name = 'rpc_submit_report' then
          'if p_evidence_message_id is not null then perform private.chat_dr2_assert_ordinary_write(); end if;'
        when v_proc.provolatile = 'v' then 'perform private.chat_dr2_assert_ordinary_write();'
        else 'perform private.chat_dr2_require_ordinary();' end, 'in');
      if v_proc.lanname <> 'plpgsql' or not v_proc.prosecdef or v_body = v_proc.prosrc then
        raise exception 'DR2 unsupported legacy Chat routine body: %', v_proc.oid::regprocedure;
      end if;
      v_definition := pg_get_functiondef(v_proc.oid);
      v_at := strpos(v_definition,v_proc.prosrc);
      if v_at <= 0 then raise exception 'DR2 Chat routine body not found: %', v_proc.oid::regprocedure; end if;
      execute overlay(v_definition placing v_body from v_at for length(v_proc.prosrc));
    end loop;
  end loop;
end;
$$;

-- Topic authorization is not sufficient for already authorized subscriptions.
-- Contain raw emission and detach Change Data Capture for the protected tables
-- after an operator fences target ingress. Never remove Live/Connect tables.
do $$
declare
  v_proc record;
  v_body text;
  v_definition text;
  v_at integer;
begin
  for v_proc in select oid, prosrc, proname from pg_proc where oid in (
    'public.broadcast_user_chat_change_v1()'::regprocedure,
    'public.notify_message_push()'::regprocedure, 'public.notify_message_reaction_push()'::regprocedure,
    'public.notify_system_message_push()'::regprocedure
  ) loop
    v_body := regexp_replace(v_proc.prosrc, '(^[[:blank:]]*begin)[[:blank:]]*$',
      E'\\1\n  if private.chat_dr2_ordinary_open() is not true' ||
      case when v_proc.proname = 'notify_system_message_push'
        then ' and new.peer_user_id is not null and new.event_type <> ''admin_queue_item''' else '' end ||
      ' then return ' ||
      case when v_proc.proname = 'broadcast_user_chat_change_v1' then 'null' else 'new' end || '; end if;', 'in');
    v_definition := pg_get_functiondef(v_proc.oid);
    v_at := strpos(v_definition,v_proc.prosrc);
    if v_body = v_proc.prosrc or v_at <= 0 then raise exception 'DR2 Chat trigger not guardable: %', v_proc.oid::regprocedure; end if;
    execute overlay(v_definition placing v_body from v_at for length(v_proc.prosrc));
  end loop;
end;
$$;

create function private.chat_dr2_retired_chat_push(p_event_id uuid)
returns boolean language sql stable security definer set search_path = pg_catalog
as $$
  select private.chat_dr2_ordinary_open() is not true and exists (
    select 1 from private.push_notification_events event where event.id = p_event_id and (
      event.event_type in ('message', 'message_reaction') or
      (event.event_type = 'system_message' and coalesce(event.data->>'event_type', '') <> 'admin_queue_item' and
        (nullif(event.data->>'peer_user_id', '') is not null or event.data->>'event_type' in (
          'request_accepted','request_expired','date_plan_accepted','date_plan_declined','date_plan_cancelled',
          'date_plan_concierge_requested'
        )))
    )
  );
$$;

revoke all on function private.chat_dr2_retired_chat_push(uuid) from public, anon, authenticated, service_role;
grant execute on function private.chat_dr2_retired_chat_push(uuid) to postgres;

-- Existing shared push workers may continue unrelated events. Chat queued
-- events stop both before SQL dispatch and before a service worker claim.
do $$
declare
  v_proc record;
  v_body text;
  v_definition text;
  v_at integer;
begin
  for v_proc in select oid,prosrc,proname from pg_proc where oid in (
    'private.dispatch_push_notification_event_v1(uuid)'::regprocedure,
    'public.rpc_service_claim_push_notification_event_v1(uuid)'::regprocedure
  ) loop
    v_body := regexp_replace(v_proc.prosrc, '(^[[:blank:]]*begin)[[:blank:]]*$',
      E'\\1\n  if private.chat_dr2_retired_chat_push(p_event_id) then return ' ||
      case when v_proc.proname = 'dispatch_push_notification_event_v1' then 'false'
        else 'jsonb_build_object(''claimStatus'', ''not_authorized'')' end || '; end if;', 'in');
    v_definition := pg_get_functiondef(v_proc.oid);
    v_at := strpos(v_definition,v_proc.prosrc);
    if v_body = v_proc.prosrc or v_at <= 0 then raise exception 'DR2 Chat worker not guardable: %', v_proc.oid::regprocedure; end if;
    execute overlay(v_definition placing v_body from v_at for length(v_proc.prosrc));
  end loop;
end;
$$;

create function private.chat_dr2_realtime_isolated()
returns boolean language sql stable security definer set search_path = pg_catalog
as $$
  select not exists (
    select 1 from pg_publication_tables
    where schemaname = 'public' and tablename in ('messages','message_edits','message_reactions',
      'message_hides','message_pins','message_views','message_attachments','message_attachment_secrets',
      'chat_conversation_summaries','chat_prefs','chat_typing_state','system_messages')
  );
$$;

create function private.chat_dr2_isolate_realtime()
returns void language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_table record;
begin
  if private.chat_dr2_ordinary_open() is true then
    raise exception 'CHAT_DR2_TARGET_NOT_FENCED' using errcode = '55000';
  end if;
  for v_table in select schemaname,tablename from pg_publication_tables where pubname = 'supabase_realtime'
    and schemaname = 'public' and tablename in ('messages','message_edits','message_reactions','message_hides',
      'message_pins','message_views','message_attachments','message_attachment_secrets','chat_conversation_summaries',
      'chat_prefs','chat_typing_state','system_messages')
  loop
    execute format('alter publication supabase_realtime drop table %I.%I',v_table.schemaname,v_table.tablename);
  end loop;
  if private.chat_dr2_realtime_isolated() is not true then
    raise exception 'CHAT_DR2_UNISOLATED_PUBLICATION' using errcode = '55000';
  end if;
end;
$$;

revoke all on function private.chat_dr2_realtime_isolated(), private.chat_dr2_isolate_realtime()
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;
grant execute on function private.chat_dr2_realtime_isolated(), private.chat_dr2_isolate_realtime() to chat_recovery_operator;

-- Service role intentionally bypasses RLS. Isolate direct reads of these
-- Chat-owned relations only on the explicitly fenced recovery target.
create function private.chat_dr2_service_read_relations()
returns text[] language sql immutable set search_path = pg_catalog
as $$
  select array['messages','message_edits','message_reactions','message_hides','message_pins','message_views',
    'message_attachments','message_attachment_secrets','chat_conversation_summaries','chat_prefs','chat_typing_state',
    'system_messages','approved_chat_media_objects','chat_attachment_cancellations','chat_attachment_cleanup_queue',
    'chat_attachment_finalization_keys','chat_media_album_item_cancellations','chat_image_moderation_receipts',
    'view_once_moderation_receipts'];
$$;

create function private.chat_dr2_service_reads_isolated()
returns boolean language sql stable security definer set search_path = pg_catalog
as $$
  select not exists (
    select 1 from unnest(private.chat_dr2_service_read_relations()) relation(name)
    cross join lateral (select to_regclass('public.' || relation.name) as qualified) entry
    where entry.qualified is null or has_any_column_privilege('service_role', entry.qualified, 'SELECT')
  );
$$;

create function private.chat_dr2_isolate_service_reads(p_operation_id uuid)
returns void language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_table text;
  v_columns text;
  v_was_isolated boolean := false;
begin
  perform private.chat_dr2_lock_recovery();
  if not exists (
    select 1 from private.chat_dr2_head head join private.chat_dr2_operations operation
      on operation.operation_id = head.operation_id
    where head.singleton and head.operation_id = p_operation_id and operation.phase in ('fenced','sealed','held')
      and operation.system_identifier = (select system_identifier::text from pg_control_system())
  ) then
    raise exception 'CHAT_DR2_TARGET_NOT_FENCED' using errcode = '55000';
  end if;
  v_was_isolated := private.chat_dr2_service_reads_isolated();
  if v_was_isolated then return; end if;
  foreach v_table in array private.chat_dr2_service_read_relations() loop
    execute format('revoke select on table public.%I from public, service_role',v_table);
    select string_agg(quote_ident(attname), ',' order by attnum) into v_columns from pg_attribute
      where attrelid = to_regclass('public.' || v_table) and attnum > 0 and not attisdropped;
    if v_columns is null then raise exception 'DR2 missing service read relation: %', v_table; end if;
    execute format('revoke select (%s) on table public.%I from public, service_role',v_columns,v_table);
  end loop;
  if not private.chat_dr2_service_reads_isolated() then
    raise exception 'CHAT_DR2_UNISOLATED_SERVICE_READS' using errcode = '55000';
  end if;
  insert into private.chat_dr2_audit(operation_id, action, evidence) values (p_operation_id, 'service_reads_isolated',
    jsonb_build_object('relations',private.chat_dr2_service_read_relations()));
end;
$$;

revoke all on function private.chat_dr2_service_read_relations(), private.chat_dr2_service_reads_isolated(),
  private.chat_dr2_isolate_service_reads(uuid)
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;
grant execute on function private.chat_dr2_service_reads_isolated(), private.chat_dr2_isolate_service_reads(uuid)
  to chat_recovery_operator;

commit;
