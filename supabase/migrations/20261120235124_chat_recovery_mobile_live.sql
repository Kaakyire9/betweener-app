-- Proof-bound continuation for authenticated mobile recovery. The authoritative
-- history and send paths remain governed by their existing admission contracts.
begin;

create table private.chat_recovery_live_traversals (
  recovery_id uuid primary key references private.chat_recovery_traversals(id) on delete cascade,
  cursor text not null,
  page_index integer not null check (page_index > 0),
  pending_cursor text,
  pending_ack uuid,
  pending_range bytea,
  pending_digest bytea,
  last_ack uuid,
  check (num_nonnulls(pending_cursor, pending_ack, pending_range, pending_digest) in (0, 4))
);

alter table private.chat_recovery_live_traversals enable row level security;
revoke all on private.chat_recovery_live_traversals
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;

-- Keep the event range fixed across retries. Current data is projected again
-- on each request so a deletion, redaction or receipt edit can renew the ACK.
create function private.chat_recovery_live_projection(
  p_traversal private.chat_recovery_traversals,
  p_cursor text,
  p_pending_cursor text,
  p_pending_range bytea
)
returns jsonb
language plpgsql stable
set search_path = pg_catalog
as $$
declare
  v_feed jsonb;
  v_events jsonb;
  v_entries jsonb;
  v_end jsonb;
  v_end_cursor text;
  v_range bytea;
  v_ids uuid[];
begin
  if private.chat_recovery_visibility_stamp(p_traversal.owner_user_id) is distinct from p_traversal.visibility_stamp then
    raise exception 'CHAT_RECOVERY_VISIBILITY_CHANGED' using errcode = '42501';
  end if;
  v_feed := private.chat_recovery_mutation_page(p_traversal.generation_id, p_cursor, null, 16);
  v_events := v_feed->'events';
  v_end_cursor := v_feed->>'nextCursor';
  if p_pending_cursor is not null then
    v_end := private.chat_recovery_check_cursor(
      private.chat_recovery_context(p_traversal.generation_id), p_traversal.owner_user_id, p_pending_cursor);
    select coalesce(jsonb_agg(item.value order by item.ordinal), '[]'::jsonb) into v_events
    from jsonb_array_elements(v_events) with ordinality as item(value, ordinal)
    where ((item.value->>'segment')::bigint, (item.value->>'txid')::xid8, (item.value->>'eventId')::bigint)
      <= ((v_end->>'s')::bigint, (v_end->>'x')::xid8, (v_end->>'e')::bigint);
    v_end_cursor := p_pending_cursor;
  end if;
  select extensions.digest(convert_to(coalesce(jsonb_agg(jsonb_build_array(
    item.value->>'segment', item.value->>'txid', item.value->>'eventId', item.value->>'messageId'
  ) order by item.ordinal), '[]'::jsonb)::text, 'UTF8'), 'sha256') into v_range
  from jsonb_array_elements(v_events) with ordinality as item(value, ordinal);
  if p_pending_cursor is not null and p_pending_range is distinct from v_range then
    raise exception 'CHAT_RECOVERY_LIVE_RANGE_CHANGED' using errcode = '42501';
  end if;
  select coalesce(array_agg(distinct (value->>'messageId')::uuid), array[]::uuid[]) into v_ids
  from jsonb_array_elements(v_events);
  v_entries := private.chat_recovery_entries(p_traversal.owner_user_id, v_ids);
  select coalesce(jsonb_agg(case when projection.entry->>'kind' = 'remove' then
    item.value || jsonb_build_object('kind', 'remove', 'peerId', null)
    else item.value end order by item.ordinal), '[]'::jsonb) into v_events
  from jsonb_array_elements(v_events) with ordinality as item(value, ordinal)
  join jsonb_array_elements(v_entries) as projection(entry)
    on projection.entry->>'messageId' = item.value->>'messageId';
  return jsonb_build_object('events', v_events, 'entries', v_entries, 'endCursor', v_end_cursor,
    'rangeDigest', encode(v_range, 'hex'));
end;
$$;

