-- Local compatibility candidate only. Legacy calls do not carry the read-time
-- preference/generation evidence required to publish a read. Keep their
-- private-seen effect while withholding both legacy and canonical public read.
-- The owner-specific legacy summary is not rewritten here: its old unread
-- count may remain stale until an independent private-unread projection exists.

begin;

-- All ordinary bridge calls require the same generation fence as the current
-- DR2 transport. Missing DR2 is an error, not permission to bypass recovery.
create function private.chat_legacy_require_normal_generation()
returns void language plpgsql security definer set search_path = pg_catalog as $$
begin
  if to_regprocedure('private.chat_dr2_assert_ordinary_write()') is null then
    raise exception 'CHAT_READ_GENERATION_UNAVAILABLE' using errcode = '42501';
  end if;
  execute 'select private.chat_dr2_assert_ordinary_write()';
end;
$$;
revoke all on function private.chat_legacy_require_normal_generation() from public, anon, authenticated, service_role;
grant execute on function private.chat_legacy_require_normal_generation() to postgres;

-- An unconditional old opt-in can arrive after a newer opt-out. Keep
-- opt-out available, but require the versioned CAS to turn sharing on again.
alter function public.rpc_set_chat_read_receipt_preference(boolean) set schema private;
revoke all on function private.rpc_set_chat_read_receipt_preference(boolean)
  from public, anon, authenticated, service_role;
do $do$
begin
  execute format('grant execute on function private.rpc_set_chat_read_receipt_preference(boolean) to %I', current_user);
end;
$do$;
create function public.rpc_set_chat_read_receipt_preference(p_share_read_receipts boolean)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := auth.uid(); preference jsonb;
begin
  if actor is null then raise exception 'chat_receipt_auth_required' using errcode = '42501'; end if;
  if p_share_read_receipts is null then raise exception 'chat_receipt_invalid_preference' using errcode = '22023'; end if;
  perform private.chat_legacy_require_normal_generation();
  if not p_share_read_receipts then
    return private.rpc_set_chat_read_receipt_preference(false);
  end if;
  preference := private.chat_read_preference_snapshot(actor);
  if not (preference->>'enabled')::boolean then
    raise exception 'CHAT_LEGACY_OPT_IN_REQUIRES_VERSIONED_CLIENT' using errcode = '0A000';
  end if;
  -- This does not write or advance the revision. A concurrent opt-out is
  -- serialized by the shared advisory lock held by the snapshot function.
  return true;
