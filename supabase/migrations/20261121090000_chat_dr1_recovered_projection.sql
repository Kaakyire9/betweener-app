-- Owner-scoped conversation reconstruction and a normal v2 handoff. This
-- migration does not advance a generation or grant recovery evidence.
begin;

create table private.chat_recovery_promotions (
  recovery_id uuid primary key references private.chat_recovery_traversals(id) on delete cascade,
  owner_user_id uuid not null,
  auth_session_id uuid not null,
  generation_id uuid not null,
  target_id uuid not null,
  checkpoint_cursor text not null,
  visibility_stamp bytea not null,
  after_peer_id uuid,
  page_index integer not null default 0 check (page_index >= 0),
  pending_ack uuid,
  pending_digest bytea,
  last_ack uuid,
  permit uuid unique,
  check ((pending_ack is null) = (pending_digest is null))
);

alter table private.chat_recovery_promotions enable row level security;
revoke all on private.chat_recovery_promotions
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;

create function private.chat_dr1_match_peers(p_owner uuid)
returns table (peer_id uuid)
language sql stable
set search_path = pg_catalog
as $$
  select distinct peer.user_id
  from (
    select id from public.profiles where user_id = p_owner
    union select p_owner
  ) as own
  join public.matches relationship on relationship.status = 'ACCEPTED'
    and own.id in (relationship.user1_id, relationship.user2_id)
  join public.profiles peer
    on case when relationship.user1_id = own.id then relationship.user2_id
      else relationship.user1_id end in (peer.id, peer.user_id)
  where peer.user_id <> p_owner;
$$;

create function private.chat_dr1_history_peers(p_owner uuid)
returns table (peer_id uuid)
language sql stable
set search_path = pg_catalog
as $$
  select receiver_id from public.messages where sender_id = p_owner and receiver_id <> p_owner
  union
  select sender_id from public.messages where receiver_id = p_owner and sender_id <> p_owner;
$$;

create function private.chat_dr1_peer_visible(p_owner uuid, p_peer uuid)
returns boolean
language sql stable
set search_path = pg_catalog
as $$
  select p_peer <> p_owner
    and exists (select 1 from auth.users where id = p_peer and deleted_at is null)
    and not exists (select 1 from public.profiles where user_id = p_peer
      and (deleted_at is not null or account_state = 'deleted'))
    and not exists (select 1 from public.peer_visibility_prefs where
      (user_id, peer_user_id) = (p_owner, p_peer) and hidden);
$$;

-- These inputs can change without a message mutation. Rehold when they change
-- instead of advancing a feed while the locally visible scope is obsolete.
create function private.chat_dr1_visibility_stamp(p_owner uuid)
returns bytea
language sql stable
set search_path = pg_catalog
as $$
  select extensions.digest(convert_to(jsonb_build_array(
    (select jsonb_agg(jsonb_build_array(peer_id, private.chat_dr1_peer_visible(p_owner, peer_id),
      private.chat_pair_can_publish(p_owner, peer_id)) order by peer_id)
      from private.chat_dr1_match_peers(p_owner)),
    (select jsonb_agg(peer_id order by peer_id) from private.chat_dr1_history_peers(p_owner)
      where not private.chat_dr1_peer_visible(p_owner, peer_id)),
    (select jsonb_agg(jsonb_build_array(peer_user_id, hidden, archived) order by peer_user_id)
      from public.peer_visibility_prefs where user_id = p_owner),
    (select jsonb_agg(jsonb_build_array(peer_id, muted, pinned) order by peer_id)
      from public.chat_prefs where user_id = p_owner),
    (select jsonb_agg(jsonb_build_array(blocker_id, blocked_id) order by blocker_id, blocked_id)
      from public.blocks where p_owner in (blocker_id, blocked_id)),
    (select share_read_receipts from private.chat_read_receipt_preferences where user_id = p_owner)
  )::text, 'UTF8'), 'sha256');
$$;

