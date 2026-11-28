-- Staging-only bootstrap. This file is outside the migration ledger and must be
-- run on the separately verified staging connection before the candidate.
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
  ) or to_regprocedure('private.enforce_chat_summary_participants()') is not null
    or to_regclass('private.chat_private_message_seen') is not null then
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
  system_identifier text not null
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

-- The only held-mode write exception is the M1 summary rebuild in the exact
-- transaction armed by the original direct database operator. No session GUC
-- supplied by PostgREST or a service client can arm or carry this exception.
create table private.chat_maintenance_summary_rebuild (
  revision bigint primary key references private.chat_maintenance_audit(revision),
  change_id uuid not null unique,
  transaction_id xid8 not null,
  operator_login name not null,
  armed_at timestamptz not null default clock_timestamp()
);

revoke all on table private.chat_maintenance_control, private.chat_maintenance_audit,
  private.chat_maintenance_summary_rebuild from public, anon, authenticated, service_role;

create function public.rpc_chat_maintenance_state()
returns jsonb language plpgsql stable security definer set search_path = pg_catalog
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

create function private.chat_maintenance_transition(p_expected_revision bigint, p_held boolean, p_change_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_state private.chat_maintenance_control%rowtype;
begin
  select * into v_state from private.chat_maintenance_control where singleton for update;
  perform private.chat_maintenance_require_operator(v_state);
  if p_expected_revision is distinct from v_state.revision or p_change_id is null
    or p_held is null or p_held = v_state.held then
    raise exception 'CHAT_MAINTENANCE_TRANSITION_CONFLICT' using errcode = '40001';
  end if;

  insert into private.chat_maintenance_audit(revision, change_id, was_held, held, operator_login)
  values (v_state.revision + 1, p_change_id, v_state.held, p_held, session_user);
  update private.chat_maintenance_control
  set held = p_held, revision = v_state.revision + 1 where singleton;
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
  v_storage_buckets constant text[] := array[
    'chat-media', 'voice-messages', 'chat-attachment-staging-v1-2', 'view-once-moderation'
  ];
  v_state private.chat_maintenance_control%rowtype;
begin
  -- Leave unrelated Storage outside the lock and admission path. Check both
  -- row versions, since a rename can change the bucket of an existing object.
  if tg_relid = 'storage.objects'::regclass then
    if not (
      (tg_op <> 'DELETE' and coalesce(new.bucket_id = any(v_storage_buckets), false))
      or (tg_op <> 'INSERT' and coalesce(old.bucket_id = any(v_storage_buckets), false))
    ) then
      if tg_op = 'DELETE' then return old; end if;
      return new;
    end if;
  end if;

  -- The row lock serializes entry with transactions already admitted to write.
  -- An older repeatable-read snapshot attempting to lock a changed row fails
  -- with a serialization error instead of admitting an old open state.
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

revoke all on function private.chat_maintenance_fence_write() from public, anon, authenticated, service_role;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'messages', 'message_edits', 'message_reactions', 'message_hides', 'message_pins', 'message_views',
    'message_attachments', 'message_attachment_secrets', 'chat_conversation_summaries',
    'approved_chat_media_objects', 'chat_attachment_cancellations', 'chat_attachment_cleanup_queue',
    'chat_attachment_finalization_keys', 'chat_media_album_item_cancellations',
    'chat_image_moderation_receipts', 'view_once_moderation_receipts'
  ] loop
    execute format('create trigger a_chat_maintenance_fence_write before insert or update or delete on public.%I
      for each row execute function private.chat_maintenance_fence_write()', v_table);
    execute format('create trigger a_chat_maintenance_fence_truncate before truncate on public.%I
      for each statement execute function private.chat_maintenance_fence_write()', v_table);
    execute format('alter table public.%I enable always trigger a_chat_maintenance_fence_write', v_table);
    execute format('alter table public.%I enable always trigger a_chat_maintenance_fence_truncate', v_table);
  end loop;
end;
$$;

create trigger a_chat_maintenance_fence_write before insert or update or delete on storage.objects
  for each row execute function private.chat_maintenance_fence_write();
alter table storage.objects enable always trigger a_chat_maintenance_fence_write;

-- Invoke inside the same transaction as the immutable M7 body, before the
-- new private-seen RPC and its client grant can become visible to other users.
create function private.chat_maintenance_attach_private_seen(p_expected_revision bigint)
returns void language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_state private.chat_maintenance_control%rowtype;
begin
  select * into v_state from private.chat_maintenance_control where singleton for share;
  perform private.chat_maintenance_require_operator(v_state);
  if not v_state.held or p_expected_revision is distinct from v_state.revision
    or to_regclass('private.chat_private_message_seen') is null
    or not exists (
      select 1 from pg_catalog.pg_class where oid = 'private.chat_private_message_seen'::regclass
      and relkind = 'r' and relrowsecurity and xmin::text = pg_current_xact_id()::xid::text
    ) then
    raise exception 'CHAT_MAINTENANCE_PRIVATE_SEEN_CONFLICT' using errcode = '40001';
  end if;
  create trigger a_chat_maintenance_fence_write
    before insert or update or delete on private.chat_private_message_seen
    for each row execute function private.chat_maintenance_fence_write();
  create trigger a_chat_maintenance_fence_truncate
    before truncate on private.chat_private_message_seen
    for each statement execute function private.chat_maintenance_fence_write();
  alter table private.chat_private_message_seen enable always trigger a_chat_maintenance_fence_write;
  alter table private.chat_private_message_seen enable always trigger a_chat_maintenance_fence_truncate;
end;
$$;

revoke all on function private.chat_maintenance_attach_private_seen(bigint)
  from public, anon, authenticated, service_role;

commit;
