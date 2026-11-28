-- An invalidation stream carries identities only. The participant policies on
-- messages and related tables still govern every canonical hydration read.
begin;

create table private.chat_mutation_events (
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  peer_user_id uuid not null,
  message_id uuid not null,
  write_xid xid8 not null default pg_current_xact_id(),
  event_id bigint generated always as identity,
  visibility_change boolean not null default false,
  primary key (owner_user_id, write_xid, event_id),
  check (owner_user_id <> peer_user_id)
);

alter table private.chat_mutation_events enable row level security;
revoke all on private.chat_mutation_events from public, anon, authenticated, service_role;
revoke all on sequence private.chat_mutation_events_event_id_seq from public, anon, authenticated, service_role;

create function private.chat_record_pair_mutation(
  p_sender_id uuid,
  p_receiver_id uuid,
  p_message_id uuid
)
returns void
language sql
set search_path = pg_catalog
as $$
  insert into private.chat_mutation_events(owner_user_id, peer_user_id, message_id)
  select owner_id, peer_id, p_message_id
  from (values (p_sender_id, p_receiver_id), (p_receiver_id, p_sender_id)) pair(owner_id, peer_id)
  where owner_id is not null and peer_id is not null and owner_id <> peer_id
    and exists (select 1 from auth.users account where account.id = owner_id);
$$;

create function private.chat_capture_message_mutation()
returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if tg_op = 'UPDATE' and new is not distinct from old then
    return null;
  end if;
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and
    (old.sender_id, old.receiver_id, old.id) is distinct from (new.sender_id, new.receiver_id, new.id)) then
    perform private.chat_record_pair_mutation(old.sender_id, old.receiver_id, old.id);
  end if;
  if tg_op <> 'DELETE' then
    perform private.chat_record_pair_mutation(new.sender_id, new.receiver_id, new.id);
  end if;
  return null;
end;
$$;

create function private.chat_capture_related_mutation()
returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_message_id uuid;
  v_old_message_id uuid;
begin
  if tg_op = 'UPDATE' and new is not distinct from old then
    return null;
  end if;
  if tg_op <> 'INSERT' then v_old_message_id := old.message_id; end if;
  if tg_op <> 'DELETE' then v_message_id := new.message_id; end if;

  perform private.chat_record_pair_mutation(message.sender_id, message.receiver_id, message.id)
  from public.messages message
  where message.id in (v_message_id, v_old_message_id);
  return null;
end;
$$;

create function private.chat_record_visibility_mutation(p_owner_id uuid, p_message_id uuid)
returns void
language sql
set search_path = pg_catalog
as $$
  insert into private.chat_mutation_events(owner_user_id, peer_user_id, message_id, visibility_change)
  select p_owner_id,
    case when message.sender_id = p_owner_id then message.receiver_id else message.sender_id end,
    message.id,
    true
  from public.messages message
  where message.id = p_message_id
    and p_owner_id in (message.sender_id, message.receiver_id)
    and message.sender_id <> message.receiver_id
    and exists (select 1 from auth.users account where account.id = p_owner_id);
$$;

create function private.chat_capture_visibility_mutation()
returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if tg_op = 'UPDATE' and new is not distinct from old then
    return null;
  end if;
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and
    (old.user_id, old.message_id) is distinct from (new.user_id, new.message_id)) then
    perform private.chat_record_visibility_mutation(old.user_id, old.message_id);
  end if;
  if tg_op <> 'DELETE' then
    perform private.chat_record_visibility_mutation(new.user_id, new.message_id);
  end if;
  return null;
end;
$$;

revoke all on function private.chat_record_pair_mutation(uuid,uuid,uuid),
  private.chat_capture_message_mutation(), private.chat_capture_related_mutation(),
  private.chat_record_visibility_mutation(uuid,uuid), private.chat_capture_visibility_mutation()
from public, anon, authenticated, service_role;

