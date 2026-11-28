-- Separate operator authority, signed-off evidence and a scoped validation
-- cohort. This migration starts no recovery and provides no broad reopen path.
begin;

create role chat_recovery_attestor
  nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant usage on schema private to chat_recovery_attestor;

create table private.chat_dr2_operations (
  operation_id uuid primary key,
  predecessor_generation_id uuid not null,
  predecessor_target_id uuid not null,
  generation_id uuid not null unique,
  target_id uuid not null unique,
  system_identifier text not null check (system_identifier ~ '^[0-9]{1,20}$'),
  archive_sha256 text not null check (archive_sha256 ~ '^[0-9a-f]{64}$'),
  archived_event_count bigint not null check (archived_event_count >= 0),
  archived_max_event_id bigint not null check (archived_max_event_id >= 0),
  planned_by name not null default session_user,
  phase text not null default 'fenced' check (phase in ('fenced', 'sealed', 'validation', 'ready_held', 'held'))
);
create table private.chat_dr2_head (
  singleton boolean primary key default true check (singleton),
  operation_id uuid references private.chat_dr2_operations(operation_id)
);
insert into private.chat_dr2_head(singleton) values (true);
create table private.chat_dr2_attestations (
  operation_id uuid not null references private.chat_dr2_operations(operation_id),
  kind text not null check (kind in ('authorization', 'archive', 'first_boot', 'workers', 'client', 'transport')),
  evidence_sha256 text not null check (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  attestor name not null default session_user,
  expires_at timestamptz not null,
  primary key (operation_id, kind, evidence_sha256)
);
create table private.chat_dr2_owner_evidence (
  evidence_id uuid primary key,
  operation_id uuid not null references private.chat_dr2_operations(operation_id),
  owner_user_id uuid not null,
  privacy_sha256 text not null check (privacy_sha256 ~ '^[0-9a-f]{64}$'),
  visibility_stamp bytea not null,
  attestor name not null default session_user,
  expires_at timestamptz not null
);
create table private.chat_dr2_audit (
  audit_id bigint generated always as identity primary key,
  operation_id uuid not null references private.chat_dr2_operations(operation_id),
  action text not null,
  actor name not null default session_user,
  recorded_at timestamptz not null default clock_timestamp(),
  evidence jsonb not null default '{}'::jsonb
);

alter table private.chat_dr2_operations enable row level security;
alter table private.chat_dr2_head enable row level security;
alter table private.chat_dr2_attestations enable row level security;
alter table private.chat_dr2_owner_evidence enable row level security;
alter table private.chat_dr2_audit enable row level security;
revoke all on private.chat_dr2_operations, private.chat_dr2_head, private.chat_dr2_attestations,
  private.chat_dr2_owner_evidence, private.chat_dr2_audit
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator, chat_recovery_attestor;

create function private.chat_dr2_ordinary_open()
returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1 from private.chat_feed_state f
    join private.chat_feed_generations g on g.segment = f.active_segment
    where f.singleton and g.segment = 1 and g.system_identifier =
      (select system_identifier::text from pg_control_system())
      and exists (select 1 from private.chat_dr2_head where singleton and operation_id is null)
  );
$$;

create function private.chat_dr2_evidence_current(p_operation_id uuid, p_verification boolean)
returns boolean
language sql stable
set search_path = pg_catalog
as $$
  select not exists (
    select required.kind from unnest(case when p_verification then
      array['authorization','archive','first_boot','workers','client','transport']
      else array['authorization','archive','first_boot','workers'] end) required(kind)
    where not exists (select 1 from private.chat_dr2_attestations a
      where a.operation_id = p_operation_id and a.kind = required.kind and a.expires_at > statement_timestamp())
  );
$$;

create function private.chat_dr2_worker_fences_present()
returns boolean
language plpgsql stable
set search_path = pg_catalog
as $$
declare
  v_enabled boolean;
begin
  if to_regprocedure('private.chat_dr2_realtime_isolated()') is null
    or to_regprocedure('private.chat_dr2_service_reads_isolated()') is null then return false; end if;
  execute 'select private.chat_dr2_realtime_isolated() and private.chat_dr2_service_reads_isolated()' into v_enabled;
  if v_enabled is distinct from true then return false; end if;
  if to_regclass('cron.job') is null then return true; end if;
  if row_security_active(to_regclass('cron.job')) then return false; end if;
  -- Check the installed Chat dispatch/maintenance jobs. The separate first
  -- boot receipt must cover external schedulers, aliases and network egress.
  execute $query$select exists (select 1 from cron.job where active and jobname in (
    'chat-attachment-retention', 'moderation-evidence-retention',
    'push-notification-event-dispatch', 'push-notification-event-retention'
  ))$query$ into v_enabled;
  return v_enabled is false;
