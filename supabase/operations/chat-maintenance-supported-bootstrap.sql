-- Staging-only BMRE maintenance bootstrap.
--
-- This implementation deliberately does not create triggers in the managed
-- storage schema. Client Storage writes are fenced with restrictive RLS
-- policies. Service-role Storage calls are fenced by the durable admission
-- ledger below and the corresponding Edge wrapper.
--
-- Run only on the separately verified staging connection, outside db push,
-- before deploying the matching Edge functions or applying the BMRE suffix.
begin;

do $$
begin
  if current_user <> session_user or current_setting('role') <> 'none' then
    raise exception 'CHAT_MAINTENANCE_DIRECT_LOGIN_REQUIRED' using errcode = '42501';
  end if;
  if not exists (
    select 1 from private.push_config where id = 1
    and webhook_url = 'https://xsgzxadwuxuziubglvps.supabase.co/functions/v1/push-notifications'
  ) or not exists (
    select 1 from private.push_application_config where id
    and app_environment = 'staging'
    and application_id = 'com.aduboffour.betweener.staging'
    and expo_project_id = '7f38a835-2da7-419b-a20b-e1a12e021547'::uuid
  ) or to_regclass('private.chat_maintenance_control') is not null
    or to_regclass('storage.objects') is null
    or not (select relrowsecurity from pg_catalog.pg_class where oid = 'storage.objects'::regclass) then
    raise exception 'CHAT_MAINTENANCE_WRONG_BOOTSTRAP_TARGET' using errcode = '55000';
  end if;
end;
$$;

create table private.chat_maintenance_control (
  singleton boolean primary key check (singleton),
  held boolean not null,
  revision bigint not null check (revision >= 0),
  operator_login name not null,
  database_name name not null,
  system_identifier text not null,
  storage_hold_started_at timestamptz,
  legacy_storage_ingress_until timestamptz,
  check ((held and storage_hold_started_at is not null and legacy_storage_ingress_until is not null)
    or (not held and storage_hold_started_at is null and legacy_storage_ingress_until is null))
);

insert into private.chat_maintenance_control
  (singleton, held, revision, operator_login, database_name, system_identifier)
select true, false, 0, session_user, current_database(), system_identifier::text
from pg_catalog.pg_control_system();

create table private.chat_maintenance_audit (
  revision bigint primary key,
  change_id uuid not null unique,
  was_held boolean not null,
  held boolean not null check (was_held <> held),
  operator_login name not null,
  changed_at timestamptz not null default clock_timestamp()
);

create table private.chat_maintenance_summary_rebuild (
  revision bigint primary key references private.chat_maintenance_audit(revision),
  change_id uuid not null unique,
  transaction_id xid8 not null,
  operator_login name not null,
  armed_at timestamptz not null default clock_timestamp()
);

create table private.chat_maintenance_storage_operations (
  operation_id uuid primary key,
  lease_token uuid not null unique,
  maintenance_revision bigint not null check (maintenance_revision >= 0),
  route text not null check (route ~ '^[a-z0-9][a-z0-9_-]{0,62}$'),
  operation_kind text not null check (operation_kind in ('upload','remove','signed_read')),
  bucket_id text not null check (bucket_id = any(array[
    'chat-media','voice-messages','chat-attachment-staging-v1-2',
    'view-once-moderation','moderation-quarantine'
  ])),
  target_sha256 text not null check (target_sha256 ~ '^[0-9a-f]{64}$'),
  state text not null check (state in (
    'active','succeeded','failed_definite','uncertain','grant_issued','reconciled'
  )),
  started_at timestamptz not null default clock_timestamp(),
  deadline_at timestamptz not null,
  completed_at timestamptz,
  safe_after timestamptz,
  reconciliation text,
  evidence_sha256 text check (evidence_sha256 is null or evidence_sha256 ~ '^[0-9a-f]{64}$'),
  check ((state = 'active' and completed_at is null and safe_after is null)
    or (state <> 'active' and completed_at is not null)),
  check ((state = 'grant_issued' and safe_after is not null)
    or (state <> 'grant_issued' and safe_after is null))
);

create index chat_maintenance_storage_blockers
  on private.chat_maintenance_storage_operations(state, safe_after, deadline_at)
  where state in ('active','uncertain','grant_issued');