create trigger chat_m15_capture_message_mutation after insert or update or delete on public.messages
for each row execute function private.chat_capture_message_mutation();

create trigger chat_m15_capture_reaction_mutation after insert or update or delete on public.message_reactions
for each row execute function private.chat_capture_related_mutation();

create trigger chat_m15_capture_view_once_mutation after insert or delete on public.message_views
for each row execute function private.chat_capture_related_mutation();

create trigger chat_m15_capture_visibility_mutation after insert or update or delete on public.message_hides
for each row execute function private.chat_capture_visibility_mutation();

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
  v_owner_id uuid := auth.uid();
  v_after_xid xid8;
  v_after_event bigint;
  v_xid_horizon xid8 := pg_snapshot_xmin(pg_current_snapshot());
  v_result jsonb;
begin
  if v_owner_id is null then
    raise exception 'chat_mutation_auth_required' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 200
    or p_after_txid is null or p_after_txid !~ '^(0|[1-9][0-9]{0,19})$'
    or p_after_event_id is null or p_after_event_id !~ '^(0|[1-9][0-9]{0,18})$' then
    raise exception 'chat_mutation_invalid_page' using errcode = '22023';
  end if;

  begin
    v_after_xid := p_after_txid::xid8;
    v_after_event := p_after_event_id::bigint;
  exception when numeric_value_out_of_range or invalid_text_representation then
    raise exception 'chat_mutation_invalid_cursor' using errcode = '22023';
  end;
  if (v_after_xid = '0'::xid8) <> (v_after_event = 0) then
    raise exception 'chat_mutation_invalid_cursor' using errcode = '22023';
  end if;
  if v_after_event <> 0 and not exists (
      select 1 from private.chat_mutation_events anchor
      where anchor.owner_user_id = v_owner_id and anchor.write_xid = v_after_xid
        and anchor.event_id = v_after_event
    ) then
    return jsonb_build_object('events', '[]'::jsonb, 'hasMore', false, 'resetRequired', true);
  end if;

  -- A visible but newer committed transaction may have overtaken an older
  -- unresolved xid. Keep both behind the safe horizon until the gap resolves.
  -- Cursor parts are text so JavaScript carries the full 64-bit values.
  with page as (
    select event.write_xid, event.event_id, event.peer_user_id, event.message_id
    from private.chat_mutation_events event
    where event.owner_user_id = v_owner_id
      and (event.write_xid, event.event_id) > (v_after_xid, v_after_event)
      and event.write_xid < v_xid_horizon
      and (event.visibility_change or not exists (
        select 1 from public.message_hides hide
        where hide.user_id = event.owner_user_id and hide.message_id = event.message_id
      ))
    order by event.write_xid, event.event_id
    limit p_limit + 1
  ), enumerated as (
    select page.*, row_number() over (order by page.write_xid, page.event_id) as position
    from page
  )
  select jsonb_build_object(
    'events', coalesce(jsonb_agg(jsonb_build_object(
      'txid', enumerated.write_xid::text,
      'eventId', enumerated.event_id::text,
      'peerId', enumerated.peer_user_id,
      'messageId', enumerated.message_id
    ) order by enumerated.position) filter (where enumerated.position <= p_limit), '[]'::jsonb),
    'hasMore', count(*) > p_limit
  ) into v_result
  from enumerated;
  return v_result;
end;
$$;

revoke all on function public.rpc_chat_mutation_page(text,text,integer)
from public, anon, authenticated, service_role;
grant execute on function public.rpc_chat_mutation_page(text,text,integer) to authenticated;

-- Private seen is account state and does not write any shared receipt fields.
-- Old clients and the notification worker retain their existing counters.
create table private.chat_private_message_seen (
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  message_id uuid not null references public.messages(id) on delete cascade,
  seen_at timestamptz not null default transaction_timestamp(),
  primary key (owner_user_id, message_id)
);
create index chat_private_message_seen_message_idx on private.chat_private_message_seen(message_id);
alter table private.chat_private_message_seen enable row level security;
revoke all on private.chat_private_message_seen from public, anon, authenticated, service_role;

