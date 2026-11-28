// Keep ordering separate from timestamps and message IDs. The trigger also
// assigns an order to an older app version writing to an upgraded database.
export const CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL = `
create table if not exists chat_outbox_sequence (
  sequence integer primary key autoincrement,
  outbox_id text not null unique references chat_pending_outbox(id) on delete cascade
);
insert or ignore into chat_outbox_sequence(outbox_id)
  select id from chat_pending_outbox order by created_at, id;
create trigger if not exists chat_outbox_sequence_on_insert
after insert on chat_pending_outbox
begin
  insert or ignore into chat_outbox_sequence(outbox_id) values (new.id);
end;
create trigger if not exists chat_outbox_sequence_on_delete
after delete on chat_pending_outbox
begin
  delete from chat_outbox_sequence where outbox_id = old.id;
end;
`;
