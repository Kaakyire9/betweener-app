-- Versioned mutation-feed storage and recovery primitives. External admission
-- must keep a restored target closed until artifact and privacy reconciliation.
begin;

create role chat_recovery_operator
  nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role chat_recovery_reader
  nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant usage on schema private to chat_recovery_operator, chat_recovery_reader;

create table private.chat_feed_generations (
  segment bigint primary key check (segment > 0),
  generation_id uuid unique not null,
  target_id uuid not null,
  system_identifier text not null,
  cursor_key bytea not null check (octet_length(cursor_key) = 32),
  activated_at timestamptz not null default clock_timestamp(),
  activated_by name not null,
  operation_id uuid unique,
  predecessor_id uuid references private.chat_feed_generations(generation_id),
  archive_sha256 text check (archive_sha256 ~ '^[0-9a-f]{64}$'),
  archived_event_count bigint check (archived_event_count >= 0),
  archived_max_event_id bigint check (archived_max_event_id >= 0),
  check (
    (segment = 1 and num_nonnulls(operation_id, predecessor_id, archive_sha256,
      archived_event_count, archived_max_event_id) = 0)
    or (segment > 1 and num_nonnulls(operation_id, predecessor_id, archive_sha256,
      archived_event_count, archived_max_event_id) = 5)
  )
);
create table private.chat_feed_state (
  singleton boolean primary key default true check (singleton),
  active_segment bigint not null references private.chat_feed_generations(segment)
);

alter table private.chat_feed_generations enable row level security;
alter table private.chat_feed_state enable row level security;
revoke all on private.chat_feed_generations, private.chat_feed_state
from public, anon, authenticated, service_role, chat_recovery_operator, chat_recovery_reader;

insert into private.chat_feed_generations
  (segment, generation_id, target_id, system_identifier, cursor_key, activated_by)
select 1, gen_random_uuid(), gen_random_uuid(), system_identifier::text,
  extensions.gen_random_bytes(32), session_user
from pg_control_system();

insert into private.chat_feed_state (active_segment) values (1);

-- Existing rows keep precisely the source XIDs and event IDs. Segment ordinals
-- order separate histories and need not imply source commit time.
alter table private.chat_mutation_events
  add column segment bigint not null default 1 references private.chat_feed_generations(segment),
  drop constraint chat_mutation_events_pkey;
alter table private.chat_mutation_events
  alter column segment drop default,
  add primary key (owner_user_id, segment, write_xid, event_id);

create function private.chat_assign_mutation_segment()
returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_system_identifier text;
begin
  -- Lock the singleton through writer commit. A stale repeatable-read writer
  -- must serialize/retry instead of inserting into an already sealed segment.
  select active_segment into strict new.segment
    from private.chat_feed_state where singleton for share;
  select system_identifier into strict v_system_identifier
    from private.chat_feed_generations where segment = new.segment;
  if v_system_identifier <> (select system_identifier::text from pg_control_system()) then
    raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
  end if;
  new.write_xid := pg_current_xact_id();
  return new;
end;
$$;

revoke all on function private.chat_assign_mutation_segment()
from public, anon, authenticated, service_role, chat_recovery_operator, chat_recovery_reader;

create trigger chat_recovery_assign_mutation_segment
before insert on private.chat_mutation_events
for each row execute function private.chat_assign_mutation_segment();

