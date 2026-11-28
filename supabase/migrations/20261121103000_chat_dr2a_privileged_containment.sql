-- Contain the application-owned shared SQL and storage metadata paths.
begin;

create function private.chat_dr2a_profile_quarantine_path(p_path text)
returns boolean language sql immutable set search_path = pg_catalog
as $$
  select coalesce(p_path ~ '^((child-safety-hold|legacy-profile-remediation)/)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$', false);
$$;

create function private.chat_dr2a_chat_moderation(p_type text, p_bucket text, p_path text)
returns boolean language sql immutable security definer set search_path = pg_catalog
as $$
  select p_type is distinct from 'profile_image'
    or coalesce(p_bucket in ('chat-media','voice-messages','chat-attachment-staging-v1-2','view-once-moderation'), false)
    or (p_bucket is not distinct from 'moderation-quarantine' and not private.chat_dr2a_profile_quarantine_path(p_path));
$$;

create function private.chat_dr2a_report_has_chat_evidence(p_report public.reports)
returns boolean language sql immutable set search_path = pg_catalog
as $$
  select p_report.evidence_message_id is not null or p_report.evidence_message_text is not null
    or p_report.evidence_message_sender_id is not null or p_report.evidence_message_type is not null
    or p_report.evidence_message_created_at is not null
    or coalesce(p_report.evidence->>'source', '') = 'chat_message';
$$;

create function private.chat_dr2a_quarantine_chat_object(p_path text)
returns boolean language sql stable security definer set search_path = pg_catalog
as $$
  select not private.chat_dr2a_profile_quarantine_path(p_path) or exists (
    select 1 from public.content_moderation_events event
    where event.storage_bucket = 'moderation-quarantine' and event.storage_path = p_path
      and private.chat_dr2a_chat_moderation(event.content_type,event.storage_bucket,event.storage_path)
  );
$$;

revoke all on function private.chat_dr2a_profile_quarantine_path(text),
  private.chat_dr2a_chat_moderation(text,text,text), private.chat_dr2a_report_has_chat_evidence(public.reports),
  private.chat_dr2a_quarantine_chat_object(text)
from public, anon, authenticated, service_role;
grant execute on function private.chat_dr2a_quarantine_chat_object(text),
  private.chat_dr2a_report_has_chat_evidence(public.reports) to anon, authenticated;

-- The current, validated recovery broker needs the original participant and
-- immutable attachment predicate. Keep it private and retain the public OID
-- so existing Storage policies continue to invoke the now guarded helper.
do $$
declare
  v_proc regprocedure := 'public.can_access_chat_storage_object(text,text,uuid)'::regprocedure;
  v_old text := pg_get_functiondef(v_proc);
  v_prefix text := 'CREATE OR REPLACE FUNCTION public.can_access_chat_storage_object(';
  v_recovered regprocedure := 'public.rpc_chat_recovered_media(uuid,uuid,uuid,uuid,uuid)'::regprocedure;
  v_definition text := pg_get_functiondef(v_recovered);
  v_lookup text := 'public.can_access_chat_storage_object(attachment.bucket_id, attachment.storage_path, v_owner)';
begin
  if not starts_with(v_old, v_prefix) or strpos(v_definition, v_lookup) = 0 then
    raise exception 'DR2A media authority contract changed';
  end if;
  execute replace(v_old, v_prefix, 'CREATE FUNCTION private.chat_dr2a_can_access_chat_storage_object(');
  execute replace(v_definition, v_lookup,
    'private.chat_dr2a_can_access_chat_storage_object(attachment.bucket_id, attachment.storage_path, v_owner)');
end;
$$;

revoke all on function private.chat_dr2a_can_access_chat_storage_object(text,text,uuid)
from public, anon, authenticated, service_role;

do $$
declare
  v_owner text;
begin
  for v_owner in select distinct pg_get_userbyid(proowner) from pg_proc where oid in (
    'public.can_access_chat_storage_object(text,text,uuid)'::regprocedure,
    'public.rpc_chat_recovered_media(uuid,uuid,uuid,uuid,uuid)'::regprocedure
  ) loop
    if v_owner not in ('postgres','supabase_admin','supabase_storage_admin') then
      raise exception 'DR2A unrecognized media authority owner: %', v_owner;
    end if;
    execute format('grant execute on function private.chat_dr2a_can_access_chat_storage_object(text,text,uuid) to %I', v_owner);
  end loop;