revoke all on table private.chat_maintenance_control, private.chat_maintenance_audit,
  private.chat_maintenance_summary_rebuild, private.chat_maintenance_storage_operations
  from public, anon, authenticated, service_role;

create function public.rpc_chat_maintenance_state()
returns jsonb language plpgsql volatile security definer set search_path = pg_catalog
as $$
declare
  v_state private.chat_maintenance_control%rowtype;
begin
  select * into v_state from private.chat_maintenance_control where singleton;
  if not found then
    raise exception 'CHAT_MAINTENANCE_UNAVAILABLE' using errcode = 'PT503';
  end if;
  return jsonb_build_object('held', v_state.held, 'revision', v_state.revision::text);
end;
$$;

revoke all on function public.rpc_chat_maintenance_state() from public, anon, authenticated, service_role;
grant execute on function public.rpc_chat_maintenance_state() to authenticated, service_role;

create function private.chat_maintenance_require_operator(p_state private.chat_maintenance_control)
returns void language plpgsql stable set search_path = pg_catalog
as $$
begin
  if p_state.singleton is not true
    or session_user <> p_state.operator_login or current_setting('role') <> 'none'
    or current_database() <> p_state.database_name
    or (select system_identifier::text from pg_catalog.pg_control_system()) <> p_state.system_identifier then
    raise exception 'CHAT_MAINTENANCE_OPERATOR_REQUIRED' using errcode = '42501';
  end if;
end;
$$;

revoke all on function private.chat_maintenance_require_operator(private.chat_maintenance_control)
  from public, anon, authenticated, service_role;

create function private.chat_maintenance_storage_drain_state()
returns jsonb language plpgsql volatile security definer set search_path = pg_catalog
as $$
declare
  v_state private.chat_maintenance_control%rowtype;
  v_active bigint;
  v_uncertain bigint;
  v_grants bigint;
begin
  select * into v_state from private.chat_maintenance_control where singleton;
  if not found then
    raise exception 'CHAT_MAINTENANCE_UNAVAILABLE' using errcode = 'PT503';
  end if;
  select count(*) filter (where state = 'active'),
    count(*) filter (where state = 'uncertain'),
    count(*) filter (where state = 'grant_issued' and safe_after > clock_timestamp())
  into v_active, v_uncertain, v_grants
  from private.chat_maintenance_storage_operations;
  return jsonb_build_object(
    'held', v_state.held,
    'revision', v_state.revision::text,
    'active', v_active,
    'uncertain', v_uncertain,
    'unexpiredGrants', v_grants,
    'legacyIngressUntil', v_state.legacy_storage_ingress_until,
    'ready', v_state.held and v_active = 0 and v_uncertain = 0 and v_grants = 0
      and v_state.legacy_storage_ingress_until <= clock_timestamp()
  );
end;
$$;

revoke all on function private.chat_maintenance_storage_drain_state()
  from public, anon, authenticated, service_role;

create function private.chat_maintenance_transition(
  p_expected_revision bigint, p_held boolean, p_change_id uuid
)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_state private.chat_maintenance_control%rowtype;
  v_drain jsonb;
begin
  select * into v_state from private.chat_maintenance_control where singleton for update;
  perform private.chat_maintenance_require_operator(v_state);
  if p_expected_revision is distinct from v_state.revision or p_change_id is null
    or p_held is null or p_held = v_state.held then
    raise exception 'CHAT_MAINTENANCE_TRANSITION_CONFLICT' using errcode = '40001';
  end if;
  if not p_held then
    v_drain := private.chat_maintenance_storage_drain_state();
    if coalesce((v_drain->>'ready')::boolean, false) is not true then
      raise exception 'CHAT_MAINTENANCE_STORAGE_NOT_DRAINED' using errcode = '55000', detail = v_drain::text;
    end if;
  end if;

  insert into private.chat_maintenance_audit(revision, change_id, was_held, held, operator_login)
  values (v_state.revision + 1, p_change_id, v_state.held, p_held, session_user);
  update private.chat_maintenance_control
  set held = p_held,
    revision = v_state.revision + 1,
    storage_hold_started_at = case when p_held then clock_timestamp() end,
    -- Supabase resumable upload URLs may remain valid for up to 24 hours.
    legacy_storage_ingress_until = case when p_held then clock_timestamp() + interval '24 hours' end
  where singleton;
  return jsonb_build_object('held', p_held, 'revision', (v_state.revision + 1)::text);
