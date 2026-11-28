-- Chat authorization follows relationship state at publication time. The
-- original participant rules continue to govern access to retained history.
begin;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'public.matches'::regclass
      and tgname = 'relationship_acceptance_guard' and tgenabled in ('O', 'A')
  ) or pg_catalog.has_table_privilege('authenticated', 'public.matches', 'INSERT, UPDATE')
     or pg_catalog.has_any_column_privilege('authenticated', 'public.matches', 'INSERT, UPDATE') then
    raise exception 'Apply relationship acceptance authority before Chat publication hardening';
  end if;
end;
$$;

create function private.chat_pair_can_publish(p_sender_user_id uuid, p_receiver_user_id uuid)
returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select p_sender_user_id is not null and p_receiver_user_id is not null
    and p_sender_user_id <> p_receiver_user_id and exists (
      select 1
      from public.profiles sender
      join public.profiles recipient on recipient.user_id = p_receiver_user_id
      join public.matches relationship on relationship.status = 'ACCEPTED' and (
        (relationship.user1_id, relationship.user2_id) in (
          (sender.id, recipient.id), (recipient.id, sender.id),
          (p_sender_user_id, p_receiver_user_id), (p_receiver_user_id, p_sender_user_id)
        )
      )
      where sender.user_id = p_sender_user_id
        and private.relationship_pair_available(sender.id, recipient.id)
        and (
          private.relationship_has_proof(relationship.id, sender.id, recipient.id)
          or not exists (
            select 1 from private.relationship_consent_revocations revocation
            where revocation.profile_a_id = least(sender.id, recipient.id)
              and revocation.profile_b_id = greatest(sender.id, recipient.id)
          )
        )
    );
$$;

-- Retain the signature used by legacy RLS, storage and attachment finalizers.
-- Authenticated callers may only ask about a pair in which they participate.
create or replace function public.can_users_chat(p_sender_user_id uuid, p_receiver_user_id uuid)
returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select case when auth.uid() in (p_sender_user_id, p_receiver_user_id)
        or current_setting('role', true) = 'service_role'
        or (current_setting('role', true) = 'none' and session_user in ('postgres', 'service_role'))
    then private.chat_pair_can_publish(p_sender_user_id, p_receiver_user_id)
    else false
  end;
$$;

revoke all on function public.can_users_chat(uuid, uuid) from public, anon;
grant execute on function public.can_users_chat(uuid, uuid) to authenticated, service_role;

-- Stopping an existing live share is a reduction in disclosure. Preserve the
-- exact payload after the first newline and require an earlier expiry.
create function private.chat_location_expiry_shortened(p_before text, p_after text)
returns boolean
language plpgsql stable
set search_path = pg_catalog
as $$
declare
  previous_header text := split_part(p_before, chr(10), 1);
  next_header text := split_part(p_after, chr(10), 1);
  expiry_pattern constant text := '^LIVE:[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$';
  previous_expiry timestamptz;
  next_expiry timestamptz;
begin
  if previous_header is null or next_header is null
     or previous_header !~ expiry_pattern or next_header !~ expiry_pattern
     or strpos(p_before, chr(10)) = 0 or strpos(p_after, chr(10)) = 0
     or substr(p_before, length(previous_header) + 1) <> substr(p_after, length(next_header) + 1) then
    return false;
  end if;
  previous_expiry := substr(previous_header, 6)::timestamptz;
  next_expiry := substr(next_header, 6)::timestamptz;
  return next_expiry < previous_expiry;
exception when invalid_datetime_format or datetime_field_overflow then
  return false;
end;
$$;

create function private.chat_require_current_publication(p_sender_user_id uuid, p_receiver_user_id uuid)
returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_sender_profile uuid;
  v_recipient_profile uuid;
begin
  select id into v_sender_profile from public.profiles where user_id = p_sender_user_id;
  select id into v_recipient_profile from public.profiles where user_id = p_receiver_user_id;
  if v_sender_profile is null or v_recipient_profile is null
     or v_sender_profile = v_recipient_profile then
    raise exception using errcode = '42501', message = 'MESSAGING_BLOCKED';
  end if;

  -- Serialize publication with the existing accept/reject/block writers.
  perform private.relationship_lock_pair(v_sender_profile, v_recipient_profile);
  if not private.chat_pair_can_publish(p_sender_user_id, p_receiver_user_id) then
    raise exception using errcode = '42501', message = 'MESSAGING_BLOCKED';
  end if;

  if exists (
    select 1 from public.content_safety_actor_state state
    where state.user_id = p_sender_user_id and state.restricted_until > clock_timestamp()
  ) then
    raise exception using errcode = '42501', message = 'MESSAGING_TEMPORARILY_RESTRICTED';
  end if;