end;
$$;

create function private.chat_dr2_recovery_open(p_generation_id uuid, p_target_id uuid)
returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1 from private.chat_dr2_head h
    join private.chat_dr2_operations o on o.operation_id = h.operation_id
    join private.chat_feed_generations g on g.operation_id = h.operation_id
    join private.chat_feed_state f on f.active_segment = g.segment and f.singleton
    where (o.generation_id, o.target_id) = (p_generation_id, p_target_id)
      and (g.generation_id, g.target_id, g.system_identifier) = (o.generation_id, o.target_id, o.system_identifier)
      and g.system_identifier = (select system_identifier::text from pg_control_system())
      and o.phase in ('validation', 'ready_held') and g.segment > 1
      and private.chat_dr2_evidence_current(h.operation_id, true)
      and private.chat_dr2_worker_fences_present()
  );
$$;

create function private.chat_dr2_attested_owner(
  p_generation_id uuid, p_target_id uuid, p_owner uuid, p_evidence_id uuid
)
returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1 from private.chat_dr2_head h
    join private.chat_dr2_operations o on o.operation_id = h.operation_id
    join private.chat_feed_generations g on g.operation_id = h.operation_id
    join private.chat_dr2_owner_evidence e on e.operation_id = h.operation_id
    join private.chat_recovery_authority a on a.evidence_id = e.evidence_id
      and (a.generation_id, a.target_id, a.owner_user_id) = (o.generation_id, o.target_id, e.owner_user_id)
    where (o.generation_id, o.target_id, e.owner_user_id, e.evidence_id)
      = (p_generation_id, p_target_id, p_owner, p_evidence_id)
      and e.expires_at > statement_timestamp() and a.expires_at = e.expires_at
      and a.archived_event_count = private.chat_recovery_count_sealed(p_owner, g.segment)
      and e.visibility_stamp = private.chat_dr1_visibility_stamp(p_owner)
  );
$$;

create function private.chat_dr2_lock_recovery()
returns void
language plpgsql
set search_path = pg_catalog
as $$
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'CHAT_RECOVERY_REQUIRES_READ_COMMITTED' using errcode = '25000';
  end if;
  lock table private.chat_mutation_events in share row exclusive mode nowait;
  perform 1 from private.chat_feed_state where singleton for update nowait;
  if not found then raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501'; end if;
  perform 1 from private.chat_dr2_head where singleton for update nowait;
  if not found then raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501'; end if;
end;
$$;

create function private.chat_dr2_lock_writable_head()
returns void
language plpgsql
set search_path = pg_catalog
as $$
begin
  -- Use the sealing lock order even for writes that do not emit a feed row.
  -- Locking the updated head also retires stale repeatable-read transactions.
  lock table private.chat_mutation_events in row exclusive mode;
  perform 1 from private.chat_feed_state where singleton for share;
  if not found then raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501'; end if;
  perform 1 from private.chat_dr2_head where singleton for share;
  if not found then raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501'; end if;
end;
$$;

create function private.chat_dr2_assert_ordinary_write()
returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  perform private.chat_dr2_lock_writable_head();
  if not private.chat_dr2_ordinary_open() then
    raise exception 'CHAT_CLIENT_UPGRADE_REQUIRED' using errcode = 'PT426';
  end if;
end;
$$;

create function private.chat_dr2_assert_recovery_write(p_generation_id uuid,p_target_id uuid)
returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  perform private.chat_dr2_lock_writable_head();
  if not private.chat_dr2_recovery_open(p_generation_id,p_target_id) then
    raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
  end if;
end;
$$;

create function private.chat_dr2_status(p_operation_id uuid)
returns jsonb
language sql stable
set search_path = pg_catalog
as $$
  select jsonb_build_object('operationId', operation_id, 'phase', phase, 'generationId', generation_id,
    'targetId', target_id, 'publicAdmission', false)
  from private.chat_dr2_operations where operation_id = p_operation_id;
$$;