create function private.chat_activate_recovery_generation(
  p_operation_id uuid,
  p_expected_generation_id uuid,
  p_new_generation_id uuid,
  p_expected_target_id uuid,
  p_new_target_id uuid,
  p_archive_sha256 text,
  p_expected_event_count bigint,
  p_expected_max_event_id bigint
)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_active private.chat_feed_generations%rowtype;
  v_previous_operation private.chat_feed_generations%rowtype;
  v_system_identifier text;
  v_event_count bigint;
  v_max_event_id bigint;
  v_sequence_last bigint;
  v_sequence_called boolean;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'CHAT_RECOVERY_REQUIRES_READ_COMMITTED' using errcode = '25000';
  end if;
  if p_operation_id is null or p_expected_generation_id is null or p_new_generation_id is null
    or p_expected_target_id is null or p_new_target_id is null
    or p_new_generation_id = p_expected_generation_id
    or p_archive_sha256 is null or p_archive_sha256 !~ '^[0-9a-f]{64}$'
    or p_expected_event_count is null or p_expected_event_count < 0
    or p_expected_max_event_id is null or p_expected_max_event_id < 0 then
    raise exception 'CHAT_INVALID_RECOVERY_OPERATION' using errcode = '22023';
  end if;

  -- Acquire the table lock before the generation row, matching writer order.
  -- Uncommitted and prepared feed writers hold conflicting locks. The external
  -- recovery barrier must additionally quiesce writers that have not reached it.
  lock table private.chat_mutation_events in share row exclusive mode nowait;
  perform 1 from private.chat_feed_state where singleton for update;
  select generation.* into strict v_active
    from private.chat_feed_state state
    join private.chat_feed_generations generation on generation.segment = state.active_segment
    where state.singleton;
  select system_identifier::text into strict v_system_identifier from pg_control_system();

  select * into v_previous_operation from private.chat_feed_generations where operation_id = p_operation_id;
  if found then
    if v_previous_operation.segment = v_active.segment
      and (v_previous_operation.generation_id, v_previous_operation.target_id,
        v_previous_operation.system_identifier, v_previous_operation.predecessor_id,
        v_previous_operation.archive_sha256, v_previous_operation.archived_event_count,
        v_previous_operation.archived_max_event_id)
        = (p_new_generation_id, p_new_target_id, v_system_identifier, p_expected_generation_id,
          p_archive_sha256, p_expected_event_count, p_expected_max_event_id)
      and exists (select 1 from private.chat_feed_generations predecessor
        where predecessor.generation_id = p_expected_generation_id
          and predecessor.target_id = p_expected_target_id) then
      return jsonb_build_object('generationId', v_active.generation_id, 'targetId', v_active.target_id,
        'activeSegment', v_active.segment::text);
    end if;
    raise exception 'CHAT_RECOVERY_OPERATION_CONFLICT' using errcode = '22023';
  end if;
  if (v_active.generation_id, v_active.target_id) <> (p_expected_generation_id, p_expected_target_id) then
    raise exception 'CHAT_GENERATION_MISMATCH' using errcode = '22023';
  end if;

  -- Compare the verified artifact inventory against the quiescent database.
  -- The caller attests the external artifact digest and privacy reconciliation.
  select count(*), coalesce(max(event_id), 0) into v_event_count, v_max_event_id
    from private.chat_mutation_events;
  if (v_event_count, v_max_event_id) <> (p_expected_event_count, p_expected_max_event_id) then
    raise exception 'CHAT_RECOVERY_ARCHIVE_MISMATCH' using errcode = '22023';
  end if;
  select last_value, is_called into v_sequence_last, v_sequence_called
    from private.chat_mutation_events_event_id_seq;
  if v_sequence_last < v_max_event_id or (v_sequence_last = v_max_event_id and not v_sequence_called) then
    raise exception 'CHAT_RECOVERY_EVENT_SEQUENCE_UNSAFE' using errcode = '22023';
  end if;

  insert into private.chat_feed_generations
    (segment, generation_id, target_id, system_identifier, cursor_key, activated_by, operation_id,
      predecessor_id, archive_sha256, archived_event_count, archived_max_event_id)
  values (v_active.segment + 1, p_new_generation_id, p_new_target_id, v_system_identifier,
    extensions.gen_random_bytes(32), session_user, p_operation_id, p_expected_generation_id,
    p_archive_sha256, v_event_count, v_max_event_id);
  update private.chat_feed_state set active_segment = v_active.segment + 1 where singleton;

  return jsonb_build_object('generationId', p_new_generation_id, 'targetId', p_new_target_id,
    'activeSegment', (v_active.segment + 1)::text);
end;
$$;

revoke all on function private.chat_activate_recovery_generation(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint)
from public, anon, authenticated, service_role, chat_recovery_reader;
grant execute on function private.chat_activate_recovery_generation(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint)
to chat_recovery_operator;

