-- Bounded mobile recovery traversal. A separately verified privacy authority
-- is required for an owner, target and generation before any page is issued.
begin;

create table private.chat_recovery_authority (
  generation_id uuid not null references private.chat_feed_generations(generation_id),
  target_id uuid not null,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  evidence_id uuid not null,
  archived_event_count bigint not null check (archived_event_count >= 0),
  expires_at timestamptz not null,
  primary key (generation_id, target_id, owner_user_id)
);

create table private.chat_recovery_traversals (
  id uuid primary key default gen_random_uuid(),
  generation_id uuid not null references private.chat_feed_generations(generation_id),
  target_id uuid not null,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  auth_session_id uuid not null references auth.sessions(id) on delete cascade,
  evidence_id uuid not null,
  visibility_stamp bytea not null,
  stage text not null default 'manifest' check (stage in ('manifest', 'archive', 'catchup', 'complete')),
  page_index integer not null default 0 check (page_index >= 0),
  manifest_upper uuid,
  manifest_after uuid,
  archive_cursor text not null,
  catchup_cursor text not null,
  catchup_stop text,
  pending_ack uuid,
  pending_digest bytea,
  last_ack uuid,
  proof uuid,
  resume_cursor text,
  unique (generation_id, target_id, owner_user_id, auth_session_id, evidence_id)
);

alter table private.chat_recovery_authority enable row level security;
alter table private.chat_recovery_traversals enable row level security;
revoke all on private.chat_recovery_authority, private.chat_recovery_traversals
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;

-- Peer visibility is outside the mutation feed. Invalidate a traversal if a
-- user's hidden-peer scope changes rather than certifying a mixed projection.
create function private.chat_recovery_visibility_stamp(p_owner uuid)
returns bytea
language sql stable
set search_path = pg_catalog
as $$
  select extensions.digest(convert_to(
    coalesce(string_agg(pref.peer_user_id::text, ',' order by pref.peer_user_id), ''), 'UTF8'), 'sha256')
  from public.peer_visibility_prefs pref
  where pref.user_id = p_owner and pref.hidden;
$$;

create function private.chat_recovery_count_sealed(p_owner uuid, p_active_segment bigint)
returns bigint
language sql stable
set search_path = pg_catalog
as $$
  select count(*) from private.chat_mutation_events
  where owner_user_id = p_owner and segment < p_active_segment;
$$;

-- These projections are only for quarantined recovery staging. No attachment
-- locator, preview, encryption material, provider reference or URL is issued.
create function private.chat_recovery_entries(p_owner uuid, p_ids uuid[])
returns jsonb
language sql stable
set search_path = pg_catalog
as $$
  select coalesce(jsonb_agg(case when m.id is null then
    jsonb_build_object('messageId', requested.id, 'kind', 'remove')
  else jsonb_build_object('messageId', m.id, 'kind', 'upsert', 'message', jsonb_build_object(
    'id', m.id, 'senderId', m.sender_id, 'receiverId', m.receiver_id,
    'body', case when m.plain_text then m.text end, 'messageType', m.message_type,
    'createdAt', m.created_at, 'editedAt', m.edited_at, 'deliveredAt', m.recipient_delivered_at,
    'readAt', m.recipient_read_at, 'privateSeen', m.receiver_id = p_owner and exists (
      select 1 from private.chat_private_message_seen seen
      where (seen.owner_user_id, seen.message_id) = (p_owner, m.id)
    ), 'reactions', (select coalesce(jsonb_agg(jsonb_build_object(
      'userId', reaction.user_id, 'emoji', reaction.emoji
    ) order by reaction.user_id), '[]'::jsonb)
      from public.message_reactions reaction
      where reaction.message_id = m.id and reaction.user_id in (m.sender_id, m.receiver_id)
    ), 'mediaRequiresReauthorization', not m.plain_text
  )) end order by requested.id), '[]'::jsonb)
  from unnest(p_ids) requested(id)
  left join lateral (
    select message.*,
      (message.message_type = 'text' and not message.is_view_once and not message.view_once
      and not message.e2ee and not message.encrypted_media and message.enc is null
      and message.storage_path is null and message.audio_path is null and message.encrypted_media_path is null
      and message.media_kind is null
      -- Legacy typed media can be encoded in otherwise ordinary text rows.
      and ltrim(message.text) !~ '^(🎥 Video|Video[[:space:]]|📎|dY"Z|📍|LIVE:|date_plan::|sticker::)'
      and message.text !~* '(https?://|/storage/v1/|[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}(/|%2f))')
      is true as plain_text
    from public.messages message
    where message.id = requested.id and p_owner in (message.sender_id, message.receiver_id)
      and not message.deleted_for_all and message.deleted_at is null
      and exists (select 1 from auth.users peer
        where peer.id = case when message.sender_id = p_owner then message.receiver_id else message.sender_id end
          and peer.deleted_at is null)
      and not exists (select 1 from public.message_hides hide
        where (hide.user_id, hide.message_id) = (p_owner, message.id))
      and not exists (select 1 from public.peer_visibility_prefs pref
        where pref.user_id = p_owner and pref.hidden
          and pref.peer_user_id = case when message.sender_id = p_owner then message.receiver_id else message.sender_id end)
  ) m on true;
