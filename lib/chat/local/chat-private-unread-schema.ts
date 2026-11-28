/** A local change invalidates in-flight remote unread snapshots. */
export const CHAT_PRIVATE_UNREAD_SCHEMA_SQL = `
create table if not exists chat_private_unread_local_epoch (
  owner_user_id text primary key not null,
  epoch integer not null default 0
);
create table if not exists chat_private_unread_snapshots (
  owner_user_id text not null,
  peer_user_id text not null,
  generation_id text not null,
  target_id text not null,
  server_revision text not null,
  local_epoch integer not null check (local_epoch >= 0),
  unread_count integer not null check (unread_count >= 0),
  primary key (owner_user_id, peer_user_id)
);
create table if not exists chat_private_unread_high_water (
  owner_user_id text primary key not null,
  generation_id text not null,
  target_id text not null,
  server_revision text not null
);
create trigger if not exists chat_unread_epoch_message_insert after insert on chat_messages
when new.direction = 'incoming'
begin
  insert into chat_private_unread_local_epoch(owner_user_id, epoch) values (new.owner_user_id, 1)
    on conflict(owner_user_id) do update set epoch = epoch + 1;
end;
create trigger if not exists chat_unread_epoch_message_update after update on chat_messages
when (old.direction = 'incoming' or new.direction = 'incoming') and (
  old.owner_user_id is not new.owner_user_id or old.thread_id is not new.thread_id or
  old.sender_user_id is not new.sender_user_id or old.receiver_user_id is not new.receiver_user_id or
  old.direction is not new.direction or old.status is not new.status or
  old.deleted_at is not new.deleted_at or old.local_only is not new.local_only
)
begin
  insert into chat_private_unread_local_epoch(owner_user_id, epoch) values (old.owner_user_id, 1)
    on conflict(owner_user_id) do update set epoch = epoch + 1;
  insert into chat_private_unread_local_epoch(owner_user_id, epoch)
    select new.owner_user_id, 1 where new.owner_user_id <> old.owner_user_id
    on conflict(owner_user_id) do update set epoch = epoch + 1;
end;
create trigger if not exists chat_unread_epoch_message_delete after delete on chat_messages
when old.direction = 'incoming'
begin
  insert into chat_private_unread_local_epoch(owner_user_id, epoch) values (old.owner_user_id, 1)
    on conflict(owner_user_id) do update set epoch = epoch + 1;
end;
create trigger if not exists chat_unread_epoch_hide_insert after insert on chat_mutation_hidden
begin
  insert into chat_private_unread_local_epoch(owner_user_id, epoch) values (new.owner_user_id, 1)
    on conflict(owner_user_id) do update set epoch = epoch + 1;
end;
create trigger if not exists chat_unread_epoch_hide_delete after delete on chat_mutation_hidden
begin
  insert into chat_private_unread_local_epoch(owner_user_id, epoch) values (old.owner_user_id, 1)
    on conflict(owner_user_id) do update set epoch = epoch + 1;
end;
create trigger if not exists chat_unread_epoch_hide_update after update on chat_mutation_hidden
begin
  insert into chat_private_unread_local_epoch(owner_user_id, epoch) values (old.owner_user_id, 1)
    on conflict(owner_user_id) do update set epoch = epoch + 1;
  insert into chat_private_unread_local_epoch(owner_user_id, epoch)
    select new.owner_user_id, 1 where new.owner_user_id <> old.owner_user_id
    on conflict(owner_user_id) do update set epoch = epoch + 1;
end;
-- Private seen can be acknowledged by the owner worker without a message-row
-- update. Track both pending qualification and confirmation independently.
create trigger if not exists chat_unread_epoch_seen_insert after insert on chat_qualified_read_observations
begin
  insert into chat_private_unread_local_epoch(owner_user_id, epoch) values (new.owner_user_id, 1)
    on conflict(owner_user_id) do update set epoch = epoch + 1;
end;
create trigger if not exists chat_unread_epoch_seen_update after update of state on chat_qualified_read_observations
when old.state is not new.state or old.owner_user_id is not new.owner_user_id
begin
  insert into chat_private_unread_local_epoch(owner_user_id, epoch) values (old.owner_user_id, 1)
    on conflict(owner_user_id) do update set epoch = epoch + 1;
  insert into chat_private_unread_local_epoch(owner_user_id, epoch)
    select new.owner_user_id, 1 where new.owner_user_id <> old.owner_user_id
    on conflict(owner_user_id) do update set epoch = epoch + 1;
end;
create trigger if not exists chat_unread_epoch_seen_delete after delete on chat_qualified_read_observations
begin
  insert into chat_private_unread_local_epoch(owner_user_id, epoch) values (old.owner_user_id, 1)
    on conflict(owner_user_id) do update set epoch = epoch + 1;
end;
`;
