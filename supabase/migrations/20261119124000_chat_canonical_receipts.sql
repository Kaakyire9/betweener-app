-- Keep the installed clients' legacy fields and RPC signatures. New clients
-- consume only recipient acknowledgements for delivery and read receipts.
begin;

do $$
begin
  if to_regprocedure('private.chat_pair_can_publish(uuid,uuid)') is null
    or to_regprocedure('private.enforce_chat_client_message_write_v1()') is null then
    raise exception 'Apply Chat M1.2 authority before canonical receipts';
  end if;
end;
$$;

alter table public.messages
  add column recipient_delivered_at timestamptz,
  add column recipient_read_at timestamptz,
  add constraint messages_recipient_receipts_in_order check (
    recipient_read_at is null or (
      recipient_delivered_at is not null and recipient_delivered_at <= recipient_read_at
    )
  ) not valid;

-- Existing rows have NULL evidence, regardless of legacy is_read or provider handoff.
comment on column public.messages.recipient_delivered_at is
  'First authenticated recipient device acknowledgement of canonical message synchronization.';
comment on column public.messages.recipient_read_at is
  'First shareable authenticated recipient acknowledgement of a visible message.';

-- The canonical writer cannot sign in and is never granted to API roles.
create role chat_receipt_writer nologin noinherit;
grant usage on schema public, private, auth to chat_receipt_writer;
grant execute on function auth.uid() to chat_receipt_writer;
grant select (id, sender_id, receiver_id, deleted_for_all, is_read, read_at,
  recipient_delivered_at, recipient_read_at) on public.messages to chat_receipt_writer;
grant update (is_read, read_at, recipient_delivered_at, recipient_read_at)
  on public.messages to chat_receipt_writer;
grant select (user_id, message_id) on public.message_hides to chat_receipt_writer;

do $$
begin
  -- The staging schema's immutable provider media CHECK also runs on receipt updates.
  if to_regprocedure('public.is_valid_chat_provider_media(jsonb,text)') is not null then
    grant execute on function public.is_valid_chat_provider_media(jsonb, text) to chat_receipt_writer;
  end if;
end;
$$;

create policy chat_receipt_writer_select on public.messages
  for select to chat_receipt_writer using (receiver_id = (select auth.uid()));
create policy chat_receipt_writer_update on public.messages
  for update to chat_receipt_writer
  using (receiver_id = (select auth.uid())) with check (receiver_id = (select auth.uid()));

create table private.chat_read_receipt_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  share_read_receipts boolean not null
);
revoke all on private.chat_read_receipt_preferences from public, anon, authenticated, service_role;

create function private.chat_read_receipts_shared(p_recipient uuid)
returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if p_recipient is null or p_recipient is distinct from auth.uid() then
    raise exception 'chat_receipt_auth_required' using errcode = '42501';
  end if;

  -- Shared readers can acknowledge concurrently. A completed opt-out takes
  -- effect before later acknowledgements, including legacy message writes.
  perform pg_advisory_xact_lock_shared(hashtextextended('chat-read-receipts:' || p_recipient::text, 0));
  return coalesce((select pref.share_read_receipts from private.chat_read_receipt_preferences pref
    where pref.user_id = p_recipient), true);
end;
$$;

create function public.rpc_get_chat_read_receipt_preference()
returns boolean
language sql security definer
set search_path = pg_catalog
as $$
  select private.chat_read_receipts_shared(auth.uid());
$$;

create function public.rpc_set_chat_read_receipt_preference(p_share_read_receipts boolean)
returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  actor uuid := auth.uid();
begin
  if actor is null then
    raise exception 'chat_receipt_auth_required' using errcode = '42501';
  end if;
  if p_share_read_receipts is null then
    raise exception 'chat_receipt_invalid_preference' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('chat-read-receipts:' || actor::text, 0));
  insert into private.chat_read_receipt_preferences(user_id, share_read_receipts)
  values (actor, p_share_read_receipts)
  on conflict (user_id) do update set share_read_receipts = excluded.share_read_receipts;
  return p_share_read_receipts;
end;
$$;

revoke all on function private.chat_read_receipts_shared(uuid),
  public.rpc_get_chat_read_receipt_preference(), public.rpc_set_chat_read_receipt_preference(boolean)
from public, anon, authenticated, service_role;
grant execute on function private.chat_read_receipts_shared(uuid) to chat_receipt_writer;
grant execute on function public.rpc_get_chat_read_receipt_preference() to postgres, authenticated, chat_receipt_writer;
grant execute on function public.rpc_set_chat_read_receipt_preference(boolean) to authenticated;