end;
$$;

create or replace function public.can_access_chat_storage_object(
  p_bucket_id text, p_object_name text, p_user_id uuid default auth.uid()
)
returns boolean language plpgsql stable security definer set search_path = pg_catalog set row_security = off
as $$
begin
  if private.chat_dr2_ordinary_open() is not true then return false; end if;
  return private.chat_dr2a_can_access_chat_storage_object(p_bucket_id, p_object_name, p_user_id);
end;
$$;

create or replace function public.can_stage_chat_storage_object(p_bucket_id text, p_object_name text, p_sender_id uuid)
returns boolean language plpgsql stable security definer set search_path = pg_catalog
as $$
declare
  v_folders text[] := storage.foldername(p_object_name);
begin
  if private.chat_dr2_ordinary_open() is not true or p_sender_id is null or p_sender_id is distinct from auth.uid()
     or p_bucket_id is null or p_bucket_id not in ('chat-media','voice-messages','chat-attachment-staging-v1-2','view-once-moderation')
     or v_folders[1] is distinct from p_sender_id::text or v_folders[2] is null
     or v_folders[2] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return public.can_users_chat(p_sender_id, v_folders[2]::uuid);
end;
$$;

alter policy chat_dr2_legacy_chat_evidence_hold on public.reports
  using ((select private.chat_dr2_ordinary_open()) or not private.chat_dr2a_report_has_chat_evidence(reports))
  with check ((select private.chat_dr2_ordinary_open()) or not private.chat_dr2a_report_has_chat_evidence(reports));

create policy chat_dr2a_quarantined_chat_storage_hold on storage.objects as restrictive for all to anon, authenticated
  using ((select private.chat_dr2_ordinary_open()) or bucket_id <> 'moderation-quarantine'
    or not private.chat_dr2a_quarantine_chat_object(name))
  with check ((select private.chat_dr2_ordinary_open()) or bucket_id <> 'moderation-quarantine'
    or not private.chat_dr2a_quarantine_chat_object(name));

-- Service credentials bypass RLS. Application-owned metadata is fenced here.
-- Managed Storage writes are fenced at the supported API boundary by the
-- staging maintenance admission ledger and its Edge wrapper.
create function private.chat_dr2a_fence_mixed_write()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_chat boolean := false;
begin
  if tg_relid = 'public.content_moderation_events'::regclass then
    v_chat := (tg_op <> 'DELETE' and private.chat_dr2a_chat_moderation(new.content_type, new.storage_bucket, new.storage_path))
      or (tg_op <> 'INSERT' and private.chat_dr2a_chat_moderation(old.content_type, old.storage_bucket, old.storage_path));
  elsif tg_relid = 'public.reports'::regclass then
    v_chat := (tg_op <> 'DELETE' and private.chat_dr2a_report_has_chat_evidence(new))
      or (tg_op <> 'INSERT' and private.chat_dr2a_report_has_chat_evidence(old));
  elsif tg_relid = 'public.child_safety_evidence_transitions'::regclass then
    v_chat := exists (
      select 1 from public.content_moderation_events event
      where ((tg_op <> 'DELETE' and event.id = new.event_id) or (tg_op <> 'INSERT' and event.id = old.event_id))
        and private.chat_dr2a_chat_moderation(event.content_type,event.storage_bucket,event.storage_path)
    );
  else
    raise exception 'CHAT_DR2A_UNEXPECTED_TRIGGER_CONTEXT' using errcode = '42501';
  end if;

  if v_chat then perform private.chat_dr2_assert_ordinary_write(); end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

revoke all on function private.chat_dr2a_fence_mixed_write() from public, anon, authenticated, service_role;
create trigger a_chat_dr2a_fence_moderation_write before insert or update or delete on public.content_moderation_events
  for each row execute function private.chat_dr2a_fence_mixed_write();
create trigger a_chat_dr2a_fence_report_write before insert or update or delete on public.reports
  for each row execute function private.chat_dr2a_fence_mixed_write();
create trigger a_chat_dr2a_fence_safety_transition before insert or update or delete on public.child_safety_evidence_transitions
  for each row execute function private.chat_dr2a_fence_mixed_write();
