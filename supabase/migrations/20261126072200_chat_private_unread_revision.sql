-- Local candidate only. The private unread count and this per-owner revision
-- are read in the same statement snapshot. All relevant writes bump the
-- revision in the transaction that changes unread membership.
begin;

-- A completed account-deletion job retains the last revision as a tombstone.
-- Without that infrastructure a reactivated account could reuse an old value.
do $$
begin
  if to_regclass('private.chat_read_preference_cleanup_jobs') is null
    or not exists (select 1 from pg_catalog.pg_attribute where attrelid=to_regclass('private.chat_read_preference_cleanup_jobs')
      and attname='expected_unread_revision' and not attisdropped) then
    raise exception 'CHAT_UNREAD_CLEANUP_INFRASTRUCTURE_REQUIRED';
  end if;
end;
$$;

create table private.chat_private_unread_revision (
  owner_user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null check (revision > 0)
);
alter table private.chat_private_unread_revision enable row level security;
revoke all on private.chat_private_unread_revision from public, anon, authenticated, service_role;

create function private.chat_bump_private_unread_revision(p_owners uuid[])
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare v_owner uuid; v_floor bigint;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'CHAT_UNREAD_REQUIRES_READ_COMMITTED' using errcode = '25000';
  end if;
  for v_owner in select distinct owner_id from unnest(p_owners) as owner_id where owner_id is not null order by owner_id loop
    -- Cleanup takes the same lock after the preference lock, so a qualifying
    -- write cannot recreate a lower revision after the ledger is removed.
    perform pg_advisory_xact_lock(hashtextextended('chat-unread-revision:' || v_owner::text, 0));
    if not exists (select 1 from auth.users account where account.id=v_owner and account.deleted_at is null) then
      continue;
    end if;
    select coalesce(max(expected_unread_revision),0) into v_floor
      from private.chat_read_preference_cleanup_jobs where owner_id=v_owner and state='completed';
    insert into private.chat_private_unread_revision(owner_user_id, revision) values (v_owner,v_floor+1)
    on conflict (owner_user_id) do update
      set revision = greatest(private.chat_private_unread_revision.revision,v_floor)+1;
  end loop;
end;
$$;

create function private.chat_private_unread_message_changed()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'UPDATE' and (old.sender_id, old.receiver_id, old.is_read, old.deleted_for_all)
    is not distinct from (new.sender_id, new.receiver_id, new.is_read, new.deleted_for_all) then
    return null;
  end if;
  if tg_op = 'INSERT' then
    perform private.chat_bump_private_unread_revision(array[new.receiver_id]);
  elsif tg_op = 'DELETE' then
    perform private.chat_bump_private_unread_revision(array[old.receiver_id]);
  else
    perform private.chat_bump_private_unread_revision(array[old.receiver_id, new.receiver_id]);
  end if;
  return null;
end;
$$;

create function private.chat_private_unread_owner_changed()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare old_owner uuid; new_owner uuid;
begin
  if tg_table_name = 'message_hides' then
    if tg_op <> 'INSERT' then old_owner := old.user_id; end if;
    if tg_op <> 'DELETE' then new_owner := new.user_id; end if;
  else
    if tg_op <> 'INSERT' then old_owner := old.owner_user_id; end if;
    if tg_op <> 'DELETE' then new_owner := new.owner_user_id; end if;
  end if;
  perform private.chat_bump_private_unread_revision(array[old_owner, new_owner]);
  return null;
end;
$$;

revoke all on function private.chat_bump_private_unread_revision(uuid[]),
  private.chat_private_unread_message_changed(), private.chat_private_unread_owner_changed()
  from public, anon, authenticated, service_role;
create trigger chat_private_unread_revision_message
  after insert or update or delete on public.messages
  for each row execute function private.chat_private_unread_message_changed();
create trigger chat_private_unread_revision_hide
  after insert or update or delete on public.message_hides
  for each row execute function private.chat_private_unread_owner_changed();
create trigger chat_private_unread_revision_seen
  after insert or update or delete on private.chat_private_message_seen
  for each row execute function private.chat_private_unread_owner_changed();

-- This endpoint deliberately fails closed without the recovery head: a
-- revision can be reused after a restore and is meaningful only in its epoch.
create function public.rpc_chat_private_unread_snapshot(
  p_peer_user_ids uuid[], p_expected_generation uuid, p_expected_target uuid
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare v_owner uuid := auth.uid(); v_generation jsonb; v_result jsonb;
begin
  if v_owner is null then raise exception 'chat_private_seen_auth_required' using errcode = '42501'; end if;
  if p_peer_user_ids is null or cardinality(p_peer_user_ids) not between 1 and 200
    or p_expected_generation is null or p_expected_target is null then
    raise exception 'chat_private_seen_invalid_batch' using errcode = '22023';
  end if;
  if to_regprocedure('private.chat_dr2_assert_ordinary_write()') is null
    or to_regprocedure('public.rpc_chat_recovery_generation()') is null then
    raise exception 'CHAT_UNREAD_GENERATION_UNAVAILABLE' using errcode = '42501';
  end if;
  execute 'select private.chat_dr2_assert_ordinary_write()';
  execute 'select public.rpc_chat_recovery_generation()' into v_generation;
  if v_generation->>'state' is distinct from 'normal'
    or v_generation->>'generationId' is distinct from p_expected_generation::text
    or v_generation->>'targetId' is distinct from p_expected_target::text then
    raise exception 'CHAT_UNREAD_GENERATION_MISMATCH' using errcode = '42501';
  end if;
  perform 1 from auth.users where id=v_owner and deleted_at is null for share;
  if not found then raise exception 'chat_private_seen_auth_required' using errcode = '42501'; end if;
  select jsonb_build_object(
    'generationId', p_expected_generation, 'targetId', p_expected_target,
    'revision', greatest(coalesce((select revision from private.chat_private_unread_revision where owner_user_id = v_owner), 0),
      coalesce((select max(expected_unread_revision) from private.chat_read_preference_cleanup_jobs where owner_id=v_owner and state='completed'),0))::text,
    'rows', coalesce(jsonb_agg(jsonb_build_object('peerId', peers.peer_id, 'unread',
      (select count(*) from public.messages message
       where message.sender_id = peers.peer_id and message.receiver_id = v_owner
         and not message.deleted_for_all and not message.is_read
         and not exists (select 1 from public.message_hides hide
           where hide.user_id = v_owner and hide.message_id = message.id)
         and not exists (select 1 from private.chat_private_message_seen seen
           where seen.owner_user_id = v_owner and seen.message_id = message.id))
    )) filter (where peers.peer_id is not null and peers.peer_id <> v_owner), '[]'::jsonb)
  ) into v_result from (select distinct unnest(p_peer_user_ids) as peer_id) peers;
  return v_result;
end;
$$;
revoke all on function public.rpc_chat_private_unread_snapshot(uuid[],uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.rpc_chat_private_unread_snapshot(uuid[],uuid,uuid) to authenticated;
commit;
