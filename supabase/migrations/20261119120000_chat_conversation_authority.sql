begin;

-- Existing triggers own summary writes. The two deployed summary read shapes
-- use the same projection and keep their existing return types.
revoke all on function
  public.upsert_chat_conversation_summary_from_message(uuid, uuid, uuid, integer),
  public.refresh_chat_conversation_summary(uuid, uuid),
  public.refresh_chat_conversation_summary_unchecked(uuid, uuid),
  public.trg_refresh_chat_conversation_summary_from_messages(),
  public.trg_refresh_chat_conversation_summary_from_hides(),
  public.trg_refresh_chat_conversation_summary_from_reactions()
from public, anon, authenticated;

revoke all on table public.chat_conversation_summaries from public, anon, authenticated;
revoke all on function
  public.rpc_get_chat_conversation_summaries(integer, integer),
  public.rpc_mark_chat_thread_read(uuid),
  public.rpc_mark_message_read(uuid),
  public.rpc_mark_messages_read(uuid[])
from public, anon;

create function private.enforce_chat_summary_participants()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  pair_changed boolean := tg_op = 'INSERT'
    or (new.owner_user_id, new.peer_user_id) is distinct from (old.owner_user_id, old.peer_user_id);
begin
  if new.last_message_id is not null
    and (pair_changed or new.last_message_id is distinct from old.last_message_id)
    and not exists (
      select 1 from public.messages m
      where m.id = new.last_message_id and (
        (m.sender_id, m.receiver_id) = (new.owner_user_id, new.peer_user_id)
        or (m.receiver_id, m.sender_id) = (new.owner_user_id, new.peer_user_id)
      )
    ) then
    raise exception 'chat_summary_message_not_participant' using errcode = '23514';
  end if;

  if new.last_activity_message_id is not null
    and (pair_changed or new.last_activity_message_id is distinct from old.last_activity_message_id)
    and not exists (
      select 1 from public.messages m
      where m.id = new.last_activity_message_id and (
        (m.sender_id, m.receiver_id) = (new.owner_user_id, new.peer_user_id)
        or (m.receiver_id, m.sender_id) = (new.owner_user_id, new.peer_user_id)
      )
    ) then
    raise exception 'chat_summary_activity_not_participant' using errcode = '23514';
  end if;

  -- Foreign-key SET NULL can run before the history trigger rebuilds the row.
  -- Clear detached text and any activity for an owner-hidden message.
  if new.last_message_id is null then
    new.last_message_text := null;
  end if;
  if new.last_activity_message_id is null or exists (
    select 1 from public.message_hides h
    where h.user_id = new.owner_user_id and h.message_id = new.last_activity_message_id
  ) then
    new.last_activity_kind := null;
    new.last_activity_message_id := null;
    new.last_activity_preview := null;
    new.last_activity_at := null;
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_chat_summary_participants()
from public, anon, authenticated, service_role;

create trigger enforce_chat_summary_participants
before insert or update of owner_user_id, peer_user_id, last_message_id, last_activity_message_id
on public.chat_conversation_summaries
for each row execute function private.enforce_chat_summary_participants();

-- A trusted account merge can reassign historical messages. The existing
-- message summary trigger refreshes the new pair. Retire the old projection
-- in the same transaction when a trusted reassignment changes the pair.
create function private.refresh_previous_chat_summary_pair()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  perform public.refresh_chat_conversation_summary(old.sender_id, old.receiver_id);
  perform public.refresh_chat_conversation_summary(old.receiver_id, old.sender_id);
  return null;
end;
$$;

revoke all on function private.refresh_previous_chat_summary_pair()
from public, anon, authenticated, service_role;

create trigger refresh_previous_chat_summary_pair
after update of sender_id, receiver_id on public.messages
for each row when (
  (old.sender_id, old.receiver_id) is distinct from (new.sender_id, new.receiver_id)
)
execute function private.refresh_previous_chat_summary_pair();

-- Rebuild inconsistent cached projections from surviving participant history.
do $$
declare
  pair record;