create function private.chat_dr2_fence(
  p_operation_id uuid, p_expected_generation_id uuid, p_expected_target_id uuid,
  p_generation_id uuid, p_target_id uuid, p_system_identifier text,
  p_archive_sha256 text, p_archived_event_count bigint, p_archived_max_event_id bigint
)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_operation private.chat_dr2_operations;
  v_active private.chat_feed_generations;
begin
  if not pg_has_role(session_user, 'chat_recovery_operator', 'MEMBER') then
    raise exception 'CHAT_RECOVERY_OPERATOR_REQUIRED' using errcode = '42501';
  end if;
  if num_nonnulls(p_operation_id, p_expected_generation_id, p_expected_target_id, p_generation_id,
      p_target_id, p_system_identifier, p_archive_sha256, p_archived_event_count, p_archived_max_event_id) <> 9
    or p_generation_id = p_expected_generation_id or p_target_id = p_expected_target_id
    or p_system_identifier <> (select system_identifier::text from pg_control_system()) then
    raise exception 'CHAT_INVALID_RECOVERY_OPERATION' using errcode = '22023';
  end if;
  perform private.chat_dr2_lock_recovery();
  select o.* into v_operation from private.chat_dr2_operations o where o.operation_id = p_operation_id;
  if found then
    if v_operation.planned_by = session_user and exists (select 1 from private.chat_dr2_head where operation_id = p_operation_id)
      and (v_operation.predecessor_generation_id, v_operation.predecessor_target_id, v_operation.generation_id,
        v_operation.target_id, v_operation.system_identifier, v_operation.archive_sha256,
        v_operation.archived_event_count, v_operation.archived_max_event_id)
      = (p_expected_generation_id, p_expected_target_id, p_generation_id, p_target_id, p_system_identifier,
        p_archive_sha256, p_archived_event_count, p_archived_max_event_id) then
      return private.chat_dr2_status(p_operation_id);
    end if;
    raise exception 'CHAT_RECOVERY_OPERATION_CONFLICT' using errcode = '22023';
  end if;
  if exists (select 1 from private.chat_dr2_head h join private.chat_dr2_operations o using (operation_id)
    where o.phase <> 'held') then
    raise exception 'CHAT_RECOVERY_OPERATION_CONFLICT' using errcode = '22023';
  end if;
  v_active := private.chat_feed_active_generation();
  if (v_active.generation_id, v_active.target_id) is distinct from (p_expected_generation_id, p_expected_target_id) then
    raise exception 'CHAT_GENERATION_MISMATCH' using errcode = '22023';
  end if;
  insert into private.chat_dr2_operations (operation_id, predecessor_generation_id, predecessor_target_id,
    generation_id, target_id, system_identifier, archive_sha256, archived_event_count, archived_max_event_id)
  values (p_operation_id, p_expected_generation_id, p_expected_target_id,
    p_generation_id, p_target_id, p_system_identifier, p_archive_sha256, p_archived_event_count, p_archived_max_event_id);
  insert into private.chat_dr2_head(singleton, operation_id) values (true, p_operation_id)
    on conflict (singleton) do update set operation_id = excluded.operation_id;
  insert into private.chat_dr2_audit(operation_id, action) values (p_operation_id, 'fenced');
  return private.chat_dr2_status(p_operation_id);
end;
$$;

create function private.chat_dr2_attest(
  p_operation_id uuid, p_kind text, p_evidence_sha256 text, p_expires_at timestamptz
)
returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_operation private.chat_dr2_operations;
  v_existing private.chat_dr2_attestations;
