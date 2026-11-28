/** Server-confirmed preference evidence; never public receipt evidence. */
export const CHAT_READ_PREFERENCE_SNAPSHOT_SCHEMA_SQL = `
create table if not exists chat_read_preference_snapshots (
  owner_user_id text not null,
  generation_id text not null,
  target_id text not null,
  local_change_epoch integer not null default 0,
  local_change_pending integer not null default 0 check (local_change_pending in (0, 1)),
  desired_enabled integer null check (desired_enabled is null or desired_enabled in (0, 1)),
  opt_in_base_revision text null,
  enabled integer null check (enabled is null or enabled in (0, 1)),
  revision text null,
  primary key (owner_user_id, generation_id, target_id)
);
`;