create function public.rpc_chat_record_private_seen(p_peer_user_id uuid, p_message_ids uuid[])
returns integer
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_owner_id uuid := auth.uid();
  v_count integer;
begin
  if v_owner_id is null then
    raise exception 'chat_private_seen_auth_required' using errcode = '42501';
  end if;
  if p_peer_user_id is null or p_peer_user_id = v_owner_id or p_message_ids is null
    or cardinality(p_message_ids) not between 1 and 200 then
    raise exception 'chat_private_seen_invalid_batch' using errcode = '22023';
  end if;

  with recorded as (
    insert into private.chat_private_message_seen (owner_user_id, message_id)
    select v_owner_id, message.id
    from public.messages message
    where message.id = any(p_message_ids) and message.sender_id = p_peer_user_id
      and message.receiver_id = v_owner_id and not message.deleted_for_all
      and not exists (select 1 from public.message_hides hide
        where hide.user_id = v_owner_id and hide.message_id = message.id)
    order by message.id
    on conflict do nothing
    returning message_id
  )
  insert into private.chat_mutation_events(owner_user_id, peer_user_id, message_id)
  select v_owner_id, p_peer_user_id, recorded.message_id from recorded;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function public.rpc_chat_private_seen(p_message_ids uuid[])
returns table (message_id uuid, seen_at timestamptz)
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_owner_id uuid := auth.uid();
begin
  if v_owner_id is null then
    raise exception 'chat_private_seen_auth_required' using errcode = '42501';
  end if;
  if p_message_ids is null or cardinality(p_message_ids) not between 1 and 200 then
    raise exception 'chat_private_seen_invalid_batch' using errcode = '22023';
  end if;
  return query
    select marker.message_id, marker.seen_at
    from private.chat_private_message_seen marker
    join public.messages message on message.id = marker.message_id
    where marker.owner_user_id = v_owner_id and message.receiver_id = v_owner_id
      and marker.message_id = any(p_message_ids) and not message.deleted_for_all
      and not exists (select 1 from public.message_hides hide
        where hide.user_id = v_owner_id and hide.message_id = message.id);
end;
$$;

create function public.rpc_chat_private_unread(p_peer_user_ids uuid[])
returns table (peer_id uuid, unread_count bigint)
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_owner_id uuid := auth.uid();
begin
  if v_owner_id is null then
    raise exception 'chat_private_seen_auth_required' using errcode = '42501';
  end if;
  if p_peer_user_ids is null or cardinality(p_peer_user_ids) not between 1 and 200 then
    raise exception 'chat_private_seen_invalid_batch' using errcode = '22023';
  end if;
  return query
    select peers.peer_id, (select count(*) from public.messages message
      where message.sender_id = peers.peer_id and message.receiver_id = v_owner_id
        and not message.deleted_for_all and not message.is_read
        and not exists (select 1 from public.message_hides hide
          where hide.user_id = v_owner_id and hide.message_id = message.id)
        and not exists (select 1 from private.chat_private_message_seen marker
          where marker.owner_user_id = v_owner_id and marker.message_id = message.id))
    from (select distinct unnest(p_peer_user_ids) as peer_id) peers
    where peers.peer_id is not null and peers.peer_id <> v_owner_id;
end;
$$;

revoke all on function public.rpc_chat_record_private_seen(uuid,uuid[]),
  public.rpc_chat_private_seen(uuid[]), public.rpc_chat_private_unread(uuid[])
from public, anon, authenticated, service_role;
grant execute on function public.rpc_chat_record_private_seen(uuid,uuid[]),
  public.rpc_chat_private_seen(uuid[]), public.rpc_chat_private_unread(uuid[]) to authenticated;

commit;
