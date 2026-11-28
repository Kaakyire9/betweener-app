export const OUTBOX_OPERATION_NOT_QUARANTINED = `not exists (
  select 1 from chat_outbox_recovery_quarantine quarantine
  where quarantine.outbox_id = chat_pending_outbox.id
    and quarantine.owner_user_id = chat_pending_outbox.owner_user_id
)`;

const QUARANTINE_EXISTING_OWNER_OPERATIONS = `
  insert or ignore into chat_outbox_recovery_quarantine (
    outbox_id, owner_user_id, prior_generation_id, prior_target_id, recovery_generation_id, recovery_target_id
  )
  select id, owner_user_id, new.active_generation_id, new.active_target_id,
    new.observed_generation_id, new.observed_target_id
  from chat_pending_outbox
  where owner_user_id = new.owner_user_id and status in ('queued', 'sending', 'failed');
`;

const AUTHORITATIVE_RECOVERY_HOLD = `
  new.phase not in ('NORMAL', 'RECOVERED')
  and new.observed_generation_id is not null and new.observed_target_id is not null
`;

// An operation ID is never reused across restore generations. The marker
// preserves the binding that was known when recovery was first detected.
export const CHAT_OUTBOX_RECOVERY_SCHEMA_SQL = `
create table if not exists chat_outbox_recovery_quarantine (
  outbox_id text primary key not null references chat_pending_outbox(id) on delete cascade,
  owner_user_id text not null,
  prior_generation_id text null,
  prior_target_id text null,
  recovery_generation_id text not null,
  recovery_target_id text not null,
  check ((prior_generation_id is null) = (prior_target_id is null))
);
create index if not exists idx_chat_outbox_recovery_owner on chat_outbox_recovery_quarantine(owner_user_id);

create trigger if not exists chat_outbox_quarantine_on_generation_insert
after insert on chat_mutation_generation
when ${AUTHORITATIVE_RECOVERY_HOLD}
begin
${QUARANTINE_EXISTING_OWNER_OPERATIONS}
end;

create trigger if not exists chat_outbox_quarantine_on_generation_change
after update of phase, observed_generation_id, observed_target_id on chat_mutation_generation
when (${AUTHORITATIVE_RECOVERY_HOLD}) and (
  old.phase in ('NORMAL', 'RECOVERED')
  or old.observed_generation_id is not new.observed_generation_id
  or old.observed_target_id is not new.observed_target_id
)
begin
${QUARANTINE_EXISTING_OWNER_OPERATIONS}
end;

create trigger if not exists chat_outbox_quarantine_on_enqueue
after insert on chat_pending_outbox
when new.status in ('queued', 'sending', 'failed')
begin
  insert or ignore into chat_outbox_recovery_quarantine (
    outbox_id, owner_user_id, prior_generation_id, prior_target_id, recovery_generation_id, recovery_target_id
  )
  select new.id, new.owner_user_id, generation.active_generation_id, generation.active_target_id,
    generation.observed_generation_id, generation.observed_target_id
  from chat_mutation_generation generation
  where generation.owner_user_id = new.owner_user_id and generation.phase not in ('NORMAL', 'RECOVERED')
    and generation.observed_generation_id is not null and generation.observed_target_id is not null;
end;

-- Existing retry, claim and status writers cannot alter a quarantined operation.
-- A future settlement path must first verify explicit authoritative evidence.
create trigger if not exists chat_outbox_quarantine_prevents_write
before update on chat_pending_outbox
when exists (
  select 1 from chat_outbox_recovery_quarantine quarantine
  where quarantine.outbox_id = old.id and quarantine.owner_user_id = old.owner_user_id
)
begin
  select raise(ignore);
end;

-- Conversation/cache cleanup may retire local projections. Preserve the
-- underlying draft unless the owner-erasure transaction clears its marker.
create trigger if not exists chat_outbox_quarantine_prevents_delete
before delete on chat_pending_outbox
when exists (
  select 1 from chat_outbox_recovery_quarantine quarantine
  where quarantine.outbox_id = old.id and quarantine.owner_user_id = old.owner_user_id
)
begin
  select raise(ignore);
end;

-- A device may already have encountered recovery on database versions 12/13.
insert or ignore into chat_outbox_recovery_quarantine (
  outbox_id, owner_user_id, prior_generation_id, prior_target_id, recovery_generation_id, recovery_target_id
)
select item.id, item.owner_user_id, generation.active_generation_id, generation.active_target_id,
  generation.observed_generation_id, generation.observed_target_id
from chat_pending_outbox item
join chat_mutation_generation generation on generation.owner_user_id = item.owner_user_id
where generation.phase not in ('NORMAL', 'RECOVERED') and item.status in ('queued', 'sending', 'failed')
  and generation.observed_generation_id is not null and generation.observed_target_id is not null;
`;