$$;

create function private.chat_recovery_contract_page(p_state private.chat_recovery_traversals)
returns jsonb
language plpgsql stable
set search_path = pg_catalog
as $$
declare
  v_ids uuid[];
  v_more boolean;
  v_feed jsonb;
  v_entries jsonb;
  v_events jsonb := '[]'::jsonb;
  v_manifest_after uuid;
begin
  if private.chat_recovery_visibility_stamp(p_state.owner_user_id) is distinct from p_state.visibility_stamp then
    raise exception 'CHAT_RECOVERY_VISIBILITY_CHANGED' using errcode = '42501';
  end if;
  if p_state.stage = 'manifest' then
    -- Immutable UUID keyset bounded by the maximum at H0. Inserts behind
    -- the scan and concurrent edits are covered by the active interval.
    select array_agg(id order by id) into v_ids
    from (select message.id from public.messages message
      where p_state.owner_user_id in (message.sender_id, message.receiver_id)
        and (p_state.manifest_after is null or message.id > p_state.manifest_after)
        and message.id <= p_state.manifest_upper
      order by message.id limit 17) as candidates;
    v_more := coalesce(cardinality(v_ids) > 16, false);
    v_ids := coalesce(v_ids[1:16], array[]::uuid[]);
    v_manifest_after := v_ids[cardinality(v_ids)];
    -- A denied manifest item is represented by omission. The full owner
    -- manifest eventually replaces the old projection, including absences.
    select coalesce(jsonb_agg(entry order by ordinal), '[]'::jsonb) into v_entries
    from jsonb_array_elements(private.chat_recovery_entries(p_state.owner_user_id, v_ids))
      with ordinality as item(entry, ordinal)
    where entry->>'kind' = 'upsert';
  else
    v_feed := private.chat_recovery_mutation_page(
      p_state.generation_id,
      case when p_state.stage = 'archive' then p_state.archive_cursor else p_state.catchup_cursor end,
      case when p_state.stage = 'catchup' then p_state.catchup_stop end,
      16
    );
    v_more := (v_feed->>'hasMore')::boolean;
    select coalesce(array_agg(distinct (value->>'messageId')::uuid), array[]::uuid[]) into v_ids
      from jsonb_array_elements(v_feed->'events');
    v_entries := private.chat_recovery_entries(p_state.owner_user_id, v_ids);
    select coalesce(jsonb_agg(case when projection.entry->>'kind' = 'remove' then
        event.value || jsonb_build_object('kind', 'remove', 'peerId', null)
      else event.value end order by event.ordinal), '[]'::jsonb) into v_events
    from jsonb_array_elements(v_feed->'events') with ordinality as event(value, ordinal)
    join jsonb_array_elements(v_entries) as projection(entry)
      on projection.entry->>'messageId' = event.value->>'messageId';
  end if;
  return jsonb_build_object('entries', v_entries, 'events', v_events, 'more', v_more,
    'manifestAfter', v_manifest_after, 'nextCursor', v_feed->>'nextCursor', 'resumeCursor', v_feed->>'resumeCursor');
end;
$$;