-- Thread membership and unread projection use current authorized rows. They
-- are independent of stale summary caches and of the historical event log.
create function private.chat_dr1_conversations(p_owner uuid, p_peers uuid[])
returns table (peer_id uuid, entry jsonb)
language sql stable
set search_path = pg_catalog
as $$
  select requested.peer_id,
    case when latest.id is null and allowed.can_send is not true then
      jsonb_build_object('peerId', requested.peer_id, 'removed', true)
    else jsonb_build_object('peerId', requested.peer_id, 'latestMessageId', latest.id,
      'latestAt', latest.created_at, 'unreadCount', unread.total, 'peerName', profile.label,
      'canSend', allowed.can_send, 'muted', coalesce(prefs.muted, false),
      'pinned', coalesce(prefs.pinned, false), 'archived', coalesce(visibility.archived, false),
      'blockedByMe', exists (select 1 from public.blocks
        where (blocker_id, blocked_id) = (p_owner, requested.peer_id)),
      'blockedMe', exists (select 1 from public.blocks
        where (blocker_id, blocked_id) = (requested.peer_id, p_owner))) end
  from unnest(p_peers) requested(peer_id)
  cross join lateral (select private.chat_pair_can_publish(p_owner, requested.peer_id) as can_send) allowed
  left join lateral (
    select m.id, m.created_at from public.messages m
    where ((m.sender_id, m.receiver_id) = (p_owner, requested.peer_id)
      or (m.sender_id, m.receiver_id) = (requested.peer_id, p_owner))
      and not m.deleted_for_all and m.deleted_at is null
      and not exists (select 1 from public.message_hides h
        where (h.user_id, h.message_id) = (p_owner, m.id))
    order by m.created_at desc, m.id desc limit 1
  ) latest on true
  cross join lateral (
    select count(*) as total from public.messages m
    where (m.sender_id, m.receiver_id) = (requested.peer_id, p_owner)
      and not m.deleted_for_all and m.deleted_at is null and not m.is_read
      and not exists (select 1 from public.message_hides h
        where (h.user_id, h.message_id) = (p_owner, m.id))
      and not exists (select 1 from private.chat_private_message_seen seen
        where (seen.owner_user_id, seen.message_id) = (p_owner, m.id))
  ) unread
  left join public.chat_prefs prefs on (prefs.user_id, prefs.peer_id) = (p_owner, requested.peer_id)
  left join public.peer_visibility_prefs visibility
    on (visibility.user_id, visibility.peer_user_id) = (p_owner, requested.peer_id)
  left join lateral (
    select left(nullif(btrim(full_name), ''), 120) as label
    from public.profiles where user_id = requested.peer_id order by updated_at desc, id limit 1
  ) profile on true
  where private.chat_dr1_peer_visible(p_owner, requested.peer_id);
$$;

create function private.chat_dr1_snapshot_page(p_owner uuid, p_after uuid)
returns jsonb
language sql stable
set search_path = pg_catalog
as $$
  with candidates as (
    select peer_id from private.chat_dr1_history_peers(p_owner)
    union select peer_id from private.chat_dr1_match_peers(p_owner)
  ), page as (
    select coalesce(array_agg(peer_id order by peer_id), array[]::uuid[]) as ids
    from (select peer_id from candidates where p_after is null or peer_id > p_after
      order by peer_id limit 17) page_ids
  )
  select jsonb_build_object('afterPeerId', page.ids[least(cardinality(page.ids), 16)],
    'more', cardinality(page.ids) > 16, 'conversations', (
      select coalesce(jsonb_agg(projection.entry order by projection.peer_id), '[]'::jsonb)
      from private.chat_dr1_conversations(p_owner, page.ids[1:16]) projection
      where not (projection.entry ? 'removed')))
  from page;
$$;

create function private.chat_dr1_assert_promotion_cut(
  p_state private.chat_recovery_promotions,
  p_active private.chat_feed_generations,
  p_boundary jsonb
)
returns void
language plpgsql stable
set search_path = pg_catalog
as $$
begin
  if private.chat_dr1_visibility_stamp(p_state.owner_user_id) is distinct from p_state.visibility_stamp then
    raise exception 'CHAT_RECOVERY_VISIBILITY_CHANGED' using errcode = '42501';
  end if;
  -- Read committed event rows without suppressing rows above snapshot xmin.
  -- A committed delete can already be visible in messages even if an older
  -- writer still fences ordered live delivery. Such a gap keeps Chat held.
  if exists (
    select 1 from private.chat_mutation_events event
    where (event.owner_user_id, event.segment) = (p_state.owner_user_id, p_active.segment)
      and (event.write_xid, event.event_id) >
        ((p_boundary->>'x')::xid8, (p_boundary->>'e')::bigint)
  ) then
    raise exception 'CHAT_RECOVERY_LIVE_CATCHUP_REQUIRED' using errcode = '40001';
  end if;
end;
$$;

