/** Only qualified visibility observations belong here; never message contents. */
export const CHAT_READ_OBSERVATION_SCHEMA_SQL = `
create table if not exists chat_qualified_read_observations (
  owner_user_id text not null,
  generation_id text not null,
  target_id text not null,
  peer_user_id text not null,
  message_id text not null,
  qualified_at text not null,
  state text not null default 'pending',
  observed_online integer null check (observed_online is null or observed_online in (0, 1)),
  observed_preference_revision text null,
  public_state text not null default 'pending',
  public_attempts integer not null default 0,
  public_next_attempt_at integer not null default 0,
  primary key (owner_user_id, generation_id, target_id, peer_user_id, message_id)
);
create index if not exists idx_chat_qualified_read_owner_scope
  on chat_qualified_read_observations(owner_user_id, generation_id, target_id, qualified_at);
drop trigger if exists chat_read_observation_message_deleted;
create trigger if not exists chat_read_observation_message_redacted
after update of status, deleted_at on chat_messages
when new.status = 'deleted' or new.deleted_at is not null
begin
  delete from chat_qualified_read_observations where owner_user_id = new.owner_user_id
    and peer_user_id = new.thread_id and message_id = new.id;
end;
create trigger if not exists chat_read_observation_message_hidden
after insert on chat_mutation_hidden
begin
  delete from chat_qualified_read_observations where owner_user_id = new.owner_user_id
    and peer_user_id = new.thread_id and message_id = new.message_id;
end;
`;