create function public.rpc_chat_recovery_step(
  p_generation_id uuid,
  p_target_id uuid,
  p_recovery_id uuid default null,
  p_ack uuid default null
)
returns jsonb
language plpgsql volatile security definer
set search_path = pg_catalog
as $$
declare
  v_owner uuid := auth.uid();
  v_claim_session text := auth.jwt()->>'session_id';
  v_auth_session uuid;
  v_active private.chat_feed_generations;
  v_authority private.chat_recovery_authority%rowtype;
  v_state private.chat_recovery_traversals%rowtype;
  v_bounds jsonb;
  v_page jsonb;
  v_digest bytea;
  v_visibility bytea;
  v_more boolean;
  v_finished_archive boolean;
  v_issue_next boolean := false;
begin
  if v_owner is null or v_claim_session is null
    or v_claim_session !~ '^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$' then
    raise exception 'CHAT_RECOVERY_AUTH_REQUIRED' using errcode = '42501';
  end if;
  v_auth_session := v_claim_session::uuid;
  perform 1
  from auth.sessions session
  join auth.users account on account.id = session.user_id
  where (session.id, session.user_id) = (v_auth_session, v_owner)
    and account.deleted_at is null
    and (account.banned_until is null or account.banned_until <= statement_timestamp())
    and (session.not_after is null or session.not_after > statement_timestamp())
  for share of session, account;
  if not found then raise exception 'CHAT_RECOVERY_AUTH_REQUIRED' using errcode = '42501'; end if;

  perform 1 from private.chat_feed_state where singleton for share;
  v_active := private.chat_recovery_context(p_generation_id);
  if v_active.target_id is distinct from p_target_id then
    raise exception 'CHAT_GENERATION_MISMATCH' using errcode = '22023';
  end if;
  if v_active.segment <= 1 then raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501'; end if;

  select evidence.* into v_authority from private.chat_recovery_authority evidence
  where (generation_id, target_id, owner_user_id) = (p_generation_id, p_target_id, v_owner)
    and expires_at > statement_timestamp() for share;
  if not found then raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501'; end if;

  if p_recovery_id is null and p_ack is not null then
    raise exception 'CHAT_RECOVERY_INVALID_ACK' using errcode = '22023';
  end if;
  v_visibility := private.chat_recovery_visibility_stamp(v_owner);
  select traversal.* into v_state from private.chat_recovery_traversals traversal
  where (generation_id, target_id, owner_user_id, auth_session_id, evidence_id)
     = (p_generation_id, p_target_id, v_owner, v_auth_session, v_authority.evidence_id)
    and (p_recovery_id is null or id = p_recovery_id)
  for update;
  if not found then
    if p_recovery_id is not null then raise exception 'CHAT_RECOVERY_INVALID_TRAVERSAL' using errcode = '22023'; end if;
    if v_authority.archived_event_count <> private.chat_recovery_count_sealed(v_owner, v_active.segment) then
      raise exception 'CHAT_RECOVERY_ARCHIVE_INCOMPLETE' using errcode = '42501';
    end if;
    v_bounds := private.chat_recovery_start(p_generation_id);
    insert into private.chat_recovery_traversals (
      generation_id, target_id, owner_user_id, auth_session_id, evidence_id,
      visibility_stamp, manifest_upper, archive_cursor, catchup_cursor
    ) values (
      p_generation_id, p_target_id, v_owner, v_auth_session, v_authority.evidence_id, v_visibility,
      (select id from public.messages where v_owner in (sender_id, receiver_id) order by id desc limit 1),
      v_bounds->>'archiveCursor', v_bounds->>'startLiveCursor'
    ) on conflict (generation_id, target_id, owner_user_id, auth_session_id, evidence_id) do nothing;
    select traversal.* into strict v_state from private.chat_recovery_traversals traversal
    where (generation_id, target_id, owner_user_id, auth_session_id, evidence_id)
      = (p_generation_id, p_target_id, v_owner, v_auth_session, v_authority.evidence_id)
    for update;
  end if;

  if v_state.visibility_stamp <> v_visibility then
    raise exception 'CHAT_RECOVERY_VISIBILITY_CHANGED' using errcode = '42501';
  end if;
  if p_ack is not null and p_ack is distinct from v_state.last_ack then
    if p_ack is distinct from v_state.pending_ack or v_state.stage = 'complete' then
      raise exception 'CHAT_RECOVERY_INVALID_ACK' using errcode = '22023';
    end if;
    v_page := private.chat_recovery_contract_page(v_state);
    if v_state.pending_digest is distinct from extensions.digest(convert_to(v_page::text, 'UTF8'), 'sha256') then
      raise exception 'CHAT_RECOVERY_PAGE_CHANGED' using errcode = '40001';
    end if;
    v_more := (v_page->>'more')::boolean;
    v_finished_archive := v_state.stage = 'archive' and not v_more;
    if (v_finished_archive or (v_state.stage = 'catchup' and not v_more))
      and v_authority.archived_event_count <> private.chat_recovery_count_sealed(v_owner, v_active.segment) then
      raise exception 'CHAT_RECOVERY_ARCHIVE_INCOMPLETE' using errcode = '42501';
    end if;
    update private.chat_recovery_traversals set
      stage = case when v_more then v_state.stage when v_state.stage = 'manifest' then 'archive'
        when v_state.stage = 'archive' then 'catchup' else 'complete' end,
      manifest_after = case when v_state.stage = 'manifest' then (v_page->>'manifestAfter')::uuid
        else v_state.manifest_after end,
      archive_cursor = case when v_state.stage = 'archive' then v_page->>'nextCursor' else v_state.archive_cursor end,
      catchup_cursor = case when v_state.stage = 'catchup' then v_page->>'nextCursor' else v_state.catchup_cursor end,
      catchup_stop = case when v_finished_archive then private.chat_recovery_capture_live_boundary(p_generation_id)
        else v_state.catchup_stop end,
      proof = case when v_state.stage = 'catchup' and not v_more then gen_random_uuid() end,
      resume_cursor = case when v_state.stage = 'catchup' and not v_more then v_page->>'resumeCursor' end,
      page_index = page_index + 1, pending_ack = null, pending_digest = null, last_ack = p_ack
    where id = v_state.id returning * into strict v_state;
    v_issue_next := true;
  end if;

  if v_state.stage = 'complete' then
    if private.chat_recovery_visibility_stamp(v_owner) is distinct from v_state.visibility_stamp then
      raise exception 'CHAT_RECOVERY_VISIBILITY_CHANGED' using errcode = '42501';
    end if;
    if v_state.resume_cursor is null or
      v_authority.archived_event_count <> private.chat_recovery_count_sealed(v_owner, v_active.segment) then
      raise exception 'CHAT_RECOVERY_ARCHIVE_INCOMPLETE' using errcode = '42501';
    end if;
    return jsonb_build_object('recoveryId', v_state.id, 'generationId', p_generation_id,
      'targetId', p_target_id, 'pageIndex', v_state.page_index, 'stage', 'complete',
      'proof', v_state.proof, 'resumeCursor', v_state.resume_cursor);
  end if;

  if v_page is null or v_issue_next then v_page := private.chat_recovery_contract_page(v_state); end if;
  if octet_length(v_page::text) > 262144 then
    raise exception 'CHAT_RECOVERY_PAGE_TOO_LARGE' using errcode = '54000';
  end if;
  v_digest := extensions.digest(convert_to(v_page::text, 'UTF8'), 'sha256');
  if v_state.pending_ack is null or v_digest is distinct from v_state.pending_digest then
    update private.chat_recovery_traversals set pending_ack = gen_random_uuid(), pending_digest = v_digest
      where id = v_state.id returning * into strict v_state;
  end if;
  return jsonb_build_object('recoveryId', v_state.id, 'generationId', p_generation_id,
    'targetId', p_target_id, 'pageIndex', v_state.page_index, 'stage', v_state.stage,
    'pageAck', v_state.pending_ack, 'entries', v_page->'entries', 'events', v_page->'events');
end;
$$;

revoke all on function private.chat_recovery_visibility_stamp(uuid),
  private.chat_recovery_count_sealed(uuid,bigint), private.chat_recovery_entries(uuid,uuid[]),
  private.chat_recovery_contract_page(private.chat_recovery_traversals)
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;

revoke all on function public.rpc_chat_recovery_step(uuid,uuid,uuid,uuid)
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;
grant execute on function public.rpc_chat_recovery_step(uuid,uuid,uuid,uuid) to authenticated;

commit;