create function public.rpc_chat_recovery_snapshot_page(
  p_generation_id uuid, p_target_id uuid, p_recovery_id uuid, p_proof uuid, p_ack uuid default null
)
returns jsonb
language plpgsql volatile security definer
set search_path = pg_catalog
as $$
declare
  v_complete jsonb;
  v_active private.chat_feed_generations;
  v_traversal private.chat_recovery_traversals%rowtype;
  v_live private.chat_recovery_live_traversals%rowtype;
  v_state private.chat_recovery_promotions%rowtype;
  v_stamp bytea;
  v_boundary jsonb;
  v_page jsonb;
  v_digest bytea;
  v_common jsonb;
begin
  if p_recovery_id is null or p_proof is null then
    raise exception 'CHAT_RECOVERY_PROOF_REQUIRED' using errcode = '42501';
  end if;
  v_complete := public.rpc_chat_recovery_step(p_generation_id, p_target_id, p_recovery_id, null);
  if v_complete->>'stage' is distinct from 'complete' or v_complete->>'proof' is distinct from p_proof::text then
    raise exception 'CHAT_RECOVERY_INVALID_PROOF' using errcode = '42501';
  end if;
  v_active := private.chat_recovery_context(p_generation_id);
  select * into strict v_traversal from private.chat_recovery_traversals where id = p_recovery_id;
  select * into v_live from private.chat_recovery_live_traversals where recovery_id = p_recovery_id for update;
  if not found or v_live.pending_ack is not null then
    raise exception 'CHAT_RECOVERY_LIVE_CATCHUP_REQUIRED' using errcode = '40001';
  end if;
  v_boundary := private.chat_recovery_check_cursor(v_active, v_traversal.owner_user_id, v_live.cursor);
  if not ((v_boundary->>'p') in ('live-start', 'live-event')
    and (v_boundary->>'s')::bigint = v_active.segment) then
    raise exception 'CHAT_INVALID_RECOVERY_CURSOR' using errcode = '22023';
  end if;
  v_stamp := private.chat_dr1_visibility_stamp(v_traversal.owner_user_id);

  select * into v_state from private.chat_recovery_promotions where recovery_id = p_recovery_id for update;
  if not found then
    if p_ack is not null then raise exception 'CHAT_RECOVERY_INVALID_ACK' using errcode = '22023'; end if;
    insert into private.chat_recovery_promotions (recovery_id, owner_user_id, auth_session_id,
      generation_id, target_id, checkpoint_cursor, visibility_stamp)
    values (p_recovery_id, v_traversal.owner_user_id, v_traversal.auth_session_id,
      p_generation_id, p_target_id, v_live.cursor, v_stamp)
    returning * into v_state;
  elsif (v_state.checkpoint_cursor, v_state.visibility_stamp) is distinct from (v_live.cursor, v_stamp) then
    if p_ack is not null then raise exception 'CHAT_RECOVERY_SNAPSHOT_RESTART' using errcode = '40001'; end if;
    update private.chat_recovery_promotions set checkpoint_cursor = v_live.cursor, visibility_stamp = v_stamp,
      page_index = 0, after_peer_id = null, pending_ack = null, pending_digest = null, last_ack = null, permit = null
    where recovery_id = p_recovery_id returning * into v_state;
  end if;
  perform private.chat_dr1_assert_promotion_cut(v_state, v_active, v_boundary);

  if p_ack is not null and p_ack is distinct from v_state.last_ack then
    if p_ack is distinct from v_state.pending_ack or v_state.permit is not null then
      raise exception 'CHAT_RECOVERY_INVALID_ACK' using errcode = '22023';
    end if;
    v_page := private.chat_dr1_snapshot_page(v_state.owner_user_id, v_state.after_peer_id);
    if extensions.digest(convert_to(v_page::text, 'UTF8'), 'sha256') is distinct from v_state.pending_digest then
      raise exception 'CHAT_RECOVERY_PAGE_CHANGED' using errcode = '40001';
    end if;
    update private.chat_recovery_promotions set after_peer_id = (v_page->>'afterPeerId')::uuid,
      page_index = page_index + 1, last_ack = pending_ack, pending_ack = null, pending_digest = null,
      permit = case when not (v_page->>'more')::boolean then gen_random_uuid() end
    where recovery_id = p_recovery_id returning * into v_state;
  end if;

  v_common := jsonb_build_object('generationId', p_generation_id, 'targetId', p_target_id,
    'recoveryId', p_recovery_id, 'proof', p_proof, 'pageIndex', v_state.page_index,
    'checkpointCursor', v_state.checkpoint_cursor);
  if v_state.permit is not null then
    perform private.chat_dr1_assert_promotion_cut(v_state, v_active, v_boundary);
    return v_common || jsonb_build_object('stage', 'promotion_ready', 'permit', v_state.permit,
      'cursor', private.chat_recovery_sign_cursor(v_active, v_state.owner_user_id, 'normal-v2:' || v_state.permit::text,
        v_active.segment, (v_boundary->>'x')::xid8, (v_boundary->>'e')::bigint),
      'shareReadReceipts', public.rpc_get_chat_read_receipt_preference());
  end if;

  v_page := private.chat_dr1_snapshot_page(v_state.owner_user_id, v_state.after_peer_id);
  v_digest := extensions.digest(convert_to(v_page::text, 'UTF8'), 'sha256');
  if v_state.pending_ack is null or v_state.pending_digest is distinct from v_digest then
    update private.chat_recovery_promotions set pending_ack = gen_random_uuid(), pending_digest = v_digest
    where recovery_id = p_recovery_id returning * into v_state;
  end if;
  return v_common || jsonb_build_object('stage', 'snapshot', 'pageAck', v_state.pending_ack,
    'conversations', v_page->'conversations');