begin
  for pair in
    select s.owner_user_id, s.peer_user_id
    from public.chat_conversation_summaries s
    left join public.messages m on m.id = s.last_message_id
    left join public.messages a on a.id = s.last_activity_message_id
    where m.id is null
      or (
        (m.sender_id, m.receiver_id) <> (s.owner_user_id, s.peer_user_id)
        and (m.receiver_id, m.sender_id) <> (s.owner_user_id, s.peer_user_id)
      )
      or exists (select 1 from public.message_hides h
                 where h.user_id = s.owner_user_id and h.message_id = s.last_message_id)
      or (s.last_activity_message_id is null and s.last_activity_preview is not null)
      or (a.id is not null and (
        ((a.sender_id, a.receiver_id) <> (s.owner_user_id, s.peer_user_id)
          and (a.receiver_id, a.sender_id) <> (s.owner_user_id, s.peer_user_id))
        or exists (select 1 from public.message_hides h
                   where h.user_id = s.owner_user_id and h.message_id = a.id)
      ))
  loop
    perform public.refresh_chat_conversation_summary(pair.owner_user_id, pair.peer_user_id);
  end loop;
end;
$$;

-- History and text search share the messages SELECT boundary. A block or
-- relationship change does not remove legitimately retained participant history.
drop policy if exists "Users can view their messages" on public.messages;
alter policy messages_select_own on public.messages to authenticated;
create policy "Chat participants read visible history" on public.messages
as restrictive for select to anon, authenticated
using (
  (sender_id = (select auth.uid()) or receiver_id = (select auth.uid()))
  and not exists (
    select 1 from public.message_hides h
    where h.user_id = (select auth.uid()) and h.message_id = messages.id
  )
);

-- Validate the immutable pair for a new hide without recursively evaluating
-- messages SELECT policies that themselves consult message_hides.
create function private.can_hide_chat_message(p_message_id uuid, p_peer_id uuid)
returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1 from public.messages m
    where m.id = p_message_id and (
      (m.sender_id, m.receiver_id) = ((select auth.uid()), p_peer_id)
      or (m.receiver_id, m.sender_id) = ((select auth.uid()), p_peer_id)
    )
  );
$$;

revoke all on function private.can_hide_chat_message(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.can_hide_chat_message(uuid, uuid) to authenticated;

revoke all on public.message_hides from public, anon, authenticated;
grant select, insert on public.message_hides to authenticated;
drop policy if exists "Users can hide messages" on public.message_hides;
create policy "Chat participants hide their own messages" on public.message_hides
for insert to authenticated
with check (
  user_id = (select auth.uid()) and private.can_hide_chat_message(message_id, peer_id)
);

drop policy if exists "Users can pin messages" on public.message_pins;
create policy "Chat participants pin their own visible messages" on public.message_pins
for insert to authenticated
with check (
  user_id = (select auth.uid()) and exists (
    select 1 from public.messages m
    where m.id = message_pins.message_id and (
      (m.sender_id, m.receiver_id) = (message_pins.user_id, message_pins.peer_id)
      or (m.receiver_id, m.sender_id) = (message_pins.user_id, message_pins.peer_id)
    )
  )
);

-- A reaction is new content. The existing upsert may change the emoji but
-- must continue to address the visible message and immutable reactor identity.
create policy "Chat reaction submission requires current consent" on public.message_reactions
as restrictive for insert to anon, authenticated
with check (
  exists (select 1 from public.messages m where m.id = message_reactions.message_id
    and public.can_users_chat(m.sender_id, m.receiver_id))
);

create policy "Chat reaction edits require current consent" on public.message_reactions
as restrictive for update to anon, authenticated
using (
  exists (select 1 from public.messages m where m.id = message_reactions.message_id
    and public.can_users_chat(m.sender_id, m.receiver_id))
)
with check (
  exists (select 1 from public.messages m where m.id = message_reactions.message_id
    and public.can_users_chat(m.sender_id, m.receiver_id))
);

create function private.enforce_chat_reaction_identity()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if (old.id, old.message_id, old.user_id, old.created_at)
    is distinct from (new.id, new.message_id, new.user_id, new.created_at) then
    raise exception 'chat_reaction_identity_immutable' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_chat_reaction_identity()
from public, anon, authenticated, service_role;

create trigger enforce_chat_reaction_identity
before update of id, message_id, user_id, created_at on public.message_reactions
for each row when (current_user in ('anon', 'authenticated'))
execute function private.enforce_chat_reaction_identity();

commit;
