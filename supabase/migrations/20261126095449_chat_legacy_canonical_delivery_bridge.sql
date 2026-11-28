-- Local candidate only: mirror new, authenticated canonical recipient
-- acknowledgements into the legacy delivery field consumed by old clients.
-- Existing legacy timestamps are retained, and no read state is manufactured.
begin;

create function private.chat_mirror_canonical_delivery_to_legacy()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if current_user = 'chat_receipt_writer'
    and auth.uid() = old.receiver_id
    and old.sender_id <> old.receiver_id
    and old.recipient_delivered_at is null
    and new.recipient_delivered_at is not null then
    new.delivered_at := coalesce(old.delivered_at, new.recipient_delivered_at);
  end if;
  return new;
end;
$$;
revoke all on function private.chat_mirror_canonical_delivery_to_legacy()
  from public, anon, authenticated, service_role;

create trigger chat_m13_mirror_canonical_delivery_to_legacy
before update of recipient_delivered_at on public.messages
for each row execute function private.chat_mirror_canonical_delivery_to_legacy();

commit;