end;
$$;

-- The permit is necessary but never sufficient. It is bound to the verified
-- owner, current Auth session, target, generation and unrevoked evidence.
create function private.chat_recovery_check_promoted_session(
  p_generation_id uuid, p_target_id uuid, p_permit uuid
)
returns private.chat_recovery_promotions
language plpgsql stable
set search_path = pg_catalog
as $$
declare
  v_owner uuid := auth.uid();
  v_session text := auth.jwt()->>'session_id';
  v_active private.chat_feed_generations := private.chat_recovery_context(p_generation_id);
  v_state private.chat_recovery_promotions%rowtype;
begin
  if v_owner is null or v_session is null
    or v_session !~ '^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$' then
    raise exception 'CHAT_RECOVERY_AUTH_REQUIRED' using errcode = '42501';
  end if;
  if v_active.target_id is distinct from p_target_id or v_active.segment <= 1 then
    raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
  end if;
  select promotion.* into v_state from private.chat_recovery_promotions promotion
  join private.chat_recovery_traversals traversal on traversal.id = promotion.recovery_id
  join private.chat_recovery_authority evidence
    on (evidence.generation_id, evidence.target_id, evidence.owner_user_id, evidence.evidence_id)
      = (traversal.generation_id, traversal.target_id, traversal.owner_user_id, traversal.evidence_id)
  join auth.sessions session on (session.id, session.user_id) = (promotion.auth_session_id, promotion.owner_user_id)
  join auth.users account on account.id = session.user_id
  where (promotion.permit, promotion.owner_user_id, promotion.auth_session_id, promotion.generation_id, promotion.target_id)
    = (p_permit, v_owner, v_session::uuid, p_generation_id, p_target_id)
    and evidence.expires_at > statement_timestamp()
    and account.deleted_at is null
    and (account.banned_until is null or account.banned_until <= statement_timestamp())
    and (session.not_after is null or session.not_after > statement_timestamp());
  if not found then raise exception 'CHAT_RECOVERY_INVALID_PERMIT' using errcode = '42501'; end if;
  if private.chat_dr1_visibility_stamp(v_owner) is distinct from v_state.visibility_stamp then
    raise exception 'CHAT_RECOVERY_VISIBILITY_CHANGED' using errcode = '42501';
  end if;
  return v_state;
end;
$$;

create function public.rpc_chat_mutation_page_v2(
  p_generation_id uuid, p_target_id uuid, p_permit uuid, p_cursor text, p_limit integer default 16
)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_state private.chat_recovery_promotions := private.chat_recovery_check_promoted_session(
    p_generation_id, p_target_id, p_permit);
  v_active private.chat_feed_generations := private.chat_recovery_context(p_generation_id);
  v_cursor jsonb := private.chat_recovery_check_cursor(v_active, v_state.owner_user_id, p_cursor);
  v_purpose text := 'normal-v2:' || p_permit::text;
  v_feed jsonb;
  v_end jsonb;
  v_entries jsonb;
  v_events jsonb;
  v_threads jsonb;
  v_projection jsonb;
  v_ids uuid[];
  v_peers uuid[];