end;
$$;
revoke all on function public.rpc_set_chat_read_receipt_preference(boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_set_chat_read_receipt_preference(boolean) to authenticated;

-- Move the original privileged implementation out of the exposed schema.
-- Its owner remains chat_receipt_writer; authenticated users cannot call it.
alter function public.rpc_ack_chat_receipts(uuid, uuid[], boolean) rename to rpc_ack_chat_receipts_bmre_legacy;
alter function public.rpc_ack_chat_receipts_bmre_legacy(uuid, uuid[], boolean) set schema private;
revoke all on function private.rpc_ack_chat_receipts_bmre_legacy(uuid, uuid[], boolean)
  from public, anon, authenticated, service_role;
-- The migration owner owns the guarded and compatibility wrapper functions.
do $do$
begin
  execute format('grant usage on schema private to %I', current_user);
  execute format('grant execute on function private.rpc_ack_chat_receipts_bmre_legacy(uuid,uuid[],boolean) to %I', current_user);
end;
$do$;

-- The public legacy signature continues acknowledging recipient delivery.
-- Its p_read flag alone cannot establish the preference at qualification time.
create function public.rpc_ack_chat_receipts(
  p_peer_user_id uuid, p_message_ids uuid[], p_read boolean default false
) returns integer language plpgsql security definer set search_path = pg_catalog as $$
begin
  if p_read is null then raise exception 'chat_receipt_invalid_batch' using errcode = '22023'; end if;
  perform private.chat_legacy_require_normal_generation();
  return private.rpc_ack_chat_receipts_bmre_legacy(p_peer_user_id, p_message_ids, false);
end;
$$;
revoke all on function public.rpc_ack_chat_receipts(uuid, uuid[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_ack_chat_receipts(uuid, uuid[], boolean) to authenticated;

-- Intercept direct recipient writes as well as old SECURITY DEFINER callers.
-- Only the canonical writer may alter sender-visible read fields. Delivery-only
-- writes retain their existing normalization and authorization behavior.
create function private.chat_withhold_unverified_legacy_read()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if auth.uid() = old.receiver_id and current_user <> 'chat_receipt_writer'
    and (new.is_read, new.read_at) is distinct from (old.is_read, old.read_at) then
    new.is_read := old.is_read;
    new.read_at := old.read_at;
    new.delivered_at := old.delivered_at;
    if new is not distinct from old then return null; end if;
  end if;
  return new;
end;
$$;
revoke all on function private.chat_withhold_unverified_legacy_read() from public, anon, authenticated, service_role;
create trigger chat_m14_withhold_unverified_legacy_read
before update of is_read, read_at on public.messages
for each row execute function private.chat_withhold_unverified_legacy_read();

-- Reuse the existing authenticated private-seen API in batches, preserving
-- its owner checks, hide/deletion filters, feed writes and future guards.
create function private.chat_legacy_record_private_seen(p_message_ids uuid[], p_peer_id uuid)
returns integer language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  group_row record;
  recorded integer := 0;
begin
  if actor is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if p_peer_id = actor then raise exception 'invalid_peer' using errcode = '22023'; end if;
  perform private.chat_legacy_require_normal_generation();
  for group_row in
    select selected.sender_id, array_agg(selected.id order by selected.id) as ids
    from (
      select m.id, m.sender_id,
        (row_number() over (partition by m.sender_id order by m.id) - 1) / 200 as chunk
      from public.messages m
      where m.receiver_id = actor
        and m.sender_id <> actor
        and (p_peer_id is null or m.sender_id = p_peer_id)
        and (p_message_ids is null or m.id = any(p_message_ids))
    ) selected
    group by selected.sender_id, selected.chunk
    order by selected.sender_id, selected.chunk
  loop
    recorded := recorded + public.rpc_chat_record_private_seen(group_row.sender_id, group_row.ids);
  end loop;
  return recorded;
end;
$$;
revoke all on function private.chat_legacy_record_private_seen(uuid[], uuid)
  from public, anon, authenticated, service_role;
-- The deployed legacy functions may retain their original postgres owner.
grant usage on schema private to postgres;
grant execute on function private.chat_legacy_record_private_seen(uuid[], uuid) to postgres;

create or replace function public.rpc_mark_message_read(p_message_id uuid)
returns integer language sql security definer set search_path = pg_catalog as $$
  select private.chat_legacy_record_private_seen(array[p_message_id], null);
$$;
create or replace function public.rpc_mark_messages_read(p_message_ids uuid[])
returns integer language plpgsql security definer set search_path = pg_catalog as $$
begin
  if p_message_ids is null or cardinality(p_message_ids) = 0 then return 0; end if;
  return private.chat_legacy_record_private_seen(p_message_ids, null);
end;
$$;
create or replace function public.rpc_mark_chat_thread_read(p_peer_user_id uuid)
returns integer language plpgsql security definer set search_path = pg_catalog as $$
begin
  if p_peer_user_id is null then raise exception 'invalid_peer' using errcode = '22023'; end if;
  return private.chat_legacy_record_private_seen(null, p_peer_user_id);
end;
$$;

-- DR2 permits carry no read-time preference snapshot. Preserve the existing
-- recovery and visibility checks, but allow only delivery through this older
-- signature. Versioned public-read support for recovery remains unqualified.
do $do$
begin
  if to_regprocedure('public.rpc_chat_recovered_ack_receipts(uuid,uuid,uuid,uuid,uuid[],boolean)') is not null then
    execute $sql$
      create or replace function public.rpc_chat_recovered_ack_receipts(
        p_generation_id uuid, p_target_id uuid, p_permit uuid, p_peer_user_id uuid,
        p_message_ids uuid[], p_read boolean default false
      ) returns integer language plpgsql security definer set search_path = pg_catalog as $body$
      declare v_owner uuid := auth.uid();
      begin
        perform private.chat_recovery_check_promoted_session(p_generation_id,p_target_id,p_permit);
        perform private.chat_dr2_assert_recovery_write(p_generation_id,p_target_id);
        perform private.chat_recovery_check_promoted_session(p_generation_id,p_target_id,p_permit);
        if private.chat_dr1_peer_visible(v_owner,p_peer_user_id) is not true then
          raise exception 'CHAT_RECOVERY_VISIBILITY_CHANGED' using errcode = '42501';
        end if;
        if p_read is null then raise exception 'chat_receipt_invalid_batch' using errcode = '22023'; end if;
        return private.rpc_ack_chat_receipts(p_peer_user_id,p_message_ids,false);
      end;
      $body$;
    $sql$;
  end if;
end;
$do$;


-- Only this versioned, generation-bound path may request a public read.
create or replace function public.rpc_ack_chat_read_if_preference_unchanged(
  p_peer_user_id uuid, p_message_ids uuid[], p_expected_revision text,
  p_expected_generation uuid, p_expected_target uuid
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  recipient uuid := auth.uid();
  preference jsonb;
  current_generation jsonb;
  changed integer;
  canonical_read timestamptz;
begin
  if recipient is null then raise exception 'chat_receipt_auth_required' using errcode = '42501'; end if;
  if p_peer_user_id is null or p_peer_user_id = recipient or p_message_ids is null
    or cardinality(p_message_ids) <> 1 or p_message_ids[1] is null or p_expected_revision is null
    or p_expected_revision !~ '^(0|[1-9][0-9]{0,18})$'
    or p_expected_generation is null or p_expected_target is null then
    raise exception 'chat_receipt_invalid_batch' using errcode = '22023';
  end if;

  -- A restored database may reuse an old preference revision. Only the DR2
  -- head can bind the expected generation and target to this write.
  if to_regprocedure('private.chat_dr2_assert_ordinary_write()') is null
    or to_regprocedure('public.rpc_chat_recovery_generation()') is null then
    raise exception 'CHAT_READ_GENERATION_UNAVAILABLE' using errcode = '42501';
  end if;
  execute 'select private.chat_dr2_assert_ordinary_write()';
  execute 'select public.rpc_chat_recovery_generation()' into current_generation;
  if current_generation->>'state' is distinct from 'normal'
    or current_generation->>'generationId' is distinct from p_expected_generation::text
    or current_generation->>'targetId' is distinct from p_expected_target::text then
    return jsonb_build_object('kind', 'withheld');
  end if;
  -- Match the existing endpoint's ordering: message rows, pair, preference.
  perform m.id from public.messages m
    where m.id = any(p_message_ids) and m.sender_id = p_peer_user_id and m.receiver_id = recipient
      and not m.deleted_for_all order by m.id for no key update;
  if not found or not private.chat_pair_can_acknowledge(p_peer_user_id, recipient) then
    return jsonb_build_object('kind', 'ineligible');
  end if;
  preference := private.chat_read_preference_snapshot(recipient);
  if not (preference->>'enabled')::boolean then
    return jsonb_build_object('kind', 'privacy_suppressed');
  end if;
  if preference->>'revision' <> p_expected_revision then
    return jsonb_build_object('kind', 'withheld');
  end if;
  if exists (select 1 from public.message_hides h where h.user_id = recipient and h.message_id = p_message_ids[1]) then
    return jsonb_build_object('kind', 'ineligible');
  end if;
  select m.recipient_read_at into canonical_read from public.messages m
    where m.id = p_message_ids[1] and m.sender_id = p_peer_user_id and m.receiver_id = recipient
      and not m.deleted_for_all;
  if canonical_read is not null then
    return jsonb_build_object('kind', 'already_confirmed', 'changed', 0);
  end if;
  changed := private.rpc_ack_chat_receipts_bmre_legacy(p_peer_user_id, p_message_ids, true);
  if changed = 1 then
    return jsonb_build_object('kind', 'submitted', 'changed', 1);
  end if;
  -- A concurrent hide or other eligibility change can turn a zero-row write
  -- into a non-result. Recheck; never infer a read from a zero count.
  if exists (select 1 from public.message_hides h where h.user_id = recipient and h.message_id = p_message_ids[1]) then
    return jsonb_build_object('kind', 'ineligible');
  end if;
  select m.recipient_read_at into canonical_read from public.messages m
    where m.id = p_message_ids[1] and m.sender_id = p_peer_user_id and m.receiver_id = recipient
      and not m.deleted_for_all;
  if canonical_read is not null then
    return jsonb_build_object('kind', 'already_confirmed', 'changed', 0);
  end if;
  return jsonb_build_object('kind', 'uncertain');
end;
$$;
revoke all on function public.rpc_ack_chat_read_if_preference_unchanged(uuid,uuid[],text,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_ack_chat_read_if_preference_unchanged(uuid,uuid[],text,uuid,uuid) to authenticated;

-- Only the versioned CAS may re-enable sharing after opt-out.
create or replace function public.rpc_set_chat_read_preference_if_revision(
  p_enabled boolean, p_expected_revision text, p_expected_generation uuid, p_expected_target uuid
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare actor uuid := auth.uid(); snapshot jsonb; current_generation jsonb;
begin
  if actor is null then raise exception 'chat_receipt_auth_required' using errcode = '42501'; end if;
  if p_enabled is null or p_expected_revision is null or p_expected_revision !~ '^(0|[1-9][0-9]{0,18})$'
    or p_expected_generation is null or p_expected_target is null then
    raise exception 'chat_receipt_invalid_preference' using errcode = '22023';
  end if;
  if to_regprocedure('private.chat_dr2_assert_ordinary_write()') is null
    or to_regprocedure('public.rpc_chat_recovery_generation()') is null then
    raise exception 'CHAT_READ_GENERATION_UNAVAILABLE' using errcode = '42501';
  end if;
  execute 'select private.chat_dr2_assert_ordinary_write()';
  execute 'select public.rpc_chat_recovery_generation()' into current_generation;
  if current_generation->>'state' is distinct from 'normal'
    or current_generation->>'generationId' is distinct from p_expected_generation::text
    or current_generation->>'targetId' is distinct from p_expected_target::text then
    return jsonb_build_object('kind', 'withheld');
  end if;
  perform set_config('lock_timeout', '3s', true);
  perform pg_advisory_xact_lock(hashtextextended('chat-read-receipts:' || actor::text, 0));
  snapshot := private.chat_read_preference_snapshot(actor);
  if snapshot->>'revision' <> p_expected_revision then
    return jsonb_build_object('kind', 'conflict');
  end if;
  perform private.rpc_set_chat_read_receipt_preference(p_enabled);
  snapshot := private.chat_read_preference_snapshot(actor);
  return jsonb_build_object('kind', 'applied', 'enabled', p_enabled, 'revision', snapshot->>'revision');
end;
$$;
revoke all on function public.rpc_set_chat_read_preference_if_revision(boolean,text,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_set_chat_read_preference_if_revision(boolean,text,uuid,uuid) to authenticated;


commit;