-- Keep the eligibility lock in the same order as M1.2 message edits and attachment
-- claims. This uses relationship rules without applying new-publication throttles.
create function private.chat_pair_can_acknowledge(p_sender uuid, p_recipient uuid)
returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  sender_profile uuid;
  recipient_profile uuid;
begin
  select id into sender_profile from public.profiles where user_id = p_sender;
  select id into recipient_profile from public.profiles where user_id = p_recipient;
  if sender_profile is null or recipient_profile is null or sender_profile = recipient_profile then
    return false;
  end if;

  perform private.relationship_lock_pair(sender_profile, recipient_profile);
  return private.chat_pair_can_publish(p_sender, p_recipient);
end;
$$;

revoke all on function private.chat_pair_can_acknowledge(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.chat_pair_can_acknowledge(uuid, uuid) to chat_receipt_writer;

create function private.guard_canonical_chat_receipts()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'INSERT' then
    if new.recipient_delivered_at is not null or new.recipient_read_at is not null then
      raise exception 'chat_receipt_write_forbidden' using errcode = '42501';
    end if;
    return new;
  end if;

  -- A trusted account merge can transfer history. A receipt by the original
  -- participant cannot become evidence for a different participant pair.
  if (new.sender_id, new.receiver_id) is distinct from (old.sender_id, old.receiver_id) then
    new.recipient_delivered_at := null;
    new.recipient_read_at := null;
    return new;
  end if;

  if (new.recipient_delivered_at, new.recipient_read_at)
    is distinct from (old.recipient_delivered_at, old.recipient_read_at)
    and (current_user <> 'chat_receipt_writer' or auth.uid() is distinct from old.receiver_id
      or old.receiver_id = old.sender_id
      or (old.recipient_delivered_at is not null
        and new.recipient_delivered_at is distinct from old.recipient_delivered_at)
      or (old.recipient_read_at is not null and new.recipient_read_at is distinct from old.recipient_read_at)) then
    raise exception 'chat_receipt_write_forbidden' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function private.guard_canonical_chat_receipts() from public, anon, authenticated, service_role;
create trigger chat_m13_guard_canonical_receipts
before insert or update of sender_id, receiver_id, recipient_delivered_at, recipient_read_at on public.messages
for each row execute function private.guard_canonical_chat_receipts();

-- Retain legacy state normalization, with independent canonical-field writes
-- enforced above. Avoid changing the existing trigger's identity or grants.
create or replace function public.normalize_message_receipt_update()
returns trigger
language plpgsql
set search_path = public, pg_catalog
as $$
declare
  receipt_fields constant text[] := array[
    'is_read', 'read_at', 'delivered_at', 'recipient_delivered_at', 'recipient_read_at'
  ];
begin
  if auth.uid() is not null
    and auth.uid() = old.receiver_id
    and auth.uid() <> old.sender_id then
    if (to_jsonb(new) - receipt_fields) is distinct from (to_jsonb(old) - receipt_fields) then
      raise exception 'receiver_can_only_update_receipt_fields';
    end if;

    if current_user = 'chat_receipt_writer'
      and (new.is_read, new.read_at, new.delivered_at) is not distinct from (old.is_read, old.read_at, old.delivered_at) then
      return new;
    end if;

    if old.delivered_at is not null and new.delivered_at is distinct from old.delivered_at then
      raise exception 'delivered_at_is_immutable';
    end if;

    if old.read_at is not null and new.read_at is distinct from old.read_at then
      raise exception 'read_at_is_immutable';
    end if;

    if old.is_read = true and coalesce(new.is_read, false) = false then
      raise exception 'cannot_unread_message';
    end if;

    if current_user <> 'chat_receipt_writer'
      and (new.is_read, new.read_at) is distinct from (old.is_read, old.read_at)
      and not public.rpc_get_chat_read_receipt_preference() then
      -- Legacy read RPCs and direct writes use these sender-visible fields.
      -- Keep earlier evidence, and avoid promoting legacy delivery as part of this read.
      new.is_read := old.is_read;
      new.read_at := old.read_at;
      new.delivered_at := old.delivered_at;
      if new is not distinct from old then return null; end if;
    end if;

    if new.read_at is not null and new.delivered_at is null then
      new.delivered_at := coalesce(old.delivered_at, new.read_at);
    end if;

    if coalesce(new.is_read, false) = true or new.read_at is not null then
      new.is_read := true;
      new.read_at := coalesce(old.read_at, new.read_at, new.delivered_at, now());
    end if;

    if new.read_at is not null and new.delivered_at is not null and new.read_at < new.delivered_at then
      new.read_at := new.delivered_at;
    end if;
  end if;

  return new;
end;
$$;

create or replace function public.trg_refresh_chat_conversation_summary_from_messages()
returns trigger
language plpgsql security definer
set search_path = public, pg_catalog
as $$
declare
  receipt_fields constant text[] := array[
    'is_read', 'read_at', 'delivered_at', 'recipient_delivered_at', 'recipient_read_at'
  ];
begin
  if tg_op = 'INSERT' then
    perform public.upsert_chat_conversation_summary_from_message(new.sender_id, new.receiver_id, new.id, 0);
    perform public.upsert_chat_conversation_summary_from_message(new.receiver_id, new.sender_id, new.id,
      case when coalesce(new.is_read, false) then 0 else 1 end);
    return null;
  end if;

  if tg_op = 'DELETE' then
    perform public.refresh_chat_conversation_summary(old.sender_id, old.receiver_id);
    perform public.refresh_chat_conversation_summary(old.receiver_id, old.sender_id);
    return null;
  end if;

  if (to_jsonb(new) - receipt_fields) is not distinct from (to_jsonb(old) - receipt_fields) then
    update public.chat_conversation_summaries summary
    set last_message_is_read = new.is_read,
        last_message_delivered_at = new.delivered_at,
        updated_at = timezone('utc', now())
    where summary.last_message_id = new.id
      and ((summary.owner_user_id, summary.peer_user_id) in (
        (new.sender_id, new.receiver_id), (new.receiver_id, new.sender_id)
      ))
      and (summary.last_message_is_read is distinct from new.is_read
        or summary.last_message_delivered_at is distinct from new.delivered_at);

    if not coalesce(old.is_read, false) and coalesce(new.is_read, false)
      and not exists (
        select 1 from public.message_hides hidden
        where hidden.user_id = new.receiver_id and hidden.message_id = new.id
      ) then
      update public.chat_conversation_summaries summary
      set unread_count = greatest(summary.unread_count - 1, 0), updated_at = timezone('utc', now())
      where summary.owner_user_id = new.receiver_id
        and summary.peer_user_id = new.sender_id and summary.unread_count > 0;
    end if;
    return null;
  end if;

  perform public.refresh_chat_conversation_summary(new.sender_id, new.receiver_id);
  perform public.refresh_chat_conversation_summary(new.receiver_id, new.sender_id);
  return null;
end;
$$;

create function public.rpc_ack_chat_receipts(
  p_peer_user_id uuid,
  p_message_ids uuid[],
  p_read boolean default false
)
returns integer
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  recipient uuid := auth.uid();
  observed_at timestamptz;
  share_read boolean := false;
  changed integer;
begin
  if recipient is null then
    raise exception 'chat_receipt_auth_required' using errcode = '42501';
  end if;
  if p_peer_user_id is null or p_peer_user_id = recipient or p_message_ids is null
    or cardinality(p_message_ids) not between 1 and 200 or p_read is null then
    raise exception 'chat_receipt_invalid_batch' using errcode = '22023';
  end if;

  -- Lock only the recipient's own exact IDs in a stable order before pair locking.
  perform m.id from public.messages m
  where m.id = any(p_message_ids) and m.sender_id = p_peer_user_id and m.receiver_id = recipient
    and not m.deleted_for_all
  order by m.id for no key update;
  if not found or not private.chat_pair_can_acknowledge(p_peer_user_id, recipient) then
    return 0;
  end if;

  if p_read then share_read := private.chat_read_receipts_shared(recipient); end if;
  observed_at := clock_timestamp();
  update public.messages m set
    recipient_delivered_at = coalesce(m.recipient_delivered_at, observed_at),
    recipient_read_at = case when share_read then coalesce(m.recipient_read_at,
      greatest(m.recipient_delivered_at, observed_at)) else m.recipient_read_at end,
    is_read = m.is_read or share_read,
    read_at = case when share_read then coalesce(m.read_at, observed_at) else m.read_at end
  where m.id = any(p_message_ids) and m.sender_id = p_peer_user_id and m.receiver_id = recipient
    and not m.deleted_for_all
    and not exists (select 1 from public.message_hides h where h.user_id = recipient and h.message_id = m.id)
    and (m.recipient_delivered_at is null or (share_read and m.recipient_read_at is null));
  get diagnostics changed = row_count;
  return changed;
end;
$$;

-- PostgreSQL requires temporary schema CREATE and role membership to transfer
-- function ownership when the migration runs as a non-superuser database owner.
grant chat_receipt_writer to postgres;
grant create on schema public to chat_receipt_writer;
alter function public.rpc_ack_chat_receipts(uuid, uuid[], boolean) owner to chat_receipt_writer;
revoke create on schema public from chat_receipt_writer;
revoke chat_receipt_writer from postgres;

revoke all on function public.rpc_ack_chat_receipts(uuid, uuid[], boolean)
  from public, anon, service_role;
grant execute on function public.rpc_ack_chat_receipts(uuid, uuid[], boolean) to authenticated;

commit;