begin
  if v_cursor->>'p' is distinct from v_purpose or (v_cursor->>'s')::bigint <> v_active.segment then
    raise exception 'CHAT_INVALID_RECOVERY_CURSOR' using errcode = '22023';
  end if;
  if p_limit is null or p_limit not between 1 and 16 then
    raise exception 'CHAT_INVALID_RECOVERY_PAGE' using errcode = '22023';
  end if;
  v_feed := private.chat_recovery_mutation_page(p_generation_id, private.chat_recovery_sign_cursor(
    v_active, v_state.owner_user_id,
    case when (v_cursor->>'e')::bigint = 0 then 'live-start' else 'live-event' end,
    v_active.segment, (v_cursor->>'x')::xid8, (v_cursor->>'e')::bigint), null, p_limit);
  v_end := private.chat_recovery_check_cursor(v_active, v_state.owner_user_id, v_feed->>'nextCursor');
  select coalesce(array_agg(distinct (value->>'messageId')::uuid), array[]::uuid[]) into v_ids
  from jsonb_array_elements(v_feed->'events');
  -- The private event coordinate is used only to recover touched owner peers.
  -- No peer outside current visibility is returned in a remove event.
  select coalesce(array_agg(distinct event.peer_user_id), array[]::uuid[]) into v_peers
  from jsonb_array_elements(v_feed->'events') item
  join private.chat_mutation_events event on (event.owner_user_id, event.segment, event.write_xid, event.event_id)
    = (v_state.owner_user_id, v_active.segment, (item->>'txid')::xid8, (item->>'eventId')::bigint);
  select coalesce(jsonb_agg(case when entry->>'kind' = 'upsert'
      and not private.chat_dr1_peer_visible(v_state.owner_user_id, case when (entry->'message'->>'senderId')::uuid = v_state.owner_user_id
        then (entry->'message'->>'receiverId')::uuid else (entry->'message'->>'senderId')::uuid end)
      then jsonb_build_object('messageId', entry->>'messageId', 'kind', 'remove') else entry end
      order by entry->>'messageId'), '[]'::jsonb)
    into v_entries from jsonb_array_elements(private.chat_recovery_entries(v_state.owner_user_id, v_ids)) entry;
  select coalesce(jsonb_agg(case when projection.entry->>'kind' = 'remove' then
    item.value || jsonb_build_object('kind', 'remove', 'peerId', null) else item.value end
    order by item.ordinal), '[]'::jsonb) into v_events
  from jsonb_array_elements(v_feed->'events') with ordinality as item(value, ordinal)
  join jsonb_array_elements(v_entries) projection(entry) on projection.entry->>'messageId' = item.value->>'messageId';
  select coalesce(jsonb_agg(projection.entry order by projection.peer_id), '[]'::jsonb) into v_threads
  from private.chat_dr1_conversations(v_state.owner_user_id, v_peers) projection;
  v_projection := jsonb_build_object('generationId', p_generation_id, 'targetId', p_target_id,
    'events', v_events, 'entries', v_entries, 'conversations', v_threads, 'hasMore', v_feed->'hasMore',
    'nextCursor', private.chat_recovery_sign_cursor(v_active, v_state.owner_user_id, v_purpose,
      v_active.segment, (v_end->>'x')::xid8, (v_end->>'e')::bigint));
  if octet_length(v_projection::text) > 262144 then
    raise exception 'CHAT_RECOVERY_PAGE_TOO_LARGE' using errcode = '54000';
  end if;
  return v_projection;
end;
$$;

revoke all on function private.chat_dr1_match_peers(uuid), private.chat_dr1_history_peers(uuid),
  private.chat_dr1_peer_visible(uuid,uuid), private.chat_dr1_visibility_stamp(uuid),
  private.chat_dr1_conversations(uuid,uuid[]), private.chat_dr1_snapshot_page(uuid,uuid),
  private.chat_dr1_assert_promotion_cut(private.chat_recovery_promotions,private.chat_feed_generations,jsonb),
  private.chat_recovery_check_promoted_session(uuid,uuid,uuid)
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;
revoke all on function public.rpc_chat_recovery_snapshot_page(uuid,uuid,uuid,uuid,uuid),
  public.rpc_chat_mutation_page_v2(uuid,uuid,uuid,text,integer)
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;
grant execute on function public.rpc_chat_recovery_snapshot_page(uuid,uuid,uuid,uuid,uuid),
  public.rpc_chat_mutation_page_v2(uuid,uuid,uuid,text,integer) to authenticated;

commit;