create function private.chat_feed_active_generation()
returns private.chat_feed_generations
language sql stable
set search_path = pg_catalog
as $$
  select generation.*
  from private.chat_feed_state state
  join private.chat_feed_generations generation on generation.segment = state.active_segment
  where state.singleton;
$$;

create function public.rpc_chat_recovery_generation()
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_active private.chat_feed_generations := private.chat_feed_active_generation();
begin
  if not exists (select 1 from auth.users where id = auth.uid()) then
    raise exception 'CHAT_RECOVERY_AUTH_REQUIRED' using errcode = '42501';
  end if;
  if v_active.generation_id is null
    or v_active.system_identifier <> (select system_identifier::text from pg_control_system()) then
    return jsonb_build_object('state', 'hold', 'recoveryRequired', true);
  end if;
  return jsonb_build_object('generationId', v_active.generation_id, 'targetId', v_active.target_id,
    'state', case when v_active.segment = 1 then 'normal' else 'recovery_required' end,
    'recoveryRequired', v_active.segment > 1);
end;
$$;

revoke all on function public.rpc_chat_recovery_generation() from public, anon, authenticated, service_role;
grant execute on function public.rpc_chat_recovery_generation() to authenticated;

create function private.chat_recovery_context(p_generation_id uuid)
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
  if v_active.generation_id is null
    or v_active.system_identifier <> (select system_identifier::text from pg_control_system()) then
    raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
  end if;
  if p_generation_id is distinct from v_active.generation_id then
    raise exception 'CHAT_GENERATION_MISMATCH' using errcode = '22023';
  end if;
  return v_active;
end;
$$;

create function private.chat_recovery_sign_cursor(
  p_active private.chat_feed_generations,
  p_owner_id uuid,
  p_purpose text,
  p_segment bigint,
  p_xid xid8,
  p_event_id bigint,
  p_upper_xid xid8 default null
)
returns text
language sql immutable
set search_path = pg_catalog
as $$
  select encode(payload, 'hex') || '.' || encode(extensions.hmac(payload, p_active.cursor_key, 'sha256'), 'hex')
  from (select convert_to(jsonb_build_object(
    'g', p_active.generation_id, 't', p_active.target_id, 'o', p_owner_id, 'p', p_purpose,
    's', p_segment::text, 'x', p_xid::text, 'e', p_event_id::text, 'u', p_upper_xid::text
  )::text, 'UTF8') as payload) cursor_payload;
$$;

create function private.chat_recovery_check_cursor(
  p_active private.chat_feed_generations,
  p_owner_id uuid,
  p_cursor text
)
returns jsonb
language plpgsql stable
set search_path = pg_catalog
as $$
declare
  v_payload bytea;
  v_expected_mac bytea;
  v_cursor jsonb;
begin
  if p_cursor is null or octet_length(p_cursor) > 1089
    or p_cursor !~ '^([0-9a-f]{2})+[.][0-9a-f]{64}$' then
    raise exception 'CHAT_INVALID_RECOVERY_CURSOR' using errcode = '22023';
  end if;
  v_payload := decode(split_part(p_cursor, '.', 1), 'hex');
  v_expected_mac := extensions.hmac(v_payload, p_active.cursor_key, 'sha256');
  -- Compare blinded MACs rather than exposing a prefix of the expected MAC.
  if extensions.hmac(v_expected_mac, p_active.cursor_key, 'sha256') <>
    extensions.hmac(decode(split_part(p_cursor, '.', 2), 'hex'), p_active.cursor_key, 'sha256') then
    raise exception 'CHAT_INVALID_RECOVERY_CURSOR' using errcode = '22023';
  end if;
  v_cursor := convert_from(v_payload, 'UTF8')::jsonb;
  if (v_cursor->>'g', v_cursor->>'t', v_cursor->>'o') is distinct from
    (p_active.generation_id::text, p_active.target_id::text, p_owner_id::text) then
    raise exception 'CHAT_INVALID_RECOVERY_CURSOR' using errcode = '22023';
  end if;
  return v_cursor;
end;
$$;