create function public.rpc_chat_recovery_live_step(
  p_generation_id uuid,
  p_target_id uuid,
  p_recovery_id uuid,
  p_proof uuid,
  p_ack uuid default null
)
returns jsonb
language plpgsql volatile security definer
set search_path = pg_catalog
as $$
declare
  v_complete jsonb;
  v_traversal private.chat_recovery_traversals%rowtype;
  v_live private.chat_recovery_live_traversals%rowtype;
  v_page jsonb;
  v_digest bytea;
  v_common jsonb;
begin
  if p_recovery_id is null or p_proof is null then
    raise exception 'CHAT_RECOVERY_PROOF_REQUIRED' using errcode = '42501';
  end if;
  -- D verifies and locks the active generation, verified Auth session, owner
  -- evidence and traversal. The definitive proof comes from its private row.
  v_complete := public.rpc_chat_recovery_step(p_generation_id, p_target_id, p_recovery_id, null);
  if v_complete->>'stage' is distinct from 'complete'
    or v_complete->>'proof' is distinct from p_proof::text then
    raise exception 'CHAT_RECOVERY_INVALID_PROOF' using errcode = '42501';
  end if;
  select * into strict v_traversal from private.chat_recovery_traversals where id = p_recovery_id;
  insert into private.chat_recovery_live_traversals (recovery_id, cursor, page_index)
  values (p_recovery_id, v_traversal.resume_cursor, v_traversal.page_index + 1)
  on conflict (recovery_id) do nothing;
  select * into strict v_live from private.chat_recovery_live_traversals
    where recovery_id = p_recovery_id for update;

  if p_ack is not null and p_ack is distinct from v_live.last_ack then
    if p_ack is distinct from v_live.pending_ack then
      raise exception 'CHAT_RECOVERY_INVALID_ACK' using errcode = '22023';
    end if;
    v_page := private.chat_recovery_live_projection(
      v_traversal, v_live.cursor, v_live.pending_cursor, v_live.pending_range);
    if extensions.digest(convert_to(v_page::text, 'UTF8'), 'sha256') is distinct from v_live.pending_digest then
      raise exception 'CHAT_RECOVERY_PAGE_CHANGED' using errcode = '40001';
    end if;
    update private.chat_recovery_live_traversals set
      cursor = pending_cursor, page_index = page_index + 1, last_ack = pending_ack,
      pending_ack = null, pending_cursor = null, pending_range = null, pending_digest = null
    where recovery_id = p_recovery_id returning * into strict v_live;
  end if;

  v_page := private.chat_recovery_live_projection(
    v_traversal, v_live.cursor, v_live.pending_cursor, v_live.pending_range);
  v_common := jsonb_build_object('generationId', p_generation_id, 'targetId', p_target_id,
    'recoveryId', p_recovery_id, 'proof', p_proof, 'pageIndex', v_live.page_index);

  if jsonb_array_length(v_page->'events') = 0 then
    -- The current horizon can move after this response. Preserve the exact
    -- last acknowledged cursor, including the inclusive historical boundary.
    return v_common || jsonb_build_object('stage', 'live_idle', 'checkpointCursor', v_live.cursor);
  end if;
  if octet_length(v_page::text) > 262144 then
    raise exception 'CHAT_RECOVERY_PAGE_TOO_LARGE' using errcode = '54000';
  end if;
  v_digest := extensions.digest(convert_to(v_page::text, 'UTF8'), 'sha256');
  if v_live.pending_ack is null or v_live.pending_digest is distinct from v_digest then
    update private.chat_recovery_live_traversals set pending_cursor = v_page->>'endCursor',
      pending_range = decode(v_page->>'rangeDigest', 'hex'),
      pending_digest = v_digest, pending_ack = gen_random_uuid()
    where recovery_id = p_recovery_id returning * into strict v_live;
  end if;

  return v_common || jsonb_build_object('stage', 'live', 'pageAck', v_live.pending_ack,
    'entries', v_page->'entries', 'events', v_page->'events');
end;
$$;

revoke all on function private.chat_recovery_live_projection(private.chat_recovery_traversals,text,text,bytea)
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;

revoke all on function public.rpc_chat_recovery_live_step(uuid,uuid,uuid,uuid,uuid)
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;
grant execute on function public.rpc_chat_recovery_live_step(uuid,uuid,uuid,uuid,uuid) to authenticated;

commit;