-- Inherit the audited target-only ACL retirement, including column grants.
-- Healthy deployments keep their existing direct ACLs until the explicit fence.
create or replace function private.chat_dr2_service_read_relations()
returns text[] language sql immutable set search_path = pg_catalog
as $$
  select array['messages','message_edits','message_reactions','message_hides','message_pins','message_views',
    'message_attachments','message_attachment_secrets','chat_conversation_summaries','chat_prefs','chat_typing_state',
    'system_messages','approved_chat_media_objects','chat_attachment_cancellations','chat_attachment_cleanup_queue',
    'chat_attachment_finalization_keys','chat_media_album_item_cancellations','chat_image_moderation_receipts',
    'view_once_moderation_receipts','reports','content_moderation_events','child_safety_evidence_transitions'];
$$;

-- The evidence signing route authenticates the admin at the Edge and repeats
-- their current capability here before fetching even a storage locator.
create function public.rpc_service_chat_dr2a_moderation_evidence(p_event_id uuid, p_reviewer_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog
as $$
declare
  v_event public.content_moderation_events;
begin
  if auth.role() is distinct from 'service_role' or not exists (
    select 1 from public.internal_admins reviewer where reviewer.user_id = p_reviewer_user_id
  ) then
    raise exception 'CHAT_EVIDENCE_REVIEWER_REQUIRED' using errcode = '42501';
  end if;
  select * into v_event from public.content_moderation_events evidence where evidence.id = p_event_id;
  if not found or (
      private.chat_dr2_ordinary_open() is not true and
      private.chat_dr2a_chat_moderation(v_event.content_type, v_event.storage_bucket, v_event.storage_path)
    ) then return null; end if;
  if (v_event.evidence_hold or v_event.legal_hold or v_event.categories && array['known_illegal_media','suspected_child_sexual_content'])
    and public.is_child_safety_reviewer(p_reviewer_user_id) is not true then
    raise exception 'CHILD_SAFETY_REVIEWER_REQUIRED' using errcode = '42501';
  end if;
  return jsonb_build_object('id',v_event.id,'content_type',v_event.content_type,'status',v_event.status,
    'storage_bucket',v_event.storage_bucket,'storage_path',v_event.storage_path,'categories',v_event.categories,
    'evidence_hold',v_event.evidence_hold,'legal_hold',v_event.legal_hold,
    'chat_evidence',private.chat_dr2a_chat_moderation(v_event.content_type,v_event.storage_bucket,v_event.storage_path));
end;
$$;

revoke all on function public.rpc_service_chat_dr2a_moderation_evidence(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.rpc_service_chat_dr2a_moderation_evidence(uuid,uuid) to service_role;

-- Cover the mixed SECURITY DEFINER routes without changing signatures, owners
-- or existing checks. Filter lists before ordering and applying their limits.
do $$
declare
  v_entry record;
  v_definition text;
begin
  for v_entry in select * from (values
    ('public.rpc_admin_get_reports_queue()',
      '  order by', '  where private.chat_dr2_ordinary_open() or not private.chat_dr2a_report_has_chat_evidence(r)' || E'\n  order by'),
    ('public.rpc_admin_get_content_moderation_events(integer)',
      '  order by', '  where private.chat_dr2_ordinary_open() or not private.chat_dr2a_chat_moderation(event_row.content_type, event_row.storage_bucket, event_row.storage_path)' || E'\n  order by'),
    ('public.rpc_admin_preview_account_merge_case(uuid)', '  select *', E'  perform private.chat_dr2_assert_ordinary_write();\n\n  select *'),
    ('public.rpc_admin_execute_account_merge_case(uuid)', '  select *', E'  perform private.chat_dr2_assert_ordinary_write();\n  select *'),
    ('public.rpc_service_record_content_moderation_event(uuid,uuid,text,uuid,text,text,text,text,text[],numeric,text,jsonb,text,text,text,text)',
      '  if nullif(btrim(coalesce(p_client_content_id,',
      E'  if private.chat_dr2a_chat_moderation(p_content_type,p_storage_bucket,p_storage_path) then\n    perform private.chat_dr2_assert_ordinary_write();\n  end if;\n\n  if nullif(btrim(coalesce(p_client_content_id,'),
    ('public.rpc_admin_reverse_content_moderation_event(uuid,text)', '  if v_event.status = ''APPROVED'' then',
      E'  if private.chat_dr2a_chat_moderation(v_event.content_type,v_event.storage_bucket,v_event.storage_path) then\n    perform private.chat_dr2_assert_ordinary_write();\n  end if;\n  if v_event.status = ''APPROVED'' then'),
    ('public.rpc_service_claim_moderation_evidence_retention(integer,interval)',
      '  with candidates as (', E'  perform private.chat_dr2_assert_ordinary_write();\n\n  with candidates as (')
  ) entry(routine, anchor, replacement)
  loop
    v_definition := pg_get_functiondef(v_entry.routine::regprocedure);
    if strpos(v_definition, v_entry.anchor) = 0 then
      raise exception 'DR2A routine contract changed: %', v_entry.routine;
    end if;
    execute overlay(v_definition placing v_entry.replacement from strpos(v_definition,v_entry.anchor) for length(v_entry.anchor));
  end loop;
end;
$$;

create or replace function public.rpc_service_chat_dr2_route_state()
returns jsonb language plpgsql stable security definer set search_path = pg_catalog
as $$
declare
  v_active private.chat_feed_generations := private.chat_feed_active_generation();
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'CHAT_RECOVERY_WORKER_REQUIRED' using errcode = '42501';
  end if;
  return jsonb_build_object('state', case when private.chat_dr2_ordinary_open() then 'normal'
    when private.chat_dr2_recovery_open(v_active.generation_id,v_active.target_id) then 'upgrade_required' else 'hold' end,
    'generationId',v_active.generation_id,'targetId',v_active.target_id);
end;
$$;

-- The worker can reserve an event claimed before the fence. Repeat the Chat
-- gate at the authoritative reservation boundary. Scope the lock to Chat so
-- unrelated canonical push reservations retain their existing flow.
create function private.chat_dr2a_is_chat_push(p_event_id uuid)
returns boolean language sql stable security definer set search_path = pg_catalog
as $$
  select exists (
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

revoke all on function private.chat_dr2a_is_chat_push(uuid) from public, anon, authenticated, service_role;

create or replace function private.chat_dr2_retired_chat_push(p_event_id uuid)
returns boolean language sql stable security definer set search_path = pg_catalog
as $$
  select private.chat_dr2_ordinary_open() is not true and private.chat_dr2a_is_chat_push(p_event_id);
$$;

alter function public.rpc_service_reserve_push_notification_deliveries_v1(uuid,uuid[]) set schema private;
revoke all on function private.rpc_service_reserve_push_notification_deliveries_v1(uuid,uuid[])
from public, anon, authenticated, service_role;

create function public.rpc_service_reserve_push_notification_deliveries_v1(p_event_id uuid, p_token_ids uuid[])
returns table(reserved_token_id uuid)
language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'service_role_required' using errcode = '42501';
  end if;
  if private.chat_dr2a_is_chat_push(p_event_id) then
    perform private.chat_dr2_lock_writable_head();
    if private.chat_dr2_ordinary_open() is not true then return; end if;
  end if;
  return query select origin.reserved_token_id
    from private.rpc_service_reserve_push_notification_deliveries_v1(p_event_id,p_token_ids) origin;
end;
$$;

revoke all on function public.rpc_service_reserve_push_notification_deliveries_v1(uuid,uuid[])
from public, anon, authenticated, service_role;
grant execute on function public.rpc_service_reserve_push_notification_deliveries_v1(uuid,uuid[]) to service_role;

-- Preserve a retired claim for an independent outcome review. A late Edge
-- callback cannot mark a Chat push complete against the restored target.
alter function public.rpc_service_complete_push_notification_event_v1(uuid,boolean,integer,integer,text) set schema private;
revoke all on function private.rpc_service_complete_push_notification_event_v1(uuid,boolean,integer,integer,text)
from public, anon, authenticated, service_role;

create function public.rpc_service_complete_push_notification_event_v1(
  p_event_id uuid, p_succeeded boolean, p_recipient_count integer default 0,
  p_accepted_ticket_count integer default 0, p_outcome text default null
)
returns boolean language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'service_role_required' using errcode = '42501';
  end if;
  if private.chat_dr2a_is_chat_push(p_event_id) then
    perform private.chat_dr2_lock_writable_head();
    if private.chat_dr2_ordinary_open() is not true then return false; end if;
  end if;
  return private.rpc_service_complete_push_notification_event_v1(
    p_event_id,p_succeeded,p_recipient_count,p_accepted_ticket_count,p_outcome);
end;
$$;

revoke all on function public.rpc_service_complete_push_notification_event_v1(uuid,boolean,integer,integer,text)
from public, anon, authenticated, service_role;
grant execute on function public.rpc_service_complete_push_notification_event_v1(uuid,boolean,integer,integer,text) to service_role;

-- Expiry and pruning share the queue with unrelated pushes. Keep existing
-- processing for those rows and preserve retired Chat outcome evidence.
create function private.chat_dr2a_lock_push_evidence()
returns void language plpgsql security definer set search_path = pg_catalog
as $$
begin
  perform private.chat_dr2_lock_writable_head();
end;
$$;

revoke all on function private.chat_dr2a_lock_push_evidence() from public, anon, authenticated, service_role;

do $$
declare
  v_entry record;
  v_definition text;
begin
  for v_entry in select * from (values
    ('private.expire_pending_push_notification_events_v1(integer,uuid)',
      '  with candidates as materialized (', E'  perform private.chat_dr2a_lock_push_evidence();\n\n  with candidates as materialized ('),
    ('private.expire_pending_push_notification_events_v1(integer,uuid)',
      '    where event.status = ''pending''', E'    where not private.chat_dr2_retired_chat_push(event.id)\n      and event.status = ''pending'''),
    ('private.prune_push_notification_events_v1()',
      '  -- Daily fallback', E'  perform private.chat_dr2a_lock_push_evidence();\n\n  -- Daily fallback'),
    ('private.prune_push_notification_events_v1()',
      '  where event.status = ''processing''', E'  where not private.chat_dr2_retired_chat_push(event.id)\n    and event.status = ''processing'''),
    ('private.prune_push_notification_events_v1()',
      '    where event.status in (', E'    where not private.chat_dr2_retired_chat_push(event.id)\n      and event.status in (')
  ) entry(routine, anchor, replacement)
  loop
    v_definition := pg_get_functiondef(v_entry.routine::regprocedure);
    if strpos(v_definition, v_entry.anchor) = 0 then
      raise exception 'DR2A push expiry contract changed: %', v_entry.routine;
    end if;
    execute overlay(v_definition placing v_entry.replacement from strpos(v_definition,v_entry.anchor) for length(v_entry.anchor));
  end loop;
end;
$$;

-- The restored catalog can distinguish routine owners from the migration
-- owner. Grant only these exact helper calls to the inherited definer owners.
do $$
declare
  v_entry record;
  v_owner text;
begin
  for v_entry in select * from (values
    ('public.rpc_admin_get_reports_queue()', 'private.chat_dr2a_report_has_chat_evidence(public.reports)'),
    ('public.rpc_admin_get_content_moderation_events(integer)', 'private.chat_dr2a_chat_moderation(text,text,text)'),
    ('public.rpc_service_record_content_moderation_event(uuid,uuid,text,uuid,text,text,text,text,text[],numeric,text,jsonb,text,text,text,text)',
      'private.chat_dr2a_chat_moderation(text,text,text)'),
    ('public.rpc_admin_reverse_content_moderation_event(uuid,text)', 'private.chat_dr2a_chat_moderation(text,text,text)'),
    ('private.expire_pending_push_notification_events_v1(integer,uuid)', 'private.chat_dr2a_lock_push_evidence()'),
    ('private.prune_push_notification_events_v1()', 'private.chat_dr2a_lock_push_evidence()'),
    ('private.expire_pending_push_notification_events_v1(integer,uuid)', 'private.chat_dr2_retired_chat_push(uuid)'),
    ('private.prune_push_notification_events_v1()', 'private.chat_dr2_retired_chat_push(uuid)')
  ) entry(caller, helper)
  loop
    select pg_get_userbyid(proowner) into strict v_owner from pg_proc where oid = v_entry.caller::regprocedure;
    if v_owner not in ('postgres','supabase_admin','supabase_storage_admin') then
      raise exception 'DR2A unrecognized inherited routine owner: %', v_owner;
    end if;
    execute format('grant execute on function %s to %I', v_entry.helper, v_owner);
  end loop;
end;
$$;

commit;