end;
$$;

revoke all on function private.chat_maintenance_transition(bigint, boolean, uuid)
  from public, anon, authenticated, service_role;

create function private.chat_maintenance_arm_summary_rebuild(p_expected_revision bigint, p_change_id uuid)
returns void language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_state private.chat_maintenance_control%rowtype;
begin
  select * into v_state from private.chat_maintenance_control where singleton for share;
  perform private.chat_maintenance_require_operator(v_state);
  if not v_state.held or p_expected_revision is distinct from v_state.revision or not exists (
    select 1 from private.chat_maintenance_audit
    where revision = v_state.revision and change_id = p_change_id and held
  ) then
    raise exception 'CHAT_MAINTENANCE_REBUILD_CONFLICT' using errcode = '40001';
  end if;
  insert into private.chat_maintenance_summary_rebuild(revision, change_id, transaction_id, operator_login)
  values (v_state.revision, p_change_id, pg_current_xact_id(), session_user);
end;
$$;

revoke all on function private.chat_maintenance_arm_summary_rebuild(bigint, uuid)
  from public, anon, authenticated, service_role;

create function private.chat_maintenance_fence_write()
returns trigger language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_state private.chat_maintenance_control%rowtype;
begin
  select * into v_state from private.chat_maintenance_control where singleton for share;
  if not found then
    raise exception 'CHAT_MAINTENANCE_UNAVAILABLE' using errcode = 'PT503';
  end if;
  if v_state.held and not (
    tg_relid = 'public.chat_conversation_summaries'::regclass and tg_op <> 'TRUNCATE'
    and session_user = v_state.operator_login and current_setting('role') = 'none'
    and exists (
      select 1 from private.chat_maintenance_summary_rebuild
      where revision = v_state.revision and transaction_id = pg_current_xact_id_if_assigned()
      and operator_login = session_user
    )
  ) then
    raise exception 'CHAT_MAINTENANCE_HELD' using errcode = 'PT503';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'TRUNCATE' then return null; end if;
  return new;
end;
$$;

revoke all on function private.chat_maintenance_fence_write()
  from public, anon, authenticated, service_role;

create function private.chat_maintenance_attach_table(p_relation regclass)
returns void language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_state private.chat_maintenance_control%rowtype;
  v_schema name;
  v_name name;