begin
  if not pg_has_role(session_user, 'chat_recovery_attestor', 'MEMBER') then
    raise exception 'CHAT_RECOVERY_ATTESTOR_REQUIRED' using errcode = '42501';
  end if;
  perform private.chat_dr2_lock_recovery();
  select o.* into v_operation from private.chat_dr2_head h join private.chat_dr2_operations o using(operation_id)
    where h.operation_id = p_operation_id and o.phase <> 'held';
  if not found or v_operation.planned_by = session_user then
    raise exception 'CHAT_RECOVERY_INDEPENDENT_EVIDENCE_REQUIRED' using errcode = '42501';
  end if;
  select * into v_existing from private.chat_dr2_attestations
    where (operation_id, kind, evidence_sha256) = (p_operation_id, p_kind, p_evidence_sha256);
  if found then
    if (v_existing.attestor, v_existing.expires_at) is distinct from (session_user, p_expires_at) then
      raise exception 'CHAT_RECOVERY_EVIDENCE_CONFLICT' using errcode = '22023';
    end if;
    return;
  end if;
  if p_expires_at is null or p_expires_at <= statement_timestamp()
    or p_expires_at > statement_timestamp() + interval '24 hours' then
    raise exception 'CHAT_RECOVERY_EVIDENCE_EXPIRY_INVALID' using errcode = '22023';
  end if;
  insert into private.chat_dr2_attestations(operation_id, kind, evidence_sha256, expires_at)
  values (p_operation_id, p_kind, p_evidence_sha256, p_expires_at);
  insert into private.chat_dr2_audit(operation_id, action, evidence)
  values (p_operation_id, 'attested', jsonb_build_object('kind', p_kind, 'sha256', p_evidence_sha256));
end;
$$;

-- Remove the original operator's direct route to rotation. The controlled
-- wrapper's definer retains private access to this frozen sealing primitive.
revoke all on function private.chat_activate_recovery_generation(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint)
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator, chat_recovery_attestor;