end;
$$;

create function private.chat_enforce_publication_consent()
returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if tg_op = 'UPDATE' then
    if new.text is not distinct from old.text
       or (new.deleted_for_all is true and coalesce(new.text, '') = '') then
      return new;
    end if;
    if old.message_type = 'location' and new.message_type = 'location'
       and old.sender_id = auth.uid()
       and private.chat_location_expiry_shortened(old.text, new.text) then
      return new;
    end if;
  end if;

  perform private.chat_require_current_publication(new.sender_id, new.receiver_id);
  return new;
end;
$$;

-- Legacy finalizers can publish an attachment onto an existing message. The
-- attachment boundary re-checks consent while holding the same pair lock as
-- message publication. Existing message-to-attachment lock order is preserved.
create function private.chat_enforce_attachment_publication_consent()
returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if new.lifecycle_status <> 'ready' then return new; end if;
  if tg_op = 'UPDATE' then
    if (new.lifecycle_status, new.id, new.message_id, new.sender_id, new.receiver_id,
        new.client_message_id, new.attachment_index, new.media_group_id, new.attachment_type,
        new.bucket_id, new.storage_path, new.preview_bucket_id, new.preview_storage_path, new.is_view_once)
       is not distinct from
       (old.lifecycle_status, old.id, old.message_id, old.sender_id, old.receiver_id,
        old.client_message_id, old.attachment_index, old.media_group_id, old.attachment_type,
        old.bucket_id, old.storage_path, old.preview_bucket_id, old.preview_storage_path, old.is_view_once) then
      return new;
    end if;
  end if;

  -- The attachment FK already takes a key-share lock on INSERT. Acquire it
  -- before the pair lock so appending to an existing message has the same
  -- order as claims and other operations which start with that message.
  if tg_op = 'INSERT' then
    perform 1 from public.messages message where message.id = new.message_id for key share;
  end if;
  perform private.chat_require_current_publication(new.sender_id, new.receiver_id);
  if not exists (
    select 1 from public.messages message
    where message.id = new.message_id
      and message.sender_id = new.sender_id and message.receiver_id = new.receiver_id
      and message.client_message_id = new.client_message_id
      and message.is_view_once = new.is_view_once
      and not message.deleted_for_all
  ) then
    raise exception using errcode = '22023', message = 'attachment_canonical_result_conflict';
  end if;

  return new;
end;
$$;

revoke all on function private.chat_pair_can_publish(uuid, uuid),
  private.chat_location_expiry_shortened(text, text), private.chat_require_current_publication(uuid, uuid),
  private.chat_enforce_publication_consent(), private.chat_enforce_attachment_publication_consent()
  from public, anon, authenticated, service_role;

-- CREATE OR REPLACE preserves the existing facade's postgres ownership.
grant execute on function private.chat_pair_can_publish(uuid, uuid) to postgres;

create trigger chat_enforce_publication_consent
before insert or update of text on public.messages
for each row execute function private.chat_enforce_publication_consent();

create trigger chat_enforce_attachment_publication_consent
before insert or update of lifecycle_status, id, message_id, sender_id, receiver_id,
  client_message_id, attachment_index, media_group_id, attachment_type, bucket_id,
  storage_path, preview_bucket_id, preview_storage_path, is_view_once
on public.message_attachments
for each row execute function private.chat_enforce_attachment_publication_consent();

-- The legacy RPC already checks sender ownership and returns SETOF messages.
-- Its writes now run the same content-delivery guard as current edits.
revoke all on function public.edit_message(uuid, text) from public, anon;

comment on function private.chat_pair_can_publish(uuid, uuid) is
  'Requires an available bilateral pair and an accepted relationship. An existing legacy acceptance is compatible only until a recorded revocation; fresh verified proof is then required.';

commit;