begin
  select * into v_state from private.chat_maintenance_control where singleton for share;
  perform private.chat_maintenance_require_operator(v_state);
  select namespace.nspname, relation.relname into v_schema, v_name
  from pg_catalog.pg_class relation join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
  where relation.oid = p_relation and relation.relkind in ('r','p')
    and namespace.nspname in ('public','private');
  if not found then
    raise exception 'CHAT_MAINTENANCE_TABLE_NOT_ALLOWED' using errcode = '42501';
  end if;
  if exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = p_relation and tgname in (
      'a_chat_maintenance_v2_fence_write','a_chat_maintenance_v2_fence_truncate'
    )
  ) then
    if 2 = (select count(*) from pg_catalog.pg_trigger
      where tgrelid = p_relation and not tgisinternal and tgenabled = 'A'
        and tgname in ('a_chat_maintenance_v2_fence_write','a_chat_maintenance_v2_fence_truncate')) then
      return;
    end if;
    raise exception 'CHAT_MAINTENANCE_TRIGGER_CONFLICT' using errcode = '55000';
  end if;
  execute format('create trigger a_chat_maintenance_v2_fence_write before insert or update or delete on %I.%I
    for each row execute function private.chat_maintenance_fence_write()', v_schema, v_name);
  execute format('create trigger a_chat_maintenance_v2_fence_truncate before truncate on %I.%I
    for each statement execute function private.chat_maintenance_fence_write()', v_schema, v_name);
  execute format('alter table %I.%I enable always trigger a_chat_maintenance_v2_fence_write', v_schema, v_name);
  execute format('alter table %I.%I enable always trigger a_chat_maintenance_v2_fence_truncate', v_schema, v_name);
end;
$$;

revoke all on function private.chat_maintenance_attach_table(regclass)
  from public, anon, authenticated, service_role;

create function private.chat_maintenance_attach_candidate_tables(p_expected_revision bigint)
returns void language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_state private.chat_maintenance_control%rowtype;
  v_table text;
begin
  select * into v_state from private.chat_maintenance_control where singleton for share;
  perform private.chat_maintenance_require_operator(v_state);
  if not v_state.held or p_expected_revision is distinct from v_state.revision then
    raise exception 'CHAT_MAINTENANCE_ATTACH_CONFLICT' using errcode = '40001';
  end if;
  foreach v_table in array array[
    'public.messages','public.message_edits','public.message_reactions','public.message_hides',
    'public.message_pins','public.message_views','public.message_attachments',
    'public.message_attachment_secrets','public.chat_conversation_summaries',
    'public.chat_prefs','public.chat_typing_state','public.approved_chat_media_objects',
    'public.chat_attachment_cancellations','public.chat_attachment_cleanup_queue',
    'public.chat_attachment_finalization_keys','public.chat_media_album_item_cancellations',
    'public.chat_image_moderation_receipts','public.view_once_moderation_receipts',
    'private.chat_private_message_seen','private.chat_read_preference_revision_ledger',
    'private.chat_read_preference_cleanup_jobs','private.chat_private_unread_revision'
  ] loop
    if to_regclass(v_table) is not null then
      perform private.chat_maintenance_attach_table(to_regclass(v_table));
    end if;
  end loop;
end;
$$;

revoke all on function private.chat_maintenance_attach_candidate_tables(bigint)
  from public, anon, authenticated, service_role;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'public.messages','public.message_edits','public.message_reactions','public.message_hides',
    'public.message_pins','public.message_views','public.message_attachments',
    'public.message_attachment_secrets','public.chat_conversation_summaries',
    'public.approved_chat_media_objects','public.chat_attachment_cancellations',
    'public.chat_attachment_cleanup_queue','public.chat_attachment_finalization_keys',
    'public.chat_media_album_item_cancellations','public.chat_image_moderation_receipts',
    'public.view_once_moderation_receipts','private.chat_private_message_seen'
  ] loop
    if to_regclass(v_table) is not null then
      perform private.chat_maintenance_attach_table(to_regclass(v_table));
    end if;
  end loop;
end;
$$;

-- RLS is the documented extension point for Storage access control. These
-- restrictive policies cover both sides of an object move without modifying
-- the storage schema or object lifecycle directly.
create function private.chat_maintenance_storage_client_open(p_bucket_id text)
returns boolean language plpgsql volatile security definer set search_path = pg_catalog
as $$
declare
  v_held boolean;
begin
  if p_bucket_id <> all(array[
    'chat-media','voice-messages','chat-attachment-staging-v1-2',
    'view-once-moderation','moderation-quarantine'
  ]) then return true; end if;
  select held into v_held from private.chat_maintenance_control where singleton for share;
  if not found then
    raise exception 'CHAT_MAINTENANCE_UNAVAILABLE' using errcode = 'PT503';
  end if;
  if v_held then
    raise exception 'CHAT_MAINTENANCE_HELD' using errcode = 'PT503';
  end if;
  return true;
end;
$$;

revoke all on function private.chat_maintenance_storage_client_open(text)
  from public, anon, authenticated, service_role;
grant execute on function private.chat_maintenance_storage_client_open(text) to anon, authenticated;

create policy chat_maintenance_v2_storage_insert on storage.objects
  as restrictive for insert to anon, authenticated
  with check (private.chat_maintenance_storage_client_open(bucket_id));
create policy chat_maintenance_v2_storage_update on storage.objects
  as restrictive for update to anon, authenticated
  using (private.chat_maintenance_storage_client_open(bucket_id))
  with check (private.chat_maintenance_storage_client_open(bucket_id));
create policy chat_maintenance_v2_storage_delete on storage.objects
  as restrictive for delete to anon, authenticated
  using (private.chat_maintenance_storage_client_open(bucket_id));

create function public.rpc_service_chat_storage_begin(
  p_operation_id uuid,
  p_lease_token uuid,
  p_expected_revision bigint,
  p_route text,
  p_operation_kind text,
  p_bucket_id text,
  p_target_sha256 text,
  p_lease_seconds integer
)
returns boolean language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_state private.chat_maintenance_control%rowtype;
begin
  select * into v_state from private.chat_maintenance_control where singleton for share;
  if not found or v_state.held or p_expected_revision is distinct from v_state.revision then
    raise exception 'CHAT_MAINTENANCE_HELD' using errcode = 'PT503';
  end if;
  if p_operation_id is null or p_lease_token is null or p_lease_seconds not between 1 and 900 then
    raise exception 'CHAT_MAINTENANCE_STORAGE_ADMISSION_INVALID' using errcode = '22023';
  end if;
  insert into private.chat_maintenance_storage_operations(
    operation_id, lease_token, maintenance_revision, route, operation_kind,
    bucket_id, target_sha256, state, deadline_at
  ) values (
    p_operation_id, p_lease_token, v_state.revision, p_route, p_operation_kind,
    p_bucket_id, p_target_sha256, 'active', clock_timestamp() + make_interval(secs => p_lease_seconds)
  );
  return true;
end;
$$;

revoke all on function public.rpc_service_chat_storage_begin(uuid,uuid,bigint,text,text,text,text,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_service_chat_storage_begin(uuid,uuid,bigint,text,text,text,text,integer)
  to service_role;

create function public.rpc_service_chat_storage_finish(
  p_operation_id uuid,
  p_lease_token uuid,
  p_outcome text,
  p_safe_after timestamptz default null
)
returns boolean language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_operation private.chat_maintenance_storage_operations%rowtype;
begin
  select * into v_operation from private.chat_maintenance_storage_operations
  where operation_id = p_operation_id for update;
  if not found or v_operation.lease_token is distinct from p_lease_token then
    raise exception 'CHAT_MAINTENANCE_STORAGE_LEASE_INVALID' using errcode = '42501';
  end if;
  if v_operation.state <> 'active' then
    return v_operation.state = p_outcome and v_operation.safe_after is not distinct from p_safe_after;
  end if;
  if p_outcome not in ('succeeded','failed_definite','uncertain','grant_issued')
    or (p_outcome = 'grant_issued' and (
      v_operation.operation_kind <> 'signed_read' or p_safe_after is null
      or p_safe_after <= clock_timestamp() or p_safe_after > clock_timestamp() + interval '24 hours'
    )) or (p_outcome <> 'grant_issued' and p_safe_after is not null) then
    raise exception 'CHAT_MAINTENANCE_STORAGE_OUTCOME_INVALID' using errcode = '22023';
  end if;
  update private.chat_maintenance_storage_operations
  set state = p_outcome, completed_at = clock_timestamp(), safe_after = p_safe_after
  where operation_id = p_operation_id;
  return true;
end;
$$;

revoke all on function public.rpc_service_chat_storage_finish(uuid,uuid,text,timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_service_chat_storage_finish(uuid,uuid,text,timestamptz)
  to service_role;

create function private.chat_maintenance_reconcile_storage_operation(
  p_operation_id uuid, p_reconciliation text, p_evidence_sha256 text
)
returns boolean language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_state private.chat_maintenance_control%rowtype;
begin
  select * into v_state from private.chat_maintenance_control where singleton for share;
  perform private.chat_maintenance_require_operator(v_state);
  if not v_state.held or nullif(btrim(p_reconciliation), '') is null
    or p_evidence_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'CHAT_MAINTENANCE_RECONCILIATION_INVALID' using errcode = '22023';
  end if;
  update private.chat_maintenance_storage_operations
  set state = 'reconciled', completed_at = coalesce(completed_at, clock_timestamp()),
    safe_after = null, reconciliation = left(p_reconciliation, 500), evidence_sha256 = p_evidence_sha256
  where operation_id = p_operation_id and state in ('active','uncertain');
  return found;
end;
$$;

revoke all on function private.chat_maintenance_reconcile_storage_operation(uuid,text,text)
  from public, anon, authenticated, service_role;

commit;
