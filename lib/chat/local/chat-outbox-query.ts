import { OUTBOX_OPERATION_NOT_QUARANTINED } from './chat-outbox-recovery.ts';
import { CHAT_MEDIA_OUTCOME_UNRESOLVED } from '../attachments/chat-attachment-error.ts';
import { CHAT_MEDIA_PREPARING } from './chat-media-reservation.ts';

export type ChatOutboxPageCursor = { sequence: number };

// After an explicitly recovered generation is admitted, quarantined operations
// remain preserved in their old generation and must not prevent new work in
// the recovered generation. No quarantined operation is dispatched here.
const notRetiredByRecoveredGeneration = `not exists (
  select 1 from chat_outbox_recovery_quarantine prior_quarantine
  join chat_mutation_generation generation on generation.owner_user_id = prior_quarantine.owner_user_id
  where prior_quarantine.outbox_id = predecessor.id
    and prior_quarantine.owner_user_id = predecessor.owner_user_id
    and generation.phase = 'RECOVERED'
    and generation.active_generation_id = prior_quarantine.recovery_generation_id
    and generation.active_target_id = prior_quarantine.recovery_target_id
)`;

// Retry timers consider only the oldest unresolved operation. Otherwise a
// past-due successor behind a held predecessor can create a tight loop.
export const outboxConversationHeadPredicate = (candidate: string) => `exists (
  select 1 from chat_outbox_sequence candidate_order
  where candidate_order.outbox_id = ${candidate}.id
    and not exists (
      select 1 from chat_pending_outbox predecessor
      left join chat_outbox_sequence predecessor_order on predecessor_order.outbox_id = predecessor.id
      where predecessor.owner_user_id = ${candidate}.owner_user_id
        and predecessor.thread_id = ${candidate}.thread_id
        and (predecessor.status in ('queued', 'sending') or
          (predecessor.status = 'failed' and predecessor.error_code = '${CHAT_MEDIA_OUTCOME_UNRESOLVED}'))
        and predecessor.id <> ${candidate}.id
        and (predecessor_order.sequence is null or predecessor_order.sequence < candidate_order.sequence)
        and ${notRetiredByRecoveredGeneration}
    )
)`;

// An eligible predecessor can be returned in the same ordered page. The
// dispatcher must stop its conversation if that predecessor does not settle.
const eligiblePredecessorsPredicate = `not exists (
  select 1 from chat_pending_outbox predecessor
  left join chat_outbox_sequence predecessor_order on predecessor_order.outbox_id = predecessor.id
  where predecessor.owner_user_id = candidate.owner_user_id
    and predecessor.thread_id = candidate.thread_id
    and (predecessor.status in ('queued', 'sending') or
      (predecessor.status = 'failed' and predecessor.error_code = '${CHAT_MEDIA_OUTCOME_UNRESOLVED}'))
    and predecessor.id <> candidate.id
    and (predecessor_order.sequence is null or predecessor_order.sequence < candidate_order.sequence)
    and ${notRetiredByRecoveredGeneration}
    and (predecessor.status = 'failed' or predecessor.error_code = '${CHAT_MEDIA_PREPARING}' or predecessor.next_retry_at > ?
      or (predecessor.status = 'sending' and predecessor.updated_at > ?)
      or exists (select 1 from chat_outbox_recovery_quarantine quarantine
        where quarantine.outbox_id = predecessor.id and quarantine.owner_user_id = predecessor.owner_user_id))
)`;

export const CHAT_PENDING_OUTBOX_DUE_QUERY = `
  select candidate.*, candidate_order.sequence as enqueue_sequence
  from (
    select *
    from chat_pending_outbox
    where owner_user_id = ?
      and status = 'queued'
      and coalesce(error_code, '') <> '${CHAT_MEDIA_PREPARING}'
      and ${OUTBOX_OPERATION_NOT_QUARANTINED}
      and (next_retry_at is null or next_retry_at <= ?)

    union all

    select *
    from chat_pending_outbox
    where owner_user_id = ?
      and status = 'sending'
      and ${OUTBOX_OPERATION_NOT_QUARANTINED}
      and updated_at <= ?
      and (next_retry_at is null or next_retry_at <= ?)

    union all

    select *
    from chat_pending_outbox
    where owner_user_id = ?
      and status = 'failed'
      and error_code = '${CHAT_MEDIA_OUTCOME_UNRESOLVED}'
      and ${OUTBOX_OPERATION_NOT_QUARANTINED}
      and (next_retry_at is null or next_retry_at <= ?)
  ) as candidate
  join chat_outbox_sequence candidate_order on candidate_order.outbox_id = candidate.id
  where (? is null or candidate_order.sequence > ?)
    and ${eligiblePredecessorsPredicate}
  order by candidate_order.sequence asc
  limit ?
`;

export const buildPendingOutboxDueQueryParams = ({
  ownerUserId,
  now,
  staleSendingBefore,
  after,
  limit,
}: {
  ownerUserId: string;
  now: string;
  staleSendingBefore: string;
  after?: ChatOutboxPageCursor;
  limit: number;
}) => [
  ownerUserId,
  now,
  ownerUserId,
  staleSendingBefore,
  now,
  ownerUserId,
  now,
  after?.sequence ?? null,
  after?.sequence ?? null,
  now,
  staleSendingBefore,
  limit,
] as const;