create function private.chat_recovery_start(p_generation_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_active private.chat_feed_generations := private.chat_recovery_context(p_generation_id);
  v_owner_id uuid := auth.uid();
begin
  return jsonb_build_object('generationId', v_active.generation_id,
    'archiveCursor', private.chat_recovery_sign_cursor(v_active, v_owner_id, 'archive-start', 0, '0'::xid8, 0),
    'startLiveCursor', private.chat_recovery_sign_cursor(v_active, v_owner_id, 'catchup-start',
      v_active.segment, pg_snapshot_xmin(pg_current_snapshot()), 0));
end;
$$;

create function private.chat_recovery_capture_live_boundary(p_generation_id uuid)
returns text
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_active private.chat_feed_generations := private.chat_recovery_context(p_generation_id);
begin
  return private.chat_recovery_sign_cursor(v_active, auth.uid(), 'catchup-stop',
    v_active.segment, pg_snapshot_xmin(pg_current_snapshot()), 0);
end;
$$;

create function private.chat_recovery_mutation_page(
  p_generation_id uuid,
  p_cursor text,
  p_stop_cursor text default null,
  p_limit integer default 100
)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_active private.chat_feed_generations := private.chat_recovery_context(p_generation_id);
  v_owner_id uuid := auth.uid();
  v_cursor jsonb := private.chat_recovery_check_cursor(v_active, v_owner_id, p_cursor);
  v_purpose text := v_cursor->>'p';
  v_after_segment bigint := (v_cursor->>'s')::bigint;
  v_after_xid xid8 := (v_cursor->>'x')::xid8;
  v_after_event_id bigint := (v_cursor->>'e')::bigint;
  v_snapshot_horizon xid8 := pg_snapshot_xmin(pg_current_snapshot());
  v_stop jsonb;
  v_stop_xid xid8;
  v_archive boolean := v_purpose in ('archive-start', 'archive-event');
  v_catchup boolean := v_purpose in ('catchup-start', 'catchup-event');
  v_segment_floor bigint;
  v_segment_ceiling bigint;
  v_event_purpose text;
  v_result jsonb;
begin
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception 'CHAT_INVALID_RECOVERY_PAGE' using errcode = '22023';
  end if;
  if not (v_archive or v_catchup or v_purpose in ('live-start', 'live-event'))
    or v_catchup <> (p_stop_cursor is not null) then
    raise exception 'CHAT_INVALID_RECOVERY_CURSOR' using errcode = '22023';
  end if;
  if v_catchup then
    v_stop := private.chat_recovery_check_cursor(v_active, v_owner_id, p_stop_cursor);
    v_stop_xid := (v_stop->>'x')::xid8;
    if v_stop->>'p' <> 'catchup-stop' or v_stop->>'s' <> v_active.segment::text
      or v_stop_xid < v_after_xid
      or (v_purpose = 'catchup-event' and v_cursor->>'u' is distinct from v_stop->>'x') then
      raise exception 'CHAT_INVALID_RECOVERY_CURSOR' using errcode = '22023';
    end if;
    if v_stop_xid > v_snapshot_horizon then
      raise exception 'CHAT_RECOVERY_BOUNDARY_NOT_VISIBLE' using errcode = '40001';
    end if;
  end if;
  if v_after_event_id <> 0 and not exists (
    select 1 from private.chat_mutation_events event
    where (event.owner_user_id, event.segment, event.write_xid, event.event_id) =
          (v_owner_id, v_after_segment, v_after_xid, v_after_event_id)
  ) then
    raise exception 'CHAT_INVALID_RECOVERY_CURSOR' using errcode = '22023';
  end if;

  v_segment_floor := case when v_archive then v_after_segment else v_active.segment end;
  v_segment_ceiling := case when v_archive then v_active.segment - 1 else v_active.segment end;
  v_event_purpose := case when v_archive then 'archive-event' when v_catchup then 'catchup-event' else 'live-event' end;

  with page as (
    select event.segment, event.write_xid, event.event_id, event.peer_user_id, event.message_id
    from private.chat_mutation_events event
    where event.owner_user_id = v_owner_id
      and event.segment between v_segment_floor and v_segment_ceiling
      and (event.segment, event.write_xid, event.event_id) >
        (v_after_segment, v_after_xid, v_after_event_id)
      and (v_archive or event.write_xid < coalesce(v_stop_xid, v_snapshot_horizon))
    order by event.segment, event.write_xid, event.event_id
    limit p_limit + 1
  ), projected as (
    select page.*, row_number() over (order by page.segment, page.write_xid, page.event_id) as position,
      exists (
        select 1 from public.messages message
        where message.id = page.message_id and not message.deleted_for_all
          and ((message.sender_id, message.receiver_id) = (v_owner_id, page.peer_user_id)
            or (message.receiver_id, message.sender_id) = (v_owner_id, page.peer_user_id))
          and not exists (select 1 from public.message_hides hide
            where (hide.user_id, hide.message_id) = (v_owner_id, page.message_id))
      ) as visible
    from page
  )
  select jsonb_build_object('generationId', v_active.generation_id,
    'events', coalesce(jsonb_agg(jsonb_build_object('segment', projected.segment::text,
      'txid', projected.write_xid::text, 'eventId', projected.event_id::text, 'messageId', projected.message_id,
      'peerId', case when projected.visible then projected.peer_user_id else null end,
      'kind', case when projected.visible then 'invalidate' else 'remove' end
    ) order by projected.position) filter (where projected.position <= p_limit), '[]'::jsonb),
    'nextCursor', coalesce((select private.chat_recovery_sign_cursor(v_active, v_owner_id, v_event_purpose,
      segment, write_xid, event_id, v_stop_xid)
      from projected where position <= p_limit order by position desc limit 1), p_cursor),
    'hasMore', count(*) > p_limit,
    'complete', (v_archive or v_catchup) and count(*) <= p_limit,
    'resumeCursor', case when v_catchup and count(*) <= p_limit then private.chat_recovery_sign_cursor(
      v_active, v_owner_id, 'live-start', v_active.segment, v_stop_xid, 0) end
  ) into v_result
  from projected;
  return v_result;
end;
$$;

revoke all on function private.chat_feed_active_generation(),
  private.chat_recovery_context(uuid),
  private.chat_recovery_sign_cursor(private.chat_feed_generations,uuid,text,bigint,xid8,bigint,xid8),
  private.chat_recovery_check_cursor(private.chat_feed_generations,uuid,text),
  private.chat_recovery_start(uuid),
  private.chat_recovery_capture_live_boundary(uuid),
  private.chat_recovery_mutation_page(uuid,text,text,integer)
from public, anon, authenticated, service_role, chat_recovery_operator, chat_recovery_reader;

grant execute on function private.chat_recovery_start(uuid),
  private.chat_recovery_capture_live_boundary(uuid),
  private.chat_recovery_mutation_page(uuid,text,text,integer)
to chat_recovery_reader;

-- Preserve the exact healthy-cluster signature and implementation behind an
-- explicit recovery guard. The prior body is private and has no client grants.
alter function public.rpc_chat_mutation_page(text,text,integer) set schema private;
alter function private.rpc_chat_mutation_page(text,text,integer) rename to chat_mutation_page_v1;
revoke all on function private.chat_mutation_page_v1(text,text,integer)
from public, anon, authenticated, service_role, chat_recovery_operator, chat_recovery_reader;

create function public.rpc_chat_mutation_page(
  p_after_txid text default '0',
  p_after_event_id text default '0',
  p_limit integer default 100
)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_active private.chat_feed_generations := private.chat_feed_active_generation();
begin
  if auth.uid() is null then
    raise exception 'chat_mutation_auth_required' using errcode = '42501';
  end if;
  if v_active.segment is distinct from 1::bigint
    or v_active.system_identifier <> (select system_identifier::text from pg_control_system()) then
    raise exception 'CHAT_CLIENT_UPGRADE_REQUIRED' using errcode = '42501';
  end if;
  return private.chat_mutation_page_v1(p_after_txid, p_after_event_id, p_limit);
end;
$$;

revoke all on function public.rpc_chat_mutation_page(text,text,integer)
from public, anon, authenticated, service_role;
grant execute on function public.rpc_chat_mutation_page(text,text,integer) to authenticated;

commit;