create function private.chat_dr2_seal(p_operation_id uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_operation private.chat_dr2_operations;
  v_active private.chat_feed_generations;
begin
  if not pg_has_role(session_user, 'chat_recovery_operator', 'MEMBER') then
    raise exception 'CHAT_RECOVERY_OPERATOR_REQUIRED' using errcode = '42501';
  end if;
  perform private.chat_dr2_lock_recovery();
  select o.* into v_operation from private.chat_dr2_head h join private.chat_dr2_operations o using(operation_id)
    where h.operation_id = p_operation_id and o.planned_by = session_user and o.phase <> 'held';
  if not found then raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501'; end if;
  if v_operation.system_identifier <> (select system_identifier::text from pg_control_system()) then
    raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
  end if;
  if v_operation.phase <> 'fenced' then
    v_active := private.chat_feed_active_generation();
    if (v_active.operation_id,v_active.generation_id,v_active.target_id,v_active.system_identifier) is distinct from
      (p_operation_id,v_operation.generation_id,v_operation.target_id,v_operation.system_identifier) then
      raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
    end if;
    return private.chat_dr2_status(p_operation_id);
  end if;
  if not private.chat_dr2_evidence_current(p_operation_id, false) or not private.chat_dr2_worker_fences_present() then
    raise exception 'CHAT_RECOVERY_PREREQUISITES_REQUIRED' using errcode = '42501';
  end if;
  perform private.chat_activate_recovery_generation(v_operation.operation_id, v_operation.predecessor_generation_id,
    v_operation.generation_id, v_operation.predecessor_target_id, v_operation.target_id, v_operation.archive_sha256,
    v_operation.archived_event_count, v_operation.archived_max_event_id);
  update private.chat_dr2_operations set phase = 'sealed' where operation_id = p_operation_id;
  insert into private.chat_dr2_audit(operation_id, action) values (p_operation_id, 'sealed');
  return private.chat_dr2_status(p_operation_id);
end;
$$;

create function private.chat_dr2_prepare(p_operation_id uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_operation private.chat_dr2_operations;
  v_active private.chat_feed_generations;
begin
  if not pg_has_role(session_user, 'chat_recovery_operator', 'MEMBER') then
    raise exception 'CHAT_RECOVERY_OPERATOR_REQUIRED' using errcode = '42501';
  end if;
  perform private.chat_dr2_lock_recovery();
  select o.* into v_operation from private.chat_dr2_head h join private.chat_dr2_operations o using(operation_id)
    where h.operation_id = p_operation_id and o.planned_by = session_user
      and o.phase in ('sealed', 'validation', 'ready_held');
  v_active := private.chat_feed_active_generation();
  if v_operation.operation_id is null or (v_active.operation_id, v_active.generation_id, v_active.target_id,
      v_active.system_identifier) is distinct from (p_operation_id, v_operation.generation_id, v_operation.target_id,
      (select system_identifier::text from pg_control_system()))
    or not private.chat_dr2_evidence_current(p_operation_id, true) or not private.chat_dr2_worker_fences_present() then
    raise exception 'CHAT_RECOVERY_PREREQUISITES_REQUIRED' using errcode = '42501';
  end if;
  if v_operation.phase = 'sealed' then
    update private.chat_dr2_operations set phase = 'validation' where operation_id = p_operation_id;
    insert into private.chat_dr2_audit(operation_id, action) values (p_operation_id, 'validation');
  end if;
  return private.chat_dr2_status(p_operation_id);
end;
$$;

create function private.chat_dr2_admit_owner(
  p_operation_id uuid, p_owner uuid, p_evidence_id uuid, p_privacy_sha256 text, p_expires_at timestamptz
)
returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_operation private.chat_dr2_operations;
  v_active private.chat_feed_generations;
  v_prior private.chat_dr2_owner_evidence;
  v_count bigint;
  v_max bigint;
begin
  if not pg_has_role(session_user, 'chat_recovery_attestor', 'MEMBER') then
    raise exception 'CHAT_RECOVERY_ATTESTOR_REQUIRED' using errcode = '42501';
  end if;
  perform private.chat_dr2_lock_recovery();
  select o.* into v_operation from private.chat_dr2_head h join private.chat_dr2_operations o using(operation_id)
    where h.operation_id = p_operation_id and o.planned_by <> session_user;
  v_active := private.chat_feed_active_generation();
  if v_operation.operation_id is null or not private.chat_dr2_recovery_open(v_operation.generation_id, v_operation.target_id)
    or not exists (select 1 from auth.users where id = p_owner and deleted_at is null
      and (banned_until is null or banned_until <= statement_timestamp())) then
    raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
  end if;
  select count(*), coalesce(max(event_id),0) into v_count, v_max
  from private.chat_mutation_events where segment < v_active.segment;
  if (v_count,v_max) is distinct from (v_operation.archived_event_count,v_operation.archived_max_event_id) then
    raise exception 'CHAT_RECOVERY_ARCHIVE_MISMATCH' using errcode = '22023';
  end if;
  select * into v_prior from private.chat_dr2_owner_evidence where evidence_id = p_evidence_id;
  if found then
    if (v_prior.operation_id, v_prior.owner_user_id, v_prior.attestor, v_prior.privacy_sha256, v_prior.expires_at)
      is distinct from (p_operation_id, p_owner, session_user, p_privacy_sha256, p_expires_at) then
      raise exception 'CHAT_RECOVERY_EVIDENCE_CONFLICT' using errcode = '22023';
    end if;
    return;
  end if;
  if p_expires_at is null or p_expires_at <= statement_timestamp()
    or p_expires_at > statement_timestamp() + interval '1 hour'
    or exists(select 1 from private.chat_dr2_owner_evidence
      where operation_id = p_operation_id and owner_user_id = p_owner and privacy_sha256 = p_privacy_sha256) then
    raise exception 'CHAT_RECOVERY_FRESH_OWNER_EVIDENCE_REQUIRED' using errcode = '22023';
  end if;
  insert into private.chat_dr2_owner_evidence(evidence_id, operation_id, owner_user_id, privacy_sha256, visibility_stamp, expires_at)
  values (p_evidence_id, p_operation_id, p_owner, p_privacy_sha256, private.chat_dr1_visibility_stamp(p_owner), p_expires_at);
  insert into private.chat_recovery_authority(generation_id, target_id, owner_user_id, evidence_id, archived_event_count, expires_at)
  values (v_active.generation_id, v_active.target_id, p_owner, p_evidence_id,
    private.chat_recovery_count_sealed(p_owner, v_active.segment), p_expires_at)
  on conflict (generation_id, target_id, owner_user_id) do update
    set evidence_id = excluded.evidence_id, archived_event_count = excluded.archived_event_count, expires_at = excluded.expires_at;
  insert into private.chat_dr2_audit(operation_id, action, evidence)
  values (p_operation_id, 'owner_admitted', jsonb_build_object('owner', p_owner, 'evidenceId', p_evidence_id));
end;
$$;

create function private.chat_dr2_hold(p_operation_id uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if not pg_has_role(session_user, 'chat_recovery_operator', 'MEMBER') then
    raise exception 'CHAT_RECOVERY_OPERATOR_REQUIRED' using errcode = '42501';
  end if;
  perform private.chat_dr2_lock_recovery();
  if not exists(select 1 from private.chat_dr2_head where operation_id = p_operation_id) then
    raise exception 'CHAT_RECOVERY_OPERATION_CONFLICT' using errcode = '22023';
  end if;
  update private.chat_dr2_operations set phase = 'held' where operation_id = p_operation_id and phase <> 'held';
  if found then insert into private.chat_dr2_audit(operation_id, action) values (p_operation_id, 'held'); end if;
  return private.chat_dr2_status(p_operation_id);
end;
$$;

create function private.chat_dr2_certify(p_operation_id uuid, p_permit uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_operation private.chat_dr2_operations;
  v_active private.chat_feed_generations;
  v_promotion private.chat_recovery_promotions;
  v_boundary jsonb;
  v_count bigint;
  v_max bigint;
begin
  if not pg_has_role(session_user, 'chat_recovery_operator', 'MEMBER') then
    raise exception 'CHAT_RECOVERY_OPERATOR_REQUIRED' using errcode = '42501';
  end if;
  perform private.chat_dr2_lock_recovery();
  select o.* into v_operation from private.chat_dr2_head h join private.chat_dr2_operations o using (operation_id)
    where h.operation_id = p_operation_id and o.planned_by = session_user;
  if v_operation.operation_id is null or not private.chat_dr2_recovery_open(v_operation.generation_id,v_operation.target_id) then
    raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
  end if;
  v_active := private.chat_feed_active_generation();
  select promotion.* into v_promotion from private.chat_recovery_promotions promotion
  join private.chat_recovery_traversals history on history.id = promotion.recovery_id
  join private.chat_recovery_live_traversals live on live.recovery_id = promotion.recovery_id
  join auth.sessions s on (s.user_id, s.id) = (promotion.owner_user_id, promotion.auth_session_id)
  join auth.users u on u.id = s.user_id
  where promotion.permit = p_permit and history.stage = 'complete' and history.proof is not null
    and history.resume_cursor is not null and live.pending_ack is null and live.cursor = promotion.checkpoint_cursor
    and (promotion.generation_id, promotion.target_id) = (v_active.generation_id,v_active.target_id)
    and u.deleted_at is null and (u.banned_until is null or u.banned_until <= statement_timestamp())
    and (s.not_after is null or s.not_after > statement_timestamp())
    and private.chat_dr2_attested_owner(v_active.generation_id,v_active.target_id,promotion.owner_user_id,history.evidence_id);
  if not found then raise exception 'CHAT_RECOVERY_VERIFIED_TRANSCRIPT_REQUIRED' using errcode = '42501'; end if;
  select count(*), coalesce(max(event_id),0) into v_count, v_max
  from private.chat_mutation_events where segment < v_active.segment;
  if (v_count,v_max) is distinct from (v_operation.archived_event_count,v_operation.archived_max_event_id) then
    raise exception 'CHAT_RECOVERY_ARCHIVE_MISMATCH' using errcode = '22023';
  end if;
  v_boundary := private.chat_recovery_check_cursor(v_active, v_promotion.owner_user_id, v_promotion.checkpoint_cursor);
  perform private.chat_dr1_assert_promotion_cut(v_promotion, v_active, v_boundary);
  if v_operation.phase = 'validation' then
    update private.chat_dr2_operations set phase = 'ready_held' where operation_id = p_operation_id;
    insert into private.chat_dr2_audit(operation_id, action,evidence)
    values (p_operation_id, 'ready_held', jsonb_build_object('verifiedTraversalId',v_promotion.recovery_id));
  end if;
  return private.chat_dr2_status(p_operation_id);
end;
$$;

create or replace function private.chat_recovery_context(p_generation_id uuid)
returns private.chat_feed_generations
language plpgsql stable
set search_path = pg_catalog
as $$
declare
  v_active private.chat_feed_generations := private.chat_feed_active_generation();
begin
  if not exists (select 1 from auth.users where id = auth.uid()) then
    raise exception 'CHAT_RECOVERY_AUTH_REQUIRED' using errcode = '42501';
  end if;
  if v_active.generation_id is null or v_active.system_identifier <> (select system_identifier::text from pg_control_system()) then
    raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
  end if;
  if p_generation_id is distinct from v_active.generation_id then
    raise exception 'CHAT_GENERATION_MISMATCH' using errcode = '22023';
  end if;
  if not private.chat_dr2_recovery_open(v_active.generation_id, v_active.target_id)
    or not exists (select 1 from private.chat_recovery_authority evidence
      where (evidence.generation_id,evidence.target_id,evidence.owner_user_id) = (v_active.generation_id,v_active.target_id,auth.uid())
      and private.chat_dr2_attested_owner(v_active.generation_id,v_active.target_id,auth.uid(),evidence.evidence_id)) then
    raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
  end if;
  return v_active;
end;
$$;

create or replace function public.rpc_chat_recovery_generation()
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_active private.chat_feed_generations := private.chat_feed_active_generation();
begin
  if not exists(select 1 from auth.users where id = auth.uid()) then
    raise exception 'CHAT_RECOVERY_AUTH_REQUIRED' using errcode = '42501';
  end if;
  if not private.chat_dr2_ordinary_open() and not private.chat_dr2_recovery_open(v_active.generation_id,v_active.target_id) then
    return jsonb_build_object('state','hold','recoveryRequired',true);
  end if;
  return jsonb_build_object('generationId',v_active.generation_id,'targetId',v_active.target_id,
    'state',case when v_active.segment = 1 then 'normal' else 'recovery_required' end,
    'recoveryRequired',v_active.segment > 1);
end;
$$;

create or replace function public.rpc_chat_mutation_page(
  p_after_txid text default '0', p_after_event_id text default '0', p_limit integer default 100
)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
begin
  if auth.uid() is null then raise exception 'chat_mutation_auth_required' using errcode = '42501'; end if;
  if not private.chat_dr2_ordinary_open() then
    raise exception 'CHAT_CLIENT_UPGRADE_REQUIRED' using errcode = 'PT426';
  end if;
  return private.chat_mutation_page_v1(p_after_txid,p_after_event_id,p_limit);
end;
$$;

create or replace function private.chat_assign_mutation_segment()
returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_active private.chat_feed_generations;
begin
  perform private.chat_dr2_lock_writable_head();
  select active_segment into strict new.segment from private.chat_feed_state where singleton for share;
  select g.* into strict v_active from private.chat_feed_generations g where g.segment = new.segment;
  if not private.chat_dr2_ordinary_open() and not private.chat_dr2_recovery_open(v_active.generation_id,v_active.target_id) then
    raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
  end if;
  new.write_xid := pg_current_xact_id();
  return new;
end;
$$;

create function public.rpc_service_chat_dr2_route_state()
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_active private.chat_feed_generations := private.chat_feed_active_generation();
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'CHAT_RECOVERY_WORKER_REQUIRED' using errcode = '42501';
  end if;
  return jsonb_build_object('state', case when private.chat_dr2_ordinary_open() then 'normal'
    when private.chat_dr2_recovery_open(v_active.generation_id,v_active.target_id) then 'upgrade_required' else 'hold' end);
end;
$$;

revoke all on function public.rpc_service_chat_dr2_route_state()
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_service_chat_dr2_route_state() to service_role;
revoke all on function private.chat_dr2_evidence_current(uuid,boolean), private.chat_dr2_worker_fences_present(),
  private.chat_dr2_lock_writable_head(),private.chat_dr2_assert_ordinary_write(),private.chat_dr2_assert_recovery_write(uuid,uuid),
  private.chat_dr2_lock_recovery(), private.chat_dr2_status(uuid), private.chat_dr2_recovery_open(uuid,uuid),
  private.chat_dr2_attested_owner(uuid,uuid,uuid,uuid), private.chat_dr2_ordinary_open(),
  private.chat_dr2_fence(uuid,uuid,uuid,uuid,uuid,text,text,bigint,bigint), private.chat_dr2_attest(uuid,text,text,timestamptz),
  private.chat_dr2_seal(uuid), private.chat_dr2_prepare(uuid), private.chat_dr2_admit_owner(uuid,uuid,uuid,text,timestamptz),
  private.chat_dr2_hold(uuid), private.chat_dr2_certify(uuid,uuid)
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator, chat_recovery_attestor;
grant execute on function private.chat_dr2_ordinary_open() to anon, authenticated, service_role, chat_recovery_operator;
grant execute on function private.chat_dr2_fence(uuid,uuid,uuid,uuid,uuid,text,text,bigint,bigint), private.chat_dr2_seal(uuid),
  private.chat_dr2_prepare(uuid), private.chat_dr2_hold(uuid), private.chat_dr2_certify(uuid,uuid)
to chat_recovery_operator;
grant execute on function private.chat_dr2_attest(uuid,text,text,timestamptz),
  private.chat_dr2_admit_owner(uuid,uuid,uuid,text,timestamptz) to chat_recovery_attestor;

commit;
