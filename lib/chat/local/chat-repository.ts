import type {
  ChatGenerationIdentity,
  ChatHistoricalRecoveryCheckpoint,
  ChatHistoricalRecoveryEntry,
  ChatHistoryCursor,
  ChatMessageRow,
  ChatMutationGenerationPhase,
  ChatMutationGenerationState,
  ChatMutationGenerationUpdate,
  ChatPendingOutboxRow,
  ChatRecoveredConversation,
  ChatRecoveredFeed,
  ChatRecoveryLiveCheckpoint,
  ChatRecoveryLivePage,
  ChatRecoverySnapshotCheckpoint,
  ChatSyncScope,
  ChatSyncStateRow,
  ChatThreadRow,
  ChatViewOnceStatusRow,
} from '@/lib/chat/local/chat-schema';
import { resolveThreadUnreadCount } from '@/lib/chat/active-thread';
import { applyPrivateUnreadSnapshotToThreads } from '@/lib/chat/local/chat-private-unread-store';
import type { PrivateUnreadSnapshot } from '@/lib/chat/sync/chat-private-unread-snapshot';
import {
  CHAT_MEDIA_OUTCOME_FAILURE_MESSAGE,
  CHAT_MEDIA_OUTCOME_REJECTED,
  CHAT_MEDIA_OUTCOME_UNRESOLVED,
  CHAT_MEDIA_POLICY_REJECTED,
} from '@/lib/chat/attachments/chat-attachment-error';
import { normalizeCanonicalReceipt, type CanonicalReceipt } from '@/lib/chat/canonical-receipts';
import { CHAT_DB_NAME, CHAT_HISTORY_TIME_SQL, CHAT_SCHEMA_VERSION } from '@/lib/chat/local/chat-schema';
import {
  buildChatMutationWrites,
  INITIAL_CHAT_MUTATION_CURSOR,
  isChatMutationCursor,
  toChatHistoryTime,
  validateChatMutationPage,
  type ChatMutationKey,
  type ChatMutationPage,
} from '@/lib/chat/local/chat-mutation-write';
import {
  buildCanonicalMessageCleanupPredicates,
  buildChatMessageValueGroups,
  CHAT_MESSAGE_CLEANUP_BATCH_SIZE,
  CHAT_MESSAGE_WRITE_BATCH_SIZE,
  chunkChatMessageWrites,
} from '@/lib/chat/local/chat-message-write-batch';
import {
  buildPendingOutboxDueQueryParams,
  CHAT_PENDING_OUTBOX_DUE_QUERY,
  outboxConversationHeadPredicate,
  type ChatOutboxPageCursor,
} from '@/lib/chat/local/chat-outbox-query';
import { OUTBOX_OPERATION_NOT_QUARANTINED } from '@/lib/chat/local/chat-outbox-recovery';
import {
  CANCEL_MEDIA_RESERVATION, CHAT_MEDIA_PREPARING, INSERT_MEDIA_RESERVATION,
  PROMOTE_MEDIA_RESERVATION, RESELECT_MEDIA_RESERVATION, mediaReservationInsertParams,
  mediaReservationPayload, mediaReservationWhereParams, parseMediaReservationPayload, validateMediaReselection, validatePreparedMediaPayload,
  type ChatMediaReservationScope,
} from '@/lib/chat/local/chat-media-reservation';
import {
  CHAT_DB_DURABLE_ENQUEUE_LOCK_RETRY_DELAYS,
  shouldUseSynchronousChatTransaction,
} from '@/lib/chat/local/chat-db-lock-policy';
import {
  createChatReceiptWriteBuffer,
  type ChatReceiptWrite,
} from '@/lib/chat/local/chat-receipt-write-buffer';
import { shouldPersistThreadReadState } from '@/lib/chat/read-state/thread-read-persistence-policy';
import { buildThreadPresenceBatchWrite } from '@/lib/chat/local/chat-presence-write';
import {
  CHAT_MESSAGE_INSERT_COLUMNS,
  CHAT_MESSAGE_UPSERT_CLAUSE,
  CHAT_THREAD_RECEIPT_UPSERT_CLAUSE,
  buildSyncStateId,
  mapOutboxStatusToMessageStatus,
  toMessageParams,
  toOutboxParams,
  toSyncStateParams,
  toThreadParams,
} from '@/lib/chat/local/chat-repository-mappers';
import {
  refreshThreadSummaryFromMessages,
  refreshThreadSummaryFromMessagesSync,
} from '@/lib/chat/local/chat-thread-summary-repository';
import {
  type ChatDbOperationOptions,
  getChatDb,
  isChatDatabaseLockedError,
  runSerializedChatDbOperation,
  withSerializedChatDbTransaction,
} from '@/lib/storage/sqlite';
import { Platform } from 'react-native';
import {
  readRecoveredChatMessage,
  type RecoveredChatMutationPage,
  type RecoveredChatSnapshotReady,
} from '@/lib/chat/local/chat-recovered-projection';

export type {
  ChatGenerationIdentity,
  ChatMutationGenerationPhase,
  ChatMutationGenerationState,
  ChatMutationGenerationUpdate,
} from '@/lib/chat/local/chat-schema';

type Listener = () => void;
export type ChatReadPreferenceTicket = { localChangeEpoch: number };
export type ChatReadPreferenceObservation = ChatReadPreferenceTicket & ChatGenerationIdentity & { revision: string };

const isReadPreferenceRevision = (value: unknown): value is string =>
  typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value) &&
  (value.length < 19 || value <= '9223372036854775807');
const isReadPreferenceEpoch = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const threadListeners = new Map<string, Set<Listener>>();
const messageListeners = new Map<string, Set<Listener>>();

const nowIso = () => new Date().toISOString();

const notify = (listeners: Map<string, Set<Listener>>, key: string) => {
  const scoped = listeners.get(key);
  if (!scoped) return;
  scoped.forEach((listener) => {
    try {
      listener();
    } catch {
      // Local observers must not break repository writes.
    }
  });
};

const addListener = (listeners: Map<string, Set<Listener>>, key: string, listener: Listener) => {
  const scoped = listeners.get(key) ?? new Set<Listener>();
  scoped.add(listener);
  listeners.set(key, scoped);
  return () => {
    const current = listeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listeners.delete(key);
    }
  };
};

const threadMessageKey = (ownerUserId: string, threadId: string) => `${ownerUserId}:${threadId}`;

// A legacy client ID may also appear on another sender's canonical message.
const OUTBOX_MEDIA_MUTABLE = `(error_code is null or error_code not in (
  '${CHAT_MEDIA_POLICY_REJECTED}', '${CHAT_MEDIA_OUTCOME_REJECTED}', '${CHAT_MEDIA_OUTCOME_UNRESOLVED}'
))`;
const OUTBOX_SNAPSHOT_SCOPE = `and id = ? and thread_id = ? and status = ?
  and attempt_count = ? and updated_at = ? and payload_json = ?`;
const outboxSnapshotParams = (item: ChatPendingOutboxRow | undefined) => item
  ? [item.id, item.thread_id, item.status, item.attempt_count, item.updated_at, item.payload_json] as const
  : [];
type GuardedDeliveryState = 'never_claimed' | 'uncertain' | 'rejected';
const guardedOutboxPayload = (item: ChatPendingOutboxRow | undefined): {
  senderId?: string;
  clientMessageId?: string | null;
  guardedDeliveryState?: GuardedDeliveryState;
} | null => {
  if (!item) return null;
  try {
    const payload = JSON.parse(item.payload_json);
    return payload?.kind === 'chat_text_send' ? payload : null;
  } catch {
    return null;
  }
};
// The guarded claim counter never decreases. A claim cannot return to the
// same snapshot even when the wall clock repeats during a maintenance hold.
const GUARDED_OUTBOX_SNAPSHOT_SCOPE = `and id = ? and thread_id = ? and status = ?
  and attempt_count = ? and max_attempts = ? and payload_json = ?
  and error_code is ? and error_message is ? and next_retry_at is ?
  and ${OUTBOX_OPERATION_NOT_QUARANTINED}`;
const guardedOutboxSnapshotParams = (item: ChatPendingOutboxRow) => [
  item.id, item.thread_id, item.status, item.attempt_count, item.max_attempts, item.payload_json,
  item.error_code, item.error_message, item.next_retry_at,
] as const;
const matchesGuardedOutboxIdentity = (item: ChatPendingOutboxRow) => {
  const payload = guardedOutboxPayload(item);
  return payload?.senderId === item.owner_user_id &&
    (payload.clientMessageId ?? item.local_message_id) === item.local_message_id;
};
const OUTBOX_LOCAL_MESSAGE_SCOPE = `
  owner_user_id = ?
  and sender_user_id = owner_user_id
  and local_only = 1
  and (local_id = ? or ((local_id is null or local_id = '') and id = ?))
  and exists (
    select 1 from chat_pending_outbox item
    where item.owner_user_id = chat_messages.owner_user_id
      and item.thread_id = chat_messages.thread_id
      and item.local_message_id = coalesce(nullif(chat_messages.local_id, ''), chat_messages.id)
  )
`;

const READ_MUTATION_CURSOR = 'select last_cursor from chat_sync_state where id = ?';
const WRITE_MUTATION_CURSOR = `
  insert into chat_sync_state (
    id, owner_user_id, scope, thread_id, last_cursor, last_synced_at, last_error, updated_at
  )
  values (?, ?, ?, null, ?, ?, null, ?)
  on conflict(id) do update set
    last_cursor = excluded.last_cursor, last_synced_at = excluded.last_synced_at,
    last_error = null, updated_at = excluded.updated_at
`;
const mutationCursorId = (ownerUserId: string) => buildSyncStateId(ownerUserId, 'conversation_mutations');
const mutationBaselineId = (ownerUserId: string) => buildSyncStateId(ownerUserId, 'conversation_mutations_baseline');
const DELETE_MUTATION_BASELINE = 'delete from chat_sync_state where owner_user_id = ? and id in (?, ?)';
type MutationCursorRow = { last_cursor: string | null };
const readCursor = (row: MutationCursorRow | null) => row?.last_cursor ?? INITIAL_CHAT_MUTATION_CURSOR;

const READ_HISTORICAL_CHECKPOINT = `
  select generation_id as generationId, target_id as targetId, recovery_id as recoveryId,
    page_index as pageIndex, stage, page_ack as pageAck, proof, resume_cursor as resumeCursor
  from chat_historical_recovery where owner_user_id = ? and generation_id = ? and target_id = ?`;

const WRITE_HISTORICAL_CHECKPOINT = `
  insert into chat_historical_recovery
    (owner_user_id, generation_id, target_id, recovery_id, page_index, stage, page_ack, proof, resume_cursor)
  values (?, ?, ?, ?, ?, ?, ?, ?, ?)
  on conflict(owner_user_id) do update set generation_id = excluded.generation_id,
    target_id = excluded.target_id, recovery_id = excluded.recovery_id, page_index = excluded.page_index,
    stage = excluded.stage, page_ack = excluded.page_ack, proof = excluded.proof, resume_cursor = excluded.resume_cursor`;

const WRITE_HISTORICAL_ENTRY = `
  insert into chat_historical_recovery_projection (owner_user_id, page_index, message_id, message_json)
  values (?, ?, ?, ?)`;

const sameHistoricalCheckpoint = (left: ChatHistoricalRecoveryCheckpoint | null, right: ChatHistoricalRecoveryCheckpoint | null) =>
  left === right || Boolean(left && right && left.generationId === right.generationId && left.targetId === right.targetId &&
    left.recoveryId === right.recoveryId && left.pageIndex === right.pageIndex && left.stage === right.stage &&
    left.pageAck === right.pageAck && left.proof === right.proof && left.resumeCursor === right.resumeCursor);

type CompletedChatHistory = Omit<ChatHistoricalRecoveryCheckpoint, 'stage' | 'pageAck' | 'proof' | 'resumeCursor'> & {
  stage: 'complete';
  pageAck: null;
  proof: string;
  resumeCursor: string;
};

type ChatRecoveryLiveScopeRow = { hasLiveCheckpoint: 0 } | (ChatRecoveryLiveCheckpoint & { hasLiveCheckpoint: 1 });

const READ_RECOVERY_LIVE_SCOPE = `
  select (live.owner_user_id is not null) as hasLiveCheckpoint,
    live.generation_id as generationId, live.target_id as targetId, live.recovery_id as recoveryId,
    live.proof, live.page_index as pageIndex, live.page_ack as pageAck, live.event_keys as eventKeys,
    live.idle_cursor as idleCursor
  from chat_historical_recovery history
  join chat_mutation_generation generation on generation.owner_user_id = history.owner_user_id
  left join chat_recovery_live live on live.owner_user_id = history.owner_user_id
    and live.generation_id = history.generation_id and live.target_id = history.target_id
    and live.recovery_id = history.recovery_id and live.proof = history.proof
  where history.owner_user_id = ? and history.generation_id = ? and history.target_id = ?
    and history.recovery_id = ? and history.proof = ? and history.page_index = ? and history.resume_cursor = ?
    and history.stage = 'complete' and history.page_ack is null
    and generation.phase = 'RECOVERY_BLOCKED'
    and generation.observed_generation_id = history.generation_id
    and generation.observed_target_id = history.target_id
`;

const WRITE_RECOVERY_LIVE_CHECKPOINT = `
  insert into chat_recovery_live (
    owner_user_id, generation_id, target_id, recovery_id, proof, page_index, page_ack, event_keys, idle_cursor
  ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
  on conflict(owner_user_id) do update set
    generation_id = excluded.generation_id, target_id = excluded.target_id,
    recovery_id = excluded.recovery_id, proof = excluded.proof, page_index = excluded.page_index,
    page_ack = excluded.page_ack, event_keys = excluded.event_keys, idle_cursor = excluded.idle_cursor
`;

const readRecoveryLiveCheckpoint = (row: ChatRecoveryLiveScopeRow | null): ChatRecoveryLiveCheckpoint | null => {
  if (row?.hasLiveCheckpoint !== 1) return null;
  return {
    generationId: row.generationId, targetId: row.targetId, recoveryId: row.recoveryId, proof: row.proof,
    pageIndex: row.pageIndex, pageAck: row.pageAck, eventKeys: row.eventKeys, idleCursor: row.idleCursor,
  };
};

const sameRecoveryLiveCheckpoint = (
  left: ChatRecoveryLiveCheckpoint | null,
  right: ChatRecoveryLiveCheckpoint | null,
) => left === right || Boolean(left && right &&
  left.generationId === right.generationId && left.targetId === right.targetId &&
  left.recoveryId === right.recoveryId && left.proof === right.proof && left.pageIndex === right.pageIndex &&
  left.pageAck === right.pageAck && left.eventKeys === right.eventKeys && left.idleCursor === right.idleCursor);

const recoveryLiveScope = (ownerUserId: string, history: CompletedChatHistory) =>
  [ownerUserId, history.generationId, history.targetId, history.recoveryId, history.proof,
    history.pageIndex, history.resumeCursor] as const;

const READ_MUTATION_GENERATION_STATE = `
  select generation.phase, generation.active_generation_id, generation.active_target_id,
    generation.observed_generation_id, generation.observed_target_id, cursor.last_cursor
  from (select ? as owner_user_id, ? as cursor_id) owner
  left join chat_mutation_generation generation on generation.owner_user_id = owner.owner_user_id
  left join chat_sync_state cursor on cursor.id = owner.cursor_id and cursor.owner_user_id = owner.owner_user_id
`;
const WRITE_MUTATION_GENERATION_STATE = `
  insert into chat_mutation_generation (
    owner_user_id, phase, active_generation_id, active_target_id, observed_generation_id, observed_target_id
  ) values (?, ?, ?, ?, ?, ?)
  on conflict(owner_user_id) do update set
    phase = excluded.phase,
    active_generation_id = excluded.active_generation_id,
    active_target_id = excluded.active_target_id,
    observed_generation_id = excluded.observed_generation_id,
    observed_target_id = excluded.observed_target_id
`;
type MutationGenerationRow = MutationCursorRow & {
  phase: ChatMutationGenerationPhase | null;
  active_generation_id: string | null;
  active_target_id: string | null;
  observed_generation_id: string | null;
  observed_target_id: string | null;
};

const generationIdentity = (generationId: string | null, targetId: string | null) =>
  generationId !== null && targetId !== null ? { generationId, targetId } : null;

const readMutationGenerationState = (row: MutationGenerationRow | null): ChatMutationGenerationState => ({
  phase: row?.phase ?? 'RECOVERY_BLOCKED',
  active: generationIdentity(row?.active_generation_id ?? null, row?.active_target_id ?? null),
  observed: generationIdentity(row?.observed_generation_id ?? null, row?.observed_target_id ?? null),
  cursor: readCursor(row),
  persisted: row?.phase != null,
});

const sameGeneration = (left: ChatGenerationIdentity | null, right: ChatGenerationIdentity | null) =>
  left?.generationId === right?.generationId && left?.targetId === right?.targetId;

const sameMutationGenerationState = (left: ChatMutationGenerationState, right: ChatMutationGenerationState) =>
  left.phase === right.phase && left.persisted === right.persisted && left.cursor === right.cursor
  && sameGeneration(left.active, right.active) && sameGeneration(left.observed, right.observed);

const generationUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isGenerationIdentity = (value: ChatGenerationIdentity | null) =>
  value === null || (generationUuid.test(value.generationId) && generationUuid.test(value.targetId));

const isCompletedChatHistory = (checkpoint: ChatHistoricalRecoveryCheckpoint): checkpoint is CompletedChatHistory =>
  checkpoint.stage === 'complete' && checkpoint.pageAck === null && checkpoint.proof !== null &&
  generationUuid.test(checkpoint.proof) && generationUuid.test(checkpoint.recoveryId) &&
  isGenerationIdentity(checkpoint) && Number.isSafeInteger(checkpoint.pageIndex) && checkpoint.pageIndex >= 0 &&
  Boolean(checkpoint.resumeCursor && checkpoint.resumeCursor.length <= 4096);

const sameRecoveryLiveScope = (
  checkpoint: ChatRecoveryLiveCheckpoint | ChatRecoveryLivePage,
  history: CompletedChatHistory,
) => sameGeneration(checkpoint, history) && checkpoint.recoveryId === history.recoveryId &&
  checkpoint.proof === history.proof;

function validateMutationGenerationUpdate(current: ChatMutationGenerationState, next: ChatMutationGenerationUpdate) {
  if (!isGenerationIdentity(next.active) || !isGenerationIdentity(next.observed)) {
    throw new Error('chat_mutation_generation_scope_invalid');
  }
  if (next.phase === 'NORMAL') {
    if (!next.active || !sameGeneration(next.active, next.observed) || (current.persisted && (
      current.phase !== 'NORMAL' || !sameGeneration(current.active, next.active)
    ))) throw new Error('chat_mutation_generation_scope_invalid');
    return;
  }
  // A replay cursor alone cannot attest a current canonical projection. A server
  // recovery admission and completion contract must authorize a future promotion.
  if (next.phase === 'RECOVERED' || !sameGeneration(current.active, next.active)) {
    throw new Error('chat_mutation_generation_scope_invalid');
  }
}

function assertMutationGenerationScope(row: MutationGenerationRow | null, expected?: ChatGenerationIdentity) {
  const state = readMutationGenerationState(row);
  if (expected === undefined && !state.persisted) return;
  if (state.phase !== 'NORMAL' || !state.active || (expected && !sameGeneration(state.active, expected))) {
    throw new Error('chat_mutation_generation_scope_invalid');
  }
}

type ChatDb = Awaited<ReturnType<typeof getChatDb>>;

const getMutationGenerationRowSync = (db: ChatDb, ownerUserId: string) =>
  db.getFirstSync<MutationGenerationRow>(READ_MUTATION_GENERATION_STATE, ownerUserId, mutationCursorId(ownerUserId));
const getMutationGenerationRowAsync = (db: ChatDb, ownerUserId: string) =>
  db.getFirstAsync<MutationGenerationRow>(READ_MUTATION_GENERATION_STATE, ownerUserId, mutationCursorId(ownerUserId));

type ChatDiagnosticsCountRow = {
  count: number;
};

type ChatDiagnosticsStatusCountRow = {
  status: string;
  count: number;
};

type ChatDiagnosticsRecentThreadRow = Pick<
  ChatThreadRow,
  | 'id'
  | 'peer_user_id'
  | 'peer_profile_id'
  | 'peer_name'
  | 'last_message_preview'
  | 'last_message_at'
  | 'unread_count'
  | 'is_pinned'
  | 'is_archived'
  | 'local_status'
>;

type ChatDiagnosticsOutboxRow = Pick<
  ChatPendingOutboxRow,
  | 'id'
  | 'local_message_id'
  | 'thread_id'
  | 'status'
  | 'attempt_count'
  | 'next_retry_at'
  | 'error_code'
  | 'updated_at'
>;

type ChatDiagnosticsSyncRow = Pick<
  ChatSyncStateRow,
  | 'id'
  | 'scope'
  | 'thread_id'
  | 'last_cursor'
  | 'last_synced_at'
  | 'last_error'
  | 'updated_at'
>;

export type ChatStorageDiagnosticsSnapshot = {
  dbName: string;
  targetSchemaVersion: number;
  actualSchemaVersion: number;
  ownerUserId: string | null;
  generatedAt: string;
  counts: {
    threads: number;
    participants: number;
    messages: number;
    media: number;
    readStates: number;
    pendingOutbox: number;
    syncStates: number;
  };
  messageStatusCounts: { status: string; count: number }[];
  outboxStatusCounts: { status: string; count: number }[];
  recentThreads: ChatDiagnosticsRecentThreadRow[];
  pendingOutboxItems: ChatDiagnosticsOutboxRow[];
  syncStates: ChatDiagnosticsSyncRow[];
};

type ChatRepositoryOperationOptions = Pick<ChatDbOperationOptions, 'priority'> & {
  legacyProjection?: true;
  /** A list-summary refresh must not replace a private unread projection. */
  preserveUnreadCounts?: boolean;
};
type ChatTransactionOptions = ChatDbOperationOptions & {
  preferSynchronous?: boolean;
  assertActive?: () => void;
};

const runSerializedWrite = <T>(
  task: () => Promise<T>,
  options: ChatDbOperationOptions = {},
) => runSerializedChatDbOperation(task, {
  ...options,
  priority: options.priority ?? 'normal',
});

const runSerializedRead = <T>(
  task: () => Promise<T>,
  options: ChatDbOperationOptions = {},
) => runSerializedChatDbOperation(task, {
  ...options,
  priority: options.priority ?? 'normal',
});

const runBoundedSerializedRead = <T>(
  syncTask: () => T,
  asyncFallbackTask: () => Promise<T>,
  options: ChatDbOperationOptions,
) =>
  runSerializedRead(async () => {
    try {
      return syncTask();
    } catch (error) {
      if (isChatDatabaseLockedError(error)) {
        throw error;
      }
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[chat][db] bounded-sync-read-fallback', {
          label: options.label ?? 'unlabelled',
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return asyncFallbackTask();
    }
  }, options);

const runBoundedSerializedWrite = <T>(
  syncTask: () => T,
  asyncFallbackTask: () => Promise<T>,
  options: ChatDbOperationOptions,
) =>
  runSerializedWrite(async () => {
    try {
      return syncTask();
    } catch (error) {
      if (isChatDatabaseLockedError(error)) {
        throw error;
      }
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[chat][db] bounded-sync-write-fallback', {
          label: options.label ?? 'unlabelled',
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return asyncFallbackTask();
    }
  }, options);

const withBoundedSerializedTransaction = <T>(
  db: ChatDb,
  syncTask: (transactionDb: ChatDb) => T,
  asyncFallbackTask: (transactionDb: ChatDb) => Promise<T>,
  options: ChatTransactionOptions,
) =>
  runSerializedWrite(async () => {
    options.assertActive?.();
    const runAsyncTransaction = async () => {
      let result!: T;
      await db.withTransactionAsync(async () => {
        options.assertActive?.();
        result = await asyncFallbackTask(db);
        options.assertActive?.();
      });
      return result;
    };
    // Expo SQLite's async statement finalizer can retain the iOS writer lock
    // after a transaction appears to have completed. Every bounded repository
    // transaction already supplies an equivalent synchronous implementation,
    // so use that implementation by default on iOS. Callers may explicitly
    // opt out if a future transaction cannot safely run synchronously.
    if (!shouldUseSynchronousChatTransaction(Platform.OS, options.preferSynchronous)) {
      return runAsyncTransaction();
    }
    try {
      let result!: T;
      db.withTransactionSync(() => {
        result = syncTask(db);
      });
      return result;
    } catch (error) {
      if (isChatDatabaseLockedError(error)) {
        throw error;
      }
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[chat][db] bounded-sync-transaction-fallback', {
          label: options.label ?? 'unlabelled',
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return runAsyncTransaction();
    }
  }, options);

const withSerializedTransaction = async (
  _db: ChatDb,
  task: (transactionDb: ChatDb) => Promise<void>,
  options: ChatDbOperationOptions = {},
) => {
  await withSerializedChatDbTransaction(task, {
    ...options,
    priority: options.priority ?? 'normal',
  });
};

const CHAT_INCOMING_READ_UPDATE_QUERY = `
  update chat_messages
  set status = 'read', local_updated_at = ?
  where owner_user_id = ?
    and thread_id = ?
    and id = ?
    and sender_user_id = ?
    and receiver_user_id = ?
    and direction = 'incoming'
    and status not in ('read', 'deleted')
`;

const persistIncomingReadBatch = async (
  writes: ChatReceiptWrite<'read'>[],
) => {
  if (writes.length === 0) return;
  const db = await getChatDb();
  const updatedAt = nowIso();
  const affectedThreads = Array.from(
    new Map(
      writes.map((write) => [
        threadMessageKey(write.ownerUserId, write.threadId),
        { ownerUserId: write.ownerUserId, threadId: write.threadId },
      ]),
    ).values(),
  );

  try {
    await withBoundedSerializedTransaction(
      db,
      (txn) => {
        for (const write of writes) {
          txn.runSync(
            CHAT_INCOMING_READ_UPDATE_QUERY,
            updatedAt,
            write.ownerUserId,
            write.threadId,
            write.messageId,
            write.threadId,
            write.ownerUserId,
          );
        }
        for (const thread of affectedThreads) {
          refreshThreadSummaryFromMessagesSync(txn, thread.ownerUserId, thread.threadId);
        }
      },
      async (txn) => {
        for (const write of writes) {
          await txn.runAsync(
            CHAT_INCOMING_READ_UPDATE_QUERY,
            updatedAt,
            write.ownerUserId,
            write.threadId,
            write.messageId,
            write.threadId,
            write.ownerUserId,
          );
        }
        for (const thread of affectedThreads) {
          await refreshThreadSummaryFromMessages(txn, thread.ownerUserId, thread.threadId);
        }
      },
      {
        priority: 'background',
        label: 'persist-incoming-read-batch',
        lockRetryDelays: [],
      },
    );
  } catch (error) {
    if (!isChatDatabaseLockedError(error)) throw error;
    // Receipt state is an authoritative server value and will be hydrated on
    // the next sync. Never let this best-effort cache write block the outbox.
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      console.log('[chat][db] receipt-cache-write-skipped', {
        count: writes.length,
      });
    }
    return;
  }

  for (const thread of affectedThreads) {
    notify(threadListeners, thread.ownerUserId);
    notify(messageListeners, threadMessageKey(thread.ownerUserId, thread.threadId));
  }
};

const incomingReadWriteBuffer = createChatReceiptWriteBuffer<'read'>({
  persist: persistIncomingReadBatch,
  getStatusRank: () => 1,
});



const persistRecoveryLiveState = async (
  ownerUserId: string,
  history: CompletedChatHistory,
  expected: ChatRecoveryLiveCheckpoint | null,
  next: ChatRecoveryLiveCheckpoint,
  entries: ChatHistoricalRecoveryEntry[],
  assertActive: () => void,
  replacePending = false,
) => {
  const db = await getChatDb();
  const scope = recoveryLiveScope(ownerUserId, history);
  const params = [ownerUserId, next.generationId, next.targetId, next.recoveryId, next.proof, next.pageIndex,
    next.pageAck, next.eventKeys, next.idleCursor] as const;
  const writes = entries.map(({ messageId, messageJson }) => [ownerUserId, next.pageIndex, messageId, messageJson] as const);
  const clearPage = 'delete from chat_historical_recovery_projection where owner_user_id = ? and page_index = ?';
  const matchesExpected = (row: ChatRecoveryLiveScopeRow | null) =>
    row !== null && sameRecoveryLiveCheckpoint(readRecoveryLiveCheckpoint(row), expected);

  // Commit projection and acknowledgement together. The recovery projection is
  // still quarantined, and no canonical or outbox row takes part in this write.
  return withBoundedSerializedTransaction(db,
    (txn) => {
      if (!matchesExpected(txn.getFirstSync<ChatRecoveryLiveScopeRow>(READ_RECOVERY_LIVE_SCOPE, ...scope))) return false;
      if (replacePending) txn.runSync(clearPage, ownerUserId, next.pageIndex);
      for (const write of writes) txn.runSync(WRITE_HISTORICAL_ENTRY, ...write);
      txn.runSync(WRITE_RECOVERY_LIVE_CHECKPOINT, ...params);
      assertActive();
      return true;
    },
    async (txn) => {
      if (!matchesExpected(await txn.getFirstAsync<ChatRecoveryLiveScopeRow>(READ_RECOVERY_LIVE_SCOPE, ...scope))) return false;
      if (replacePending) await txn.runAsync(clearPage, ownerUserId, next.pageIndex);
      for (const write of writes) await txn.runAsync(WRITE_HISTORICAL_ENTRY, ...write);
      await txn.runAsync(WRITE_RECOVERY_LIVE_CHECKPOINT, ...params);
      return true;
    },
    { assertActive, priority: 'background', label: 'stage-chat-recovery-live' },
  );
};

const SNAPSHOT_CHECKPOINT = `select generation_id as generationId, target_id as targetId,
  recovery_id as recoveryId, proof, checkpoint_cursor as checkpointCursor, page_index as pageIndex,
  page_ack as pageAck from chat_recovery_snapshot where owner_user_id = ?`;
const RECOVERY_FEED = `select feed.generation_id as generationId, feed.target_id as targetId,
  feed.permit, feed.cursor, feed.share_read_receipts as shareReadReceipts
  from chat_recovered_feed feed join chat_mutation_generation g using (owner_user_id)
  where feed.owner_user_id = ? and g.phase = 'RECOVERED'
    and (feed.generation_id, feed.target_id) = (g.active_generation_id, g.active_target_id)`;

const matchesSnapshotScope = (
  checkpoint: ChatRecoverySnapshotCheckpoint | null,
  scope: Omit<ChatRecoverySnapshotCheckpoint, 'pageAck' | 'pageIndex'>,
) => Boolean(checkpoint && sameGeneration(checkpoint, scope) && checkpoint.recoveryId === scope.recoveryId &&
  checkpoint.proof === scope.proof && checkpoint.checkpointCursor === scope.checkpointCursor);

const sameSnapshotCheckpoint = (current: ChatRecoverySnapshotCheckpoint | null, expected: ChatRecoverySnapshotCheckpoint | null) =>
  current === expected || Boolean(current && expected && matchesSnapshotScope(current, expected) &&
    current.pageIndex === expected.pageIndex && current.pageAck === expected.pageAck);

const recoverySnapshotScope = `select 1 from chat_recovery_live live
join chat_historical_recovery history using (owner_user_id)
join chat_mutation_generation g using (owner_user_id)
where live.owner_user_id = ?
  and (live.generation_id, live.target_id, live.recovery_id, live.proof, live.idle_cursor) = (?, ?, ?, ?, ?)
  and (history.generation_id, history.target_id, history.recovery_id, history.proof) =
      (live.generation_id, live.target_id, live.recovery_id, live.proof)
  and (g.observed_generation_id, g.observed_target_id) = (live.generation_id, live.target_id)
  and g.phase in ('RECONCILING', 'RECOVERY_BLOCKED')`;

const snapshotScopeArgs = (
  ownerUserId: string,
  scope: Omit<ChatRecoverySnapshotCheckpoint, 'pageAck' | 'pageIndex'>,
) => [ownerUserId, scope.generationId, scope.targetId, scope.recoveryId, scope.proof, scope.checkpointCursor] as const;

type RecoveryWrite = { sql: string; params: (string | number | null)[] };

const recoveredConversationWrites = (
  ownerUserId: string,
  conversations: RecoveredChatMutationPage['conversations'],
): RecoveryWrite[] => conversations.flatMap((conversation) => 'removed' in conversation ? [
  { sql: 'delete from chat_recovered_messages where owner_user_id = ? and peer_id = ?',
    params: [ownerUserId, conversation.peerId] },
  { sql: 'delete from chat_recovered_conversations where owner_user_id = ? and peer_id = ?',
    params: [ownerUserId, conversation.peerId] },
] : [{
  sql: `insert into chat_recovered_conversations (owner_user_id, peer_id, conversation_json) values (?, ?, ?)
    on conflict(owner_user_id, peer_id) do update set conversation_json = excluded.conversation_json`,
  params: [ownerUserId, conversation.peerId, JSON.stringify(conversation)],
}]);

const recoveredMessageWrites = (ownerUserId: string, entries: ChatHistoricalRecoveryEntry[]): RecoveryWrite[] =>
  entries.map((entry) => {
    if (entry.kind === 'remove') return {
      sql: 'delete from chat_recovered_messages where owner_user_id = ? and message_id = ?',
      params: [ownerUserId, entry.messageId],
    };
    if (!entry.messageJson) throw new Error('chat_recovered_projection_message_missing');
    const message = readRecoveredChatMessage(ownerUserId, entry.messageJson);
    return {
      sql: `insert into chat_recovered_messages (owner_user_id, peer_id, message_id, created_at, message_json)
        values (?, ?, ?, ?, ?)
        on conflict(owner_user_id, message_id) do update set peer_id = excluded.peer_id,
          created_at = excluded.created_at, message_json = excluded.message_json`,
      params: [ownerUserId, message.thread_id, message.id, toChatHistoryTime(message.created_at), entry.messageJson],
    };
  });

// The complete manifest and replay supply membership and absence. Old v1
// rows never participate in resolving latest staged state.
const COPY_RECOVERED_MESSAGES = `
  with ranked as (
    select message_id, message_json, row_number() over (partition by message_id order by page_index desc) as rank
    from chat_historical_recovery_projection where owner_user_id = ?
  ), projected as (
    select message_id, message_json, json_extract(message_json, '$.createdAt') as created_at,
      case when json_extract(message_json, '$.senderId') = ? then json_extract(message_json, '$.receiverId')
        when json_extract(message_json, '$.receiverId') = ? then json_extract(message_json, '$.senderId') end as peer_id
    from ranked where rank = 1 and message_json is not null
  )
  insert into chat_recovered_messages (owner_user_id, peer_id, message_id, created_at, message_json)
  select owner_user_id, c.peer_id, p.message_id,
    (${CHAT_HISTORY_TIME_SQL.replaceAll('coalesce(server_created_at, created_at)', 'p.created_at')}), p.message_json
  from projected p join chat_recovered_conversations c on c.peer_id = p.peer_id
  where c.owner_user_id = ?`;

const ensureRecoveredSummariesMatch = `select count(*) as count
from chat_recovered_conversations c
where owner_user_id = ? and json_extract(conversation_json, '$.latestMessageId') is not null
  and not exists (select 1 from chat_recovered_messages m where m.owner_user_id = c.owner_user_id
    and m.peer_id = c.peer_id and m.message_id = json_extract(c.conversation_json, '$.latestMessageId'))`;

const runRecoveredWrites = async <T>(
  label: string,
  assertActive: () => void,
  sync: (db: ChatDb) => T,
  asyncTask: (db: ChatDb) => Promise<T>,
) => withBoundedSerializedTransaction(await getChatDb(), sync, asyncTask, {
  assertActive, label, priority: 'background',
});

const readRecoveredFeed = (row: (Omit<ChatRecoveredFeed, 'shareReadReceipts'> &
  { shareReadReceipts: number }) | null): ChatRecoveredFeed | null =>
  row ? { ...row, shareReadReceipts: row.shareReadReceipts === 1 } : null;

export const ChatRepository = {
  async init() {
    await getChatDb();
  },

  /** A ticket prevents an older response from undoing a pending preference change. */
  async beginReadPreferenceSnapshotFetch(
    owner: string, generation: ChatGenerationIdentity, assertActive: () => void,
  ): Promise<ChatReadPreferenceTicket | null> {
    const db = await getChatDb();
    const insert = `insert or ignore into chat_read_preference_snapshots
      (owner_user_id, generation_id, target_id) values (?, ?, ?)`;
    const select = `select local_change_epoch as epoch, local_change_pending as pending
      from chat_read_preference_snapshots where owner_user_id = ? and generation_id = ? and target_id = ?`;
    const args = [owner, generation.generationId, generation.targetId] as const;
    return withBoundedSerializedTransaction(db, (txn) => {
      assertActive(); assertMutationGenerationScope(getMutationGenerationRowSync(txn, owner), generation);
      txn.runSync(insert, ...args);
      const row = txn.getFirstSync<{ epoch: number; pending: number }>(select, ...args);
      assertActive();
      return row && row.pending === 0 && isReadPreferenceEpoch(row.epoch) ? { localChangeEpoch: row.epoch } : null;
    }, async (txn) => {
      assertActive(); assertMutationGenerationScope(await getMutationGenerationRowAsync(txn, owner), generation);
      await txn.runAsync(insert, ...args);
      const row = await txn.getFirstAsync<{ epoch: number; pending: number }>(select, ...args);
      assertActive();
      return row && row.pending === 0 && isReadPreferenceEpoch(row.epoch) ? { localChangeEpoch: row.epoch } : null;
    }, { assertActive, priority: 'background', label: 'begin-read-preference-snapshot-fetch' });
  },

  /** Call before initiating any local preference change; pending survives restart. */
  async beginLocalReadPreferenceChange(
    owner: string, generation: ChatGenerationIdentity, assertActive: () => void, desired?: boolean,
    confirmedRevision?: string | null, expectedEpoch?: number,
  ): Promise<ChatReadPreferenceTicket> {
    if (expectedEpoch !== undefined && !isReadPreferenceEpoch(expectedEpoch)) throw new Error('chat_read_preference_epoch_invalid');
    const db = await getChatDb();
    const insert = `insert or ignore into chat_read_preference_snapshots
      (owner_user_id, generation_id, target_id) values (?, ?, ?)`;
    const update = `update chat_read_preference_snapshots set local_change_epoch = local_change_epoch + 1,
      local_change_pending = 1, desired_enabled = ?,
      opt_in_base_revision = case when ? = 1 and revision = ?
        and (local_change_pending = 0 or (local_change_pending = 1 and desired_enabled = 1)) then revision else null end,
      enabled = null, revision = null
      where owner_user_id = ? and generation_id = ? and target_id = ?
        and (? is null or local_change_epoch = ?)`;
    const select = `select local_change_epoch as epoch from chat_read_preference_snapshots
      where owner_user_id = ? and generation_id = ? and target_id = ?`;
    const args = [owner, generation.generationId, generation.targetId] as const;
    const checked = (row: { epoch: number } | null) => {
      if (!row || !isReadPreferenceEpoch(row.epoch)) throw new Error('chat_read_preference_epoch_invalid');
      return { localChangeEpoch: row.epoch };
    };
    return withBoundedSerializedTransaction(db, (txn) => {
      assertActive(); assertMutationGenerationScope(getMutationGenerationRowSync(txn, owner), generation);
      txn.runSync(insert, ...args); const changed = txn.runSync(update, typeof desired === 'boolean' ? Number(desired) : null,
        Number(desired === true), isReadPreferenceRevision(confirmedRevision) ? confirmedRevision : null, ...args, expectedEpoch ?? null, expectedEpoch ?? null);
      if (!changed.changes) throw new Error('chat_read_preference_screen_stale');
      const result = checked(txn.getFirstSync<{ epoch: number }>(select, ...args)); assertActive(); return result;
    }, async (txn) => {
      assertActive(); assertMutationGenerationScope(await getMutationGenerationRowAsync(txn, owner), generation);
      await txn.runAsync(insert, ...args); const changed = await txn.runAsync(update, typeof desired === 'boolean' ? Number(desired) : null,
        Number(desired === true), isReadPreferenceRevision(confirmedRevision) ? confirmedRevision : null, ...args, expectedEpoch ?? null, expectedEpoch ?? null);
      if (!changed.changes) throw new Error('chat_read_preference_screen_stale');
      const result = checked(await txn.getFirstAsync<{ epoch: number }>(select, ...args)); assertActive(); return result;
    }, { assertActive, priority: 'user-blocking', label: 'begin-local-read-preference-change' });
  },

  /** Read current server state for a blocked opt-in without lifting its fence. */
  async beginReadPreferenceConfirmationFetch(
    owner: string, generation: ChatGenerationIdentity, assertActive: () => void,
  ): Promise<ChatReadPreferenceTicket | null> {
    const db = await getChatDb();
    const sql = `select s.local_change_epoch as epoch
      from chat_read_preference_snapshots s join chat_mutation_generation g on g.owner_user_id = s.owner_user_id
      where s.owner_user_id = ? and s.generation_id = ? and s.target_id = ?
        and s.local_change_pending = 1 and s.desired_enabled = 1 and g.phase = 'NORMAL'
        and g.active_generation_id = s.generation_id and g.active_target_id = s.target_id
        and g.observed_generation_id = s.generation_id and g.observed_target_id = s.target_id`;
    const args = [owner, generation.generationId, generation.targetId] as const;
    assertActive();
    const row = await runBoundedSerializedRead(
      () => db.getFirstSync<{ epoch: number }>(sql, ...args),
      () => db.getFirstAsync<{ epoch: number }>(sql, ...args),
      { priority: 'user-blocking', label: 'begin-read-preference-confirmation-fetch' },
    );
    assertActive();
    return row && isReadPreferenceEpoch(row.epoch) ? { localChangeEpoch: row.epoch } : null;
  },

  /** This caches display state only; a separate user action must confirm opt-in. */
  async saveReadPreferenceConfirmationSnapshot(
    owner: string, generation: ChatGenerationIdentity, ticket: ChatReadPreferenceTicket,
    snapshot: { enabled: boolean; revision: string }, assertActive: () => void,
  ): Promise<boolean> {
    if (!isReadPreferenceEpoch(ticket.localChangeEpoch) || typeof snapshot.enabled !== 'boolean' ||
      !isReadPreferenceRevision(snapshot.revision)) return false;
    const db = await getChatDb();
    const sql = `update chat_read_preference_snapshots set enabled = ?, revision = ?
      where owner_user_id = ? and generation_id = ? and target_id = ? and local_change_epoch = ?
        and local_change_pending = 1 and desired_enabled = 1 and (revision is null or length(revision) < length(?)
          or (length(revision) = length(?) and revision < ?) or (revision = ? and enabled = ?))`;
    const args = [Number(snapshot.enabled), snapshot.revision, owner, generation.generationId, generation.targetId,
      ticket.localChangeEpoch, snapshot.revision, snapshot.revision, snapshot.revision, snapshot.revision,
      Number(snapshot.enabled)] as const;
    return withBoundedSerializedTransaction(db, (txn) => {
      assertActive(); assertMutationGenerationScope(getMutationGenerationRowSync(txn, owner), generation);
      const result = txn.runSync(sql, ...args); assertActive(); return result.changes > 0;
    }, async (txn) => {
      assertActive(); assertMutationGenerationScope(await getMutationGenerationRowAsync(txn, owner), generation);
      const result = await txn.runAsync(sql, ...args); assertActive(); return result.changes > 0;
    }, { assertActive, priority: 'user-blocking', label: 'save-read-preference-confirmation-snapshot' });
  },

  async getPendingLocalReadPreferenceChange(
    owner: string, generation: ChatGenerationIdentity, assertActive: () => void,
  ): Promise<(ChatReadPreferenceTicket & { enabled: boolean; optInBaseRevision: string | null }) | null> {
    const db = await getChatDb();
    const sql = `select s.local_change_epoch as epoch, s.desired_enabled as desired, s.opt_in_base_revision as base
      from chat_read_preference_snapshots s join chat_mutation_generation g on g.owner_user_id = s.owner_user_id
      where s.owner_user_id = ? and s.generation_id = ? and s.target_id = ?
        and s.local_change_pending = 1 and s.desired_enabled in (0, 1) and g.phase = 'NORMAL'
        and g.active_generation_id = s.generation_id and g.active_target_id = s.target_id
        and g.observed_generation_id = s.generation_id and g.observed_target_id = s.target_id`;
    const args = [owner, generation.generationId, generation.targetId] as const;
    assertActive();
    const row = await runBoundedSerializedRead(
      () => db.getFirstSync<{ epoch: number; desired: number; base: string | null }>(sql, ...args),
      () => db.getFirstAsync<{ epoch: number; desired: number; base: string | null }>(sql, ...args),
      { priority: 'background', label: 'get-pending-read-preference-change' },
    );
    assertActive();
    return row && isReadPreferenceEpoch(row.epoch) && (row.desired === 0 || row.desired === 1)
      ? { localChangeEpoch: row.epoch, enabled: row.desired === 1,
        optInBaseRevision: isReadPreferenceRevision(row.base) ? row.base : null } : null;
  },

  /** Finishing a local change does not restore a snapshot; fetch a new one. */
  async finishLocalReadPreferenceChange(
    owner: string, generation: ChatGenerationIdentity, ticket: ChatReadPreferenceTicket, assertActive: () => void,
  ): Promise<boolean> {
    if (!isReadPreferenceEpoch(ticket.localChangeEpoch)) return false;
    const db = await getChatDb();
    const sql = `update chat_read_preference_snapshots set local_change_pending = 0, desired_enabled = null, opt_in_base_revision = null
      where owner_user_id = ? and generation_id = ? and target_id = ?
        and local_change_epoch = ? and local_change_pending = 1`;
    const args = [owner, generation.generationId, generation.targetId, ticket.localChangeEpoch] as const;
    return withBoundedSerializedTransaction(db, (txn) => {
      assertActive(); assertMutationGenerationScope(getMutationGenerationRowSync(txn, owner), generation);
      const result = txn.runSync(sql, ...args); assertActive(); return result.changes > 0;
    }, async (txn) => {
      assertActive(); assertMutationGenerationScope(await getMutationGenerationRowAsync(txn, owner), generation);
      const result = await txn.runAsync(sql, ...args); assertActive(); return result.changes > 0;
    }, { assertActive, priority: 'user-blocking', label: 'finish-local-read-preference-change' });
  },

  /** Only a validated server response issued under the same ticket may be cached. */
  async saveReadPreferenceSnapshot(
    owner: string, generation: ChatGenerationIdentity, ticket: ChatReadPreferenceTicket,
    snapshot: { enabled: boolean; revision: string }, assertActive: () => void,
  ): Promise<boolean> {
    if (!isReadPreferenceEpoch(ticket.localChangeEpoch) || typeof snapshot.enabled !== 'boolean' ||
      !isReadPreferenceRevision(snapshot.revision)) return false;
    const db = await getChatDb();
    const sql = `update chat_read_preference_snapshots set enabled = ?, revision = ?
      where owner_user_id = ? and generation_id = ? and target_id = ? and local_change_epoch = ?
        and local_change_pending = 0 and (revision is null or length(revision) < length(?)
          or (length(revision) = length(?) and revision < ?)
          or (revision = ? and enabled = ?))`;
    const args = [Number(snapshot.enabled), snapshot.revision, owner, generation.generationId, generation.targetId,
      ticket.localChangeEpoch, snapshot.revision, snapshot.revision, snapshot.revision, snapshot.revision,
      Number(snapshot.enabled)] as const;
    return withBoundedSerializedTransaction(db, (txn) => {
      assertActive(); assertMutationGenerationScope(getMutationGenerationRowSync(txn, owner), generation);
      const result = txn.runSync(sql, ...args); assertActive(); return result.changes > 0;
    }, async (txn) => {
      assertActive(); assertMutationGenerationScope(await getMutationGenerationRowAsync(txn, owner), generation);
      const result = await txn.runAsync(sql, ...args); assertActive(); return result.changes > 0;
    }, { assertActive, priority: 'background', label: 'save-read-preference-snapshot' });
  },

  /** Obtain this before starting visibility dwell, never retrospectively. */
  async getReadPreferenceObservationToken(
    owner: string, generation: ChatGenerationIdentity, assertActive: () => void,
  ): Promise<ChatReadPreferenceObservation | null> {
    const db = await getChatDb();
    const query = `select s.local_change_epoch as epoch, s.revision from chat_read_preference_snapshots s
      join chat_mutation_generation g on g.owner_user_id = s.owner_user_id
      where s.owner_user_id = ? and s.generation_id = ? and s.target_id = ?
        and s.local_change_pending = 0 and s.enabled = 1 and g.phase = 'NORMAL'
        and g.active_generation_id = s.generation_id and g.active_target_id = s.target_id
        and g.observed_generation_id = s.generation_id and g.observed_target_id = s.target_id`;
    const args = [owner, generation.generationId, generation.targetId] as const;
    assertActive();
    const row = await runBoundedSerializedRead(
      () => db.getFirstSync<{ epoch: number; revision: string | null }>(query, ...args),
      () => db.getFirstAsync<{ epoch: number; revision: string | null }>(query, ...args),
      { priority: 'user-blocking', label: 'get-read-preference-observation-token' },
    );
    assertActive();
    return row && isReadPreferenceEpoch(row.epoch) && isReadPreferenceRevision(row.revision)
      ? { localChangeEpoch: row.epoch, revision: row.revision, ...generation } : null;
  },

  /** Persist only after the UI has established a qualifying visibility dwell.
   * This is an observation, not public read evidence or an acknowledgement. */
  async recordQualifiedReadObservation(
    ownerUserId: string,
    peerUserId: string,
    messageId: string,
    generation: ChatGenerationIdentity,
    assertActive: () => void,
    observedOnline: boolean | null = null,
    preferenceAtDwellStart: ChatReadPreferenceObservation | null = null,
  ): Promise<boolean> {
    if (![ownerUserId, peerUserId, messageId, generation.generationId, generation.targetId].every((id) => generationUuid.test(id)) ||
        ownerUserId === peerUserId) return false;
    const db = await getChatDb();
    const insert = `insert or ignore into chat_qualified_read_observations
      (owner_user_id, generation_id, target_id, peer_user_id, message_id, qualified_at, observed_online,
       observed_preference_revision)
      select ?, ?, ?, ?, ?, ?, ?, case when ? is not null and exists (
        select 1 from chat_read_preference_snapshots s where s.owner_user_id = ? and s.generation_id = ?
          and s.target_id = ? and s.local_change_epoch = ? and s.local_change_pending = 0
          and s.enabled = 1 and s.revision = ?
      ) then ? else null end where exists (
        select 1 from chat_messages m where m.owner_user_id = ? and m.thread_id = ?
          and m.id = ? and m.sender_user_id = ? and m.receiver_user_id = ?
          and m.direction = 'incoming' and m.local_only = 0 and m.message_type <> 'system'
          and m.status <> 'deleted' and m.deleted_at is null
          and not exists (select 1 from chat_mutation_hidden h where h.owner_user_id = m.owner_user_id
            and h.thread_id = m.thread_id and h.message_id = m.id)
      )`;
    const preference = preferenceAtDwellStart && isReadPreferenceRevision(preferenceAtDwellStart.revision) &&
      isReadPreferenceEpoch(preferenceAtDwellStart.localChangeEpoch) &&
      preferenceAtDwellStart.generationId === generation.generationId &&
      preferenceAtDwellStart.targetId === generation.targetId ? preferenceAtDwellStart : null;
    const args = [ownerUserId, generation.generationId, generation.targetId, peerUserId, messageId, nowIso(),
      observedOnline === null ? null : Number(observedOnline),
      preference?.revision ?? null, ownerUserId, generation.generationId, generation.targetId,
      preference?.localChangeEpoch ?? null, preference?.revision ?? null, preference?.revision ?? null,
      ownerUserId, peerUserId, messageId, peerUserId, ownerUserId] as const;
    const recorded = await withBoundedSerializedTransaction(db, (txn) => {
      assertActive();
      assertMutationGenerationScope(getMutationGenerationRowSync(txn, ownerUserId), generation);
      const result = txn.runSync(insert, ...args);
      assertActive();
      return result.changes > 0;
    }, async (txn) => {
      assertActive();
      assertMutationGenerationScope(await getMutationGenerationRowAsync(txn, ownerUserId), generation);
      const result = await txn.runAsync(insert, ...args);
      assertActive();
      return result.changes > 0;
    }, { assertActive, priority: 'user-blocking', label: 'record-qualified-read-observation' });
    if (recorded) notify(threadListeners, ownerUserId);
    return recorded;
  },

  /** Connectivity is not preference proof. Null or a missing row is unknown. */
  async getQualifiedReadObservationProvenance(
    ownerUserId: string, peerUserId: string, messageId: string, generation: ChatGenerationIdentity,
  ): Promise<{ observedOnline: boolean | null } | null> {
    const db = await getChatDb();
    const query = `select q.observed_online as observedOnline from chat_qualified_read_observations q
      join chat_mutation_generation g on g.owner_user_id = q.owner_user_id
      where q.owner_user_id = ? and q.peer_user_id = ? and q.message_id = ? and q.generation_id = ? and q.target_id = ?
        and g.phase = 'NORMAL' and g.active_generation_id = q.generation_id and g.active_target_id = q.target_id
        and g.observed_generation_id = q.generation_id and g.observed_target_id = q.target_id`;
    const args = [ownerUserId, peerUserId, messageId, generation.generationId, generation.targetId] as const;
    const row = await runBoundedSerializedRead(
      () => db.getFirstSync<{ observedOnline: number | null }>(query, ...args),
      () => db.getFirstAsync<{ observedOnline: number | null }>(query, ...args),
      { priority: 'background', label: 'get-qualified-read-observation-provenance' },
    );
    if (!row) return null;
    return { observedOnline: row.observedOnline === 1 ? true : row.observedOnline === 0 ? false : null };
  },

  /** This local gate is necessary but not sufficient: the server must also
   * atomically compare the revision while honoring the current preference. */
  async getGuardedReadObservationRevision(
    owner: string, peer: string, message: string, generation: ChatGenerationIdentity, assertActive: () => void,
  ): Promise<string | null> {
    const db = await getChatDb();
    const query = `select q.observed_preference_revision as revision
      from chat_qualified_read_observations q
      join chat_read_preference_snapshots s on s.owner_user_id = q.owner_user_id
        and s.generation_id = q.generation_id and s.target_id = q.target_id
      join chat_mutation_generation g on g.owner_user_id = q.owner_user_id
      where q.owner_user_id = ? and q.peer_user_id = ? and q.message_id = ?
        and q.generation_id = ? and q.target_id = ? and q.state = 'private_confirmed'
        and q.observed_preference_revision is not null and s.revision = q.observed_preference_revision
        and s.enabled = 1 and s.local_change_pending = 0 and g.phase = 'NORMAL'
        and g.active_generation_id = q.generation_id and g.active_target_id = q.target_id
        and g.observed_generation_id = q.generation_id and g.observed_target_id = q.target_id
        and exists (select 1 from chat_messages m where m.owner_user_id = q.owner_user_id
          and m.thread_id = q.peer_user_id and m.id = q.message_id and m.sender_user_id = q.peer_user_id
          and m.receiver_user_id = q.owner_user_id and m.direction = 'incoming' and m.local_only = 0
          and m.message_type <> 'system' and m.status <> 'deleted' and m.deleted_at is null)
        and not exists (select 1 from chat_mutation_hidden h where h.owner_user_id = q.owner_user_id
          and h.thread_id = q.peer_user_id and h.message_id = q.message_id)`;
    const args = [owner, peer, message, generation.generationId, generation.targetId] as const;
    assertActive();
    const row = await runBoundedSerializedRead(
      () => db.getFirstSync<{ revision: string | null }>(query, ...args),
      () => db.getFirstAsync<{ revision: string | null }>(query, ...args),
      { priority: 'background', label: 'get-guarded-read-observation-revision' },
    );
    assertActive();
    return isReadPreferenceRevision(row?.revision) ? row.revision : null;
  },

  /** Old generation observations remain quarantined; this never transmits them. */
  async getQualifiedReadObservations(
    ownerUserId: string,
    generation: ChatGenerationIdentity,
    after?: { qualifiedAt: string; messageId: string; peerUserId: string },
    limit = 25,
  ) {
    const db = await getChatDb();
    const query = `select q.peer_user_id as peerUserId, q.message_id as messageId, q.qualified_at as qualifiedAt
      from chat_qualified_read_observations q join chat_mutation_generation g on g.owner_user_id = q.owner_user_id
      where q.owner_user_id = ? and q.generation_id = ? and q.target_id = ? and q.state = 'pending'
        and g.phase = 'NORMAL' and g.active_generation_id = q.generation_id and g.active_target_id = q.target_id
        and g.observed_generation_id = q.generation_id and g.observed_target_id = q.target_id
        and exists (select 1 from chat_messages m where m.owner_user_id = q.owner_user_id
          and m.thread_id = q.peer_user_id and m.id = q.message_id and m.sender_user_id = q.peer_user_id
          and m.receiver_user_id = q.owner_user_id and m.direction = 'incoming' and m.local_only = 0
          and m.message_type <> 'system' and m.status <> 'deleted' and m.deleted_at is null)
        and not exists (select 1 from chat_mutation_hidden h where h.owner_user_id = q.owner_user_id
          and h.thread_id = q.peer_user_id and h.message_id = q.message_id)
        and (? is null or (q.qualified_at, q.message_id, q.peer_user_id) > (?, ?, ?))
      order by q.qualified_at, q.message_id, q.peer_user_id limit ?`;
    const args = [ownerUserId, generation.generationId, generation.targetId,
      after?.qualifiedAt ?? null, after?.qualifiedAt ?? null, after?.messageId ?? null, after?.peerUserId ?? null,
      Math.max(1, Math.min(Number.isFinite(limit) ? Math.trunc(limit) : 25, 100))] as const;
    return runBoundedSerializedRead(
      () => db.getAllSync<{ peerUserId: string; messageId: string; qualifiedAt: string }>(query, ...args),
      () => db.getAllAsync<{ peerUserId: string; messageId: string; qualifiedAt: string }>(query, ...args),
      { priority: 'background', label: 'get-qualified-read-observations' },
    );
  },

  /** Call only after an authenticated insert or readback confirms private seen. */
  async confirmQualifiedReadPrivateSeen(
    ownerUserId: string, peerUserId: string, messageId: string,
    generation: ChatGenerationIdentity, assertActive: () => void,
  ): Promise<boolean> {
    const db = await getChatDb();
    const sql = `update chat_qualified_read_observations set state = 'private_confirmed'
      where owner_user_id = ? and generation_id = ? and target_id = ? and peer_user_id = ?
        and message_id = ? and state = 'pending'`;
    const args = [ownerUserId, generation.generationId, generation.targetId, peerUserId, messageId] as const;
    const confirmed = await withBoundedSerializedTransaction(db, (txn) => {
      assertActive();
      assertMutationGenerationScope(getMutationGenerationRowSync(txn, ownerUserId), generation);
      const result = txn.runSync(sql, ...args);
      assertActive();
      return result.changes > 0;
    }, async (txn) => {
      assertActive();
      assertMutationGenerationScope(await getMutationGenerationRowAsync(txn, ownerUserId), generation);
      const result = await txn.runAsync(sql, ...args);
      assertActive();
      return result.changes > 0;
    }, { assertActive, priority: 'background', label: 'confirm-qualified-read-private-seen' });
    if (confirmed) notify(threadListeners, ownerUserId);
    return confirmed;
  },

  /** Public work is separate from private seen and only includes observations
   * with matching, currently usable preference evidence and a local envelope. */
  async getNextPublicReadObservation(owner: string, generation: ChatGenerationIdentity) {
    const db = await getChatDb();
    const query = `select q.peer_user_id as peerUserId, q.message_id as messageId,
        q.public_attempts as attempts, q.public_next_attempt_at as nextAttemptAt
      from chat_qualified_read_observations q
      join chat_mutation_generation g on g.owner_user_id = q.owner_user_id
      join chat_read_preference_snapshots s on s.owner_user_id = q.owner_user_id
        and s.generation_id = q.generation_id and s.target_id = q.target_id
      where q.owner_user_id = ? and q.generation_id = ? and q.target_id = ?
        and q.state = 'private_confirmed' and q.public_state = 'pending'
        and q.observed_preference_revision is not null and s.revision = q.observed_preference_revision
        and s.enabled = 1 and s.local_change_pending = 0
        and g.phase = 'NORMAL' and g.active_generation_id = q.generation_id and g.active_target_id = q.target_id
        and g.observed_generation_id = q.generation_id and g.observed_target_id = q.target_id
        and exists (select 1 from chat_messages m where m.owner_user_id = q.owner_user_id
          and m.thread_id = q.peer_user_id and m.id = q.message_id and m.sender_user_id = q.peer_user_id
          and m.receiver_user_id = q.owner_user_id and m.direction = 'incoming' and m.local_only = 0
          and m.message_type <> 'system' and m.status <> 'deleted' and m.deleted_at is null)
        and not exists (select 1 from chat_mutation_hidden h where h.owner_user_id = q.owner_user_id
          and h.thread_id = q.peer_user_id and h.message_id = q.message_id)
      order by q.public_next_attempt_at, q.qualified_at, q.message_id, q.peer_user_id limit 1`;
    const args = [owner, generation.generationId, generation.targetId] as const;
    type PublicRow = { peerUserId: string; messageId: string; attempts: number; nextAttemptAt: number };
    return runBoundedSerializedRead(
      () => db.getFirstSync<PublicRow>(query, ...args),
      () => db.getFirstAsync<PublicRow>(query, ...args),
      { priority: 'background', label: 'get-next-public-read-observation' },
    );
  },

  /** Submission is a transport outcome, never canonical Read evidence. */
  async settlePublicReadObservation(
    owner: string, peer: string, message: string, generation: ChatGenerationIdentity,
    expectedAttempts: number, outcome: 'submitted' | 'withheld' | 'ineligible' | 'blocked' | 'retry',
    nextAttemptAt: number, assertActive: () => void,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(expectedAttempts) || expectedAttempts < 0 || expectedAttempts >= Number.MAX_SAFE_INTEGER ||
      !Number.isSafeInteger(nextAttemptAt) || nextAttemptAt < 0) return false;
    const db = await getChatDb();
    const sql = `update chat_qualified_read_observations set public_state = ?,
      public_attempts = public_attempts + 1,
      public_next_attempt_at = ? where owner_user_id = ? and generation_id = ? and target_id = ?
        and peer_user_id = ? and message_id = ? and state = 'private_confirmed'
        and public_state = 'pending' and public_attempts = ?`;
    const exhausted = expectedAttempts === Number.MAX_SAFE_INTEGER - 1;
    const state = exhausted && outcome === 'retry' ? 'blocked' : outcome === 'retry' ? 'pending' : outcome;
    const args = [state,
      state === 'pending' ? nextAttemptAt : 0, owner, generation.generationId, generation.targetId,
      peer, message, expectedAttempts] as const;
    return withBoundedSerializedTransaction(db, (txn) => {
      assertActive();
      assertMutationGenerationScope(getMutationGenerationRowSync(txn, owner), generation);
      const result = txn.runSync(sql, ...args);
      assertActive();
      return result.changes > 0;
    }, async (txn) => {
      assertActive();
      assertMutationGenerationScope(await getMutationGenerationRowAsync(txn, owner), generation);
      const result = await txn.runAsync(sql, ...args);
      assertActive();
      return result.changes > 0;
    }, { assertActive, priority: 'background', label: 'settle-public-read-observation' });
  },

  /** An explicit lifecycle wake may reconsider unsupported work once; it must
   * never promote missing evidence or a superseded preference revision. */
  async reconsiderBlockedPublicReadObservations(
    owner: string, generation: ChatGenerationIdentity, assertActive: () => void,
  ): Promise<void> {
    const db = await getChatDb();
    const args = [owner, generation.generationId, generation.targetId] as const;
    const drift = `update chat_qualified_read_observations set public_state = 'withheld'
      where owner_user_id = ? and generation_id = ? and target_id = ? and public_state in ('pending', 'blocked')
      and observed_preference_revision is not null and exists (
        select 1 from chat_read_preference_snapshots s where s.owner_user_id = chat_qualified_read_observations.owner_user_id
        and s.generation_id = chat_qualified_read_observations.generation_id
        and s.target_id = chat_qualified_read_observations.target_id and s.local_change_pending = 0
        and s.revision is not null and cast(s.revision as integer) > cast(chat_qualified_read_observations.observed_preference_revision as integer))`;
    const reset = `update chat_qualified_read_observations set public_state = 'pending', public_next_attempt_at = 0
      where owner_user_id = ? and generation_id = ? and target_id = ? and public_state = 'blocked'
      and public_attempts < 9007199254740991
      and observed_preference_revision is not null and exists (
        select 1 from chat_read_preference_snapshots s where s.owner_user_id = chat_qualified_read_observations.owner_user_id
        and s.generation_id = chat_qualified_read_observations.generation_id
        and s.target_id = chat_qualified_read_observations.target_id and s.local_change_pending = 0
        and s.enabled = 1 and s.revision = chat_qualified_read_observations.observed_preference_revision)`;
    await withBoundedSerializedTransaction(db, (txn) => {
      assertActive();
      assertMutationGenerationScope(getMutationGenerationRowSync(txn, owner), generation);
      txn.runSync(drift, ...args);
      txn.runSync(reset, ...args);
      assertActive();
    }, async (txn) => {
      assertActive();
      assertMutationGenerationScope(await getMutationGenerationRowAsync(txn, owner), generation);
      await txn.runAsync(drift, ...args);
      await txn.runAsync(reset, ...args);
      assertActive();
    }, { assertActive, priority: 'background', label: 'reconsider-blocked-public-reads' });
  },

  observeThreads(ownerUserId: string, listener: Listener) {
    return addListener(threadListeners, ownerUserId, listener);
  },

  async applyVersionedPrivateUnread(
    ownerUserId: string,
    generation: ChatGenerationIdentity,
    snapshot: PrivateUnreadSnapshot,
    assertActive: () => void,
  ): Promise<'applied' | 'stale'> {
    const outcome = await applyPrivateUnreadSnapshotToThreads(ownerUserId, generation, snapshot, assertActive);
    if (outcome === 'applied') notify(threadListeners, ownerUserId);
    return outcome;
  },

  observeMessages(ownerUserId: string, threadId: string, listener: Listener) {
    return addListener(messageListeners, threadMessageKey(ownerUserId, threadId), listener);
  },

  async getThreads(
    ownerUserId: string,
    options?: {
      includeArchived?: boolean;
      limit?: number;
      operationPriority?: ChatDbOperationOptions['priority'];
    },
  ): Promise<ChatThreadRow[]> {
    const db = await getChatDb();
    const includeArchived = options?.includeArchived === true;
    const limit = Math.max(1, Math.min(options?.limit ?? 200, 500));
    const query = includeArchived
      ? `
        select *
        from chat_threads
        where owner_user_id = ?
          and local_status = 'active'
        order by is_pinned desc, coalesce(last_message_at, created_at, local_updated_at) desc
        limit ?
      `
      : `
        select *
        from chat_threads
        where owner_user_id = ?
          and local_status = 'active'
          and is_archived = 0
        order by is_pinned desc, coalesce(last_message_at, created_at, local_updated_at) desc
        limit ?
      `;
    const params = [ownerUserId, limit] as const;
    return runBoundedSerializedRead(
      () => db.getAllSync<ChatThreadRow>(query, ...params),
      () => db.getAllAsync<ChatThreadRow>(query, ...params),
      {
      priority: options?.operationPriority ?? 'normal',
        label: 'get-threads',
      },
    );
  },

  async getRecentMessageActivityTimestamps(
    ownerUserId: string,
    options?: { sinceIso?: string | null; limit?: number },
  ): Promise<string[]> {
    const db = await getChatDb();
    const limit = Math.max(1, Math.min(options?.limit ?? 2000, 5000));
    const rows = await runSerializedRead(() => db.getAllAsync<{ created_at: string | null }>(
      `
        select created_at
        from chat_messages
        where owner_user_id = ?
          and status <> 'deleted'
          and (? is null or created_at >= ?)
        order by datetime(created_at) desc, datetime(local_updated_at) desc
        limit ?
      `,
      ownerUserId,
      options?.sinceIso ?? null,
      options?.sinceIso ?? null,
      limit,
    ), { priority: 'background', label: 'get-recent-message-activity' });

    return rows
      .map((row) => (typeof row?.created_at === 'string' ? row.created_at : null))
      .filter((value): value is string => Boolean(value));
  },

  async getThreadById(ownerUserId: string, threadId: string): Promise<ChatThreadRow | null> {
    const db = await getChatDb();
    const query = 'select * from chat_threads where owner_user_id = ? and id = ? limit 1';
    return runBoundedSerializedRead(
      () => db.getFirstSync<ChatThreadRow>(query, ownerUserId, threadId),
      () => db.getFirstAsync<ChatThreadRow>(query, ownerUserId, threadId),
      { priority: 'user-blocking', label: 'get-thread-by-id' },
    );
  },

  async getThreadByPeerProfileId(ownerUserId: string, peerProfileId: string): Promise<ChatThreadRow | null> {
    const db = await getChatDb();
    const query = `
        select *
        from chat_threads
        where owner_user_id = ?
          and peer_profile_id = ?
          and local_status = 'active'
        limit 1
      `;
    return runBoundedSerializedRead(
      () => db.getFirstSync<ChatThreadRow>(query, ownerUserId, peerProfileId),
      () => db.getFirstAsync<ChatThreadRow>(query, ownerUserId, peerProfileId),
      { priority: 'user-blocking', label: 'get-thread-by-peer-profile' },
    );
  },

  async hasThreadMessages(ownerUserId: string, threadId: string): Promise<boolean> {
    const db = await getChatDb();
    const query = `
        select exists (
          select 1
          from chat_messages
          where owner_user_id = ?
            and thread_id = ?
            and status <> 'deleted'
        ) as has_messages
      `;
    const row = await runBoundedSerializedRead(
      () => db.getFirstSync<{ has_messages: number }>(query, ownerUserId, threadId),
      () => db.getFirstAsync<{ has_messages: number }>(query, ownerUserId, threadId),
      { priority: 'normal', label: 'has-thread-messages' },
    );
    return row?.has_messages === 1;
  },

  async getThreadIdsWithMessages(ownerUserId: string, threadIds: string[]): Promise<Set<string>> {
    const ids = Array.from(new Set(threadIds.filter(Boolean)));
    if (ids.length === 0) {
      return new Set<string>();
    }
    const db = await getChatDb();
    const placeholders = ids.map(() => '?').join(',');
    const query = `
        select distinct thread_id
        from chat_messages
        where owner_user_id = ?
          and thread_id in (${placeholders})
          and status <> 'deleted'
      `;
    const params = [ownerUserId, ...ids] as const;
    const rows = await runBoundedSerializedRead(
      () => db.getAllSync<{ thread_id: string | null }>(query, ...params),
      () => db.getAllAsync<{ thread_id: string | null }>(query, ...params),
      { priority: 'normal', label: 'get-thread-ids-with-messages' },
    );
    return new Set(
      rows
        .map((row) => (typeof row?.thread_id === 'string' ? row.thread_id : null))
        .filter((threadId): threadId is string => Boolean(threadId)),
    );
  },

  async updateThreadPreferences(
    ownerUserId: string,
    threadId: string,
    next: { muted?: boolean; pinned?: boolean; archived?: boolean },
  ): Promise<void> {
    const db = await getChatDb();
    await runSerializedWrite(() => db.runAsync(
      `
        update chat_threads
        set is_muted = coalesce(?, is_muted),
            is_pinned = coalesce(?, is_pinned),
            is_archived = coalesce(?, is_archived),
            local_updated_at = ?
        where owner_user_id = ?
          and id = ?
      `,
      typeof next.muted === 'boolean' ? (next.muted ? 1 : 0) : null,
      typeof next.pinned === 'boolean' ? (next.pinned ? 1 : 0) : null,
      typeof next.archived === 'boolean' ? (next.archived ? 1 : 0) : null,
      nowIso(),
      ownerUserId,
      threadId,
    ), { label: 'update-thread-preferences' });
    notify(threadListeners, ownerUserId);
  },

  async updateThreadPresence(
    ownerUserId: string,
    threadId: string,
    next: { online?: boolean | null; lastActive?: string | null },
  ): Promise<void> {
    await this.updateThreadPresences(ownerUserId, [
      { threadId, ...next },
    ]);
  },

  async updateThreadPresences(
    ownerUserId: string,
    updates: {
      threadId: string;
      online?: boolean | null;
      lastActive?: string | null;
    }[],
  ): Promise<void> {
    const batch = buildThreadPresenceBatchWrite(ownerUserId, updates, nowIso());
    if (!batch) return;
    const db = await getChatDb();
    try {
      // One SQLite statement is atomic and avoids holding an exclusive iOS
      // transaction while issuing one write for every visible conversation.
      await runSerializedChatDbOperation(
        () => db.runAsync(batch.query, ...batch.params),
        { priority: 'background', label: 'update-thread-presence-batch' },
      );
    } catch (error) {
      if (isChatDatabaseLockedError(error)) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.log('[chat][db] background-presence-write-dropped', {
            ownerUserId,
            updateCount: batch.updateCount,
          });
        }
        return;
      }
      throw error;
    }
    notify(threadListeners, ownerUserId);
  },

  async updateThreadReactionPreview(
    ownerUserId: string,
    threadId: string,
    messageId: string,
    reaction: {
      emoji: string;
      userId: string;
      createdAt: string;
      targetType?: string | null;
    } | null,
  ): Promise<void> {
    const db = await getChatDb();
    await runSerializedWrite(() => db.runAsync(
      `
        update chat_threads
        set last_message_reaction_emoji = ?,
            last_message_reaction_user_id = ?,
            last_message_reaction_created_at = ?,
            last_message_reaction_target_type = ?,
            local_updated_at = ?
        where owner_user_id = ?
          and id = ?
          and last_message_id = ?
      `,
      reaction?.emoji ?? null,
      reaction?.userId ?? null,
      reaction?.createdAt ?? null,
      reaction?.targetType ?? null,
      nowIso(),
      ownerUserId,
      threadId,
      messageId,
    ), { label: 'update-thread-reaction-preview' });
    notify(threadListeners, ownerUserId);
  },

  async updateThreadActivityPreview(
    ownerUserId: string,
    threadId: string,
    activity: {
      kind: 'edit' | 'reaction';
      messageId: string;
      preview: string;
      createdAt: string;
    } | null,
  ): Promise<void> {
    const db = await getChatDb();
    await runSerializedWrite(() => db.runAsync(
      `
        update chat_threads
        set last_activity_kind = ?,
            last_activity_message_id = ?,
            last_activity_preview = ?,
            last_activity_at = ?,
            local_updated_at = ?
        where owner_user_id = ?
          and id = ?
          and (
            ? is null
            or last_activity_at is null
            or datetime(?) >= datetime(last_activity_at)
          )
          and (
            ? is null
            or datetime(?) > datetime(last_message_at)
          )
      `,
      activity?.kind ?? null,
      activity?.messageId ?? null,
      activity?.preview ?? null,
      activity?.createdAt ?? null,
      nowIso(),
      ownerUserId,
      threadId,
      activity?.createdAt ?? null,
      activity?.createdAt ?? null,
      activity?.createdAt ?? null,
      activity?.createdAt ?? null,
    ), { label: 'update-thread-activity-preview' });
    notify(threadListeners, ownerUserId);
  },

  async upsertThreads(
    ownerUserId: string,
    threads: ChatThreadRow[],
    operationOptions: ChatRepositoryOperationOptions = {},
  ): Promise<void> {
    if (threads.length === 0) return;
    const db = await getChatDb();
    const persistThreadBatchSync = (txn: ChatDb, threadBatch: ChatThreadRow[]) => {
      const generation = getMutationGenerationRowSync(txn, ownerUserId);
      if (operationOptions.legacyProjection || generation?.phase === 'RECOVERED') assertMutationGenerationScope(generation);
      for (const thread of threadBatch) {
        const incomingThread = {
          ...thread,
          unread_count: resolveThreadUnreadCount(
            ownerUserId,
            thread.peer_user_id || thread.id,
            Number(thread.unread_count) || 0,
          ),
        };
        txn.runSync(
          `
            insert into chat_threads (
              id, owner_user_id, peer_user_id, peer_profile_id, peer_name, peer_avatar_url,
              peer_verified, peer_presence_status, peer_last_active, title, thread_type, last_message_id,
              last_message_preview, last_message_sender_id, last_message_status, last_message_media_kind,
              last_message_edited_at,
              last_message_reaction_emoji, last_message_reaction_user_id, last_message_reaction_created_at,
              last_message_reaction_target_type, last_activity_kind, last_activity_message_id,
              last_activity_preview, last_activity_at, last_message_at, unread_count,
              is_muted, is_pinned, is_archived, local_status, remote_updated_at,
              local_updated_at, created_at,
              last_message_recipient_delivered_at, last_message_recipient_read_at
            )
            values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            on conflict(owner_user_id, id) do update set
              owner_user_id = excluded.owner_user_id,
              peer_user_id = excluded.peer_user_id,
              peer_profile_id = excluded.peer_profile_id,
              peer_name = excluded.peer_name,
              peer_avatar_url = excluded.peer_avatar_url,
              peer_verified = excluded.peer_verified,
              peer_presence_status = excluded.peer_presence_status,
              peer_last_active = excluded.peer_last_active,
              title = excluded.title,
              thread_type = excluded.thread_type,
              last_message_id = excluded.last_message_id,
              last_message_preview = excluded.last_message_preview,
              last_message_sender_id = excluded.last_message_sender_id,
              last_message_status = excluded.last_message_status,
              last_message_media_kind = excluded.last_message_media_kind,
              last_message_edited_at = excluded.last_message_edited_at,
              last_message_reaction_emoji = excluded.last_message_reaction_emoji,
              last_message_reaction_user_id = excluded.last_message_reaction_user_id,
              last_message_reaction_created_at = excluded.last_message_reaction_created_at,
              last_message_reaction_target_type = excluded.last_message_reaction_target_type,
              last_activity_kind = excluded.last_activity_kind,
              last_activity_message_id = excluded.last_activity_message_id,
              last_activity_preview = excluded.last_activity_preview,
              last_activity_at = excluded.last_activity_at,
              last_message_at = excluded.last_message_at,
              unread_count = case when ? = 1 then chat_threads.unread_count else excluded.unread_count end,
              is_muted = excluded.is_muted,
              is_pinned = excluded.is_pinned,
              is_archived = excluded.is_archived,
              local_status = excluded.local_status,
              remote_updated_at = excluded.remote_updated_at,
              local_updated_at = excluded.local_updated_at,
              created_at = excluded.created_at,
              ${CHAT_THREAD_RECEIPT_UPSERT_CLAUSE}
          `,
          ...toThreadParams({ ...incomingThread, owner_user_id: ownerUserId }),
          operationOptions.preserveUnreadCounts ? 1 : 0,
        );
      }
    };

    const threadBatches =
      operationOptions.priority === 'background'
        ? chunkChatMessageWrites(threads, 8)
        : [threads];
    for (const threadBatch of threadBatches) {
      await withBoundedSerializedTransaction(
        db,
        (txn) => persistThreadBatchSync(txn, threadBatch),
        async (txn) => persistThreadBatchSync(txn, threadBatch),
        {
          ...operationOptions,
          label: 'upsert-thread-cache-chunk',
          // This writer only executes synchronous statements. Keeping its iOS
          // transaction synchronous avoids Expo SQLite's async finalize race,
          // which can briefly retain the writer lock ahead of a message send.
          preferSynchronous: true,
        },
      );
    }
    notify(threadListeners, ownerUserId);
  },

  async getMessages(
    ownerUserId: string,
    threadId: string,
    options?: {
      limit?: number;
      before?: string | ChatHistoryCursor | null;
      operationPriority?: ChatDbOperationOptions['priority'];
    },
  ): Promise<ChatMessageRow[]> {
    const db = await getChatDb();
    const limit = Math.max(1, Math.min(options?.limit ?? 50, 200));
    const before = options?.before ?? null;
    const beforeTime = before ? toChatHistoryTime(typeof before === 'string' ? before : before.createdAt) : null;
    const beforeId = typeof before === 'object' ? before?.id : null;
    const keyFilter = beforeId
      ? `and ((${CHAT_HISTORY_TIME_SQL}), message.id) < (?, ?)`
      : beforeTime ? `and (${CHAT_HISTORY_TIME_SQL}) < ?` : '';
    const query = `
      select message.*, (
        message.direction = 'outgoing' and message.local_only = 1
        and message.status in ('pending', 'sending')
        and not exists (
          select 1 from chat_pending_outbox item
          where item.owner_user_id = message.owner_user_id
            and item.thread_id = message.thread_id
            and item.local_message_id = coalesce(message.local_id, message.id)
            and item.status in ('queued', 'sending')
        )
      ) as incomplete_enqueue
      from chat_messages message
      where message.owner_user_id = ? and message.thread_id = ?
        ${keyFilter}
      order by (${CHAT_HISTORY_TIME_SQL}) desc, message.id desc
      limit ?
    `;
    const params = [
      ownerUserId, threadId, ...(beforeTime ? [beforeTime] : []), ...(beforeId ? [beforeId] : []), limit,
    ];
    type CachedRow = ChatMessageRow & { incomplete_enqueue: number };
    const rows = await runBoundedSerializedRead(
      () => db.getAllSync<CachedRow>(query, ...params),
      () => db.getAllAsync<CachedRow>(query, ...params),
      {
        priority: options?.operationPriority ?? 'user-blocking',
        label: 'get-active-thread-messages',
      },
    );
    return rows.reverse().map(({ incomplete_enqueue, ...row }) => incomplete_enqueue
      ? { ...row, status: 'failed', error_code: 'local_enqueue_incomplete' }
      : row);
  },

  async getMutationGenerationState(ownerUserId: string): Promise<ChatMutationGenerationState> {
    const db = await getChatDb();
    return readMutationGenerationState(await runBoundedSerializedRead(
      () => getMutationGenerationRowSync(db, ownerUserId),
      () => getMutationGenerationRowAsync(db, ownerUserId),
      { priority: 'background', label: 'read-chat-mutation-generation' },
    ));
  },

  async getHistoricalRecoveryCheckpoint(
    ownerUserId: string,
    identity: ChatGenerationIdentity,
  ): Promise<ChatHistoricalRecoveryCheckpoint | null> {
    const db = await getChatDb();
    const scope = [ownerUserId, identity.generationId, identity.targetId] as const;
    return await runBoundedSerializedRead(
      () => db.getFirstSync<ChatHistoricalRecoveryCheckpoint>(READ_HISTORICAL_CHECKPOINT, ...scope),
      () => db.getFirstAsync<ChatHistoricalRecoveryCheckpoint>(READ_HISTORICAL_CHECKPOINT, ...scope),
      { priority: 'background', label: 'read-chat-historical-checkpoint' },
    );
  },

  async stageHistoricalRecoveryPage(
    ownerUserId: string,
    expected: ChatHistoricalRecoveryCheckpoint | null,
    checkpoint: ChatHistoricalRecoveryCheckpoint,
    entries: ChatHistoricalRecoveryEntry[],
    assertActive: () => void,
    replacePending = false,
  ): Promise<boolean> {
    const nextPageIndex = expected ? expected.pageIndex + (replacePending ? 0 : 1) : 0;
    if (expected?.stage === 'complete' || entries.length > 200 || checkpoint.pageIndex !== nextPageIndex ||
      (replacePending && (!expected || expected.stage !== checkpoint.stage)) ||
      (expected && (!sameGeneration(expected, checkpoint) || expected.recoveryId !== checkpoint.recoveryId))) {
      throw new Error('chat_historical_recovery_page_invalid');
    }
    const db = await getChatDb();
    const scope = [ownerUserId, checkpoint.generationId, checkpoint.targetId] as const;
    const values = [...scope, checkpoint.recoveryId, checkpoint.pageIndex, checkpoint.stage,
      checkpoint.pageAck, checkpoint.proof, checkpoint.resumeCursor] as const;
    const writes = entries.map(({ messageId, messageJson }) => [ownerUserId, checkpoint.pageIndex, messageId, messageJson] as const);
    const generationWrite = 'update chat_mutation_generation set phase = ? where owner_user_id = ?';
    const phase = checkpoint.stage === 'complete' ? 'RECOVERY_BLOCKED' : 'RECONCILING';
    const isCurrentGeneration = (row: MutationGenerationRow | null) => {
      const state = readMutationGenerationState(row);
      return state.persisted && (state.phase === 'RECOVERY_BLOCKED' || state.phase === 'RECONCILING') &&
        sameGeneration(state.observed, checkpoint);
    };
    // Each page owns its contribution. A refreshed pending page can omit a
    // previously visible ID. Remove its entire obsolete contribution before
    // staging the new one, without changing earlier acknowledged pages.
    const clearProjection = 'delete from chat_historical_recovery_projection where owner_user_id = ?';
    const clearPage = `${clearProjection} and page_index = ?`;
    return withBoundedSerializedTransaction(db,
      (txn) => {
        if (!isCurrentGeneration(getMutationGenerationRowSync(txn, ownerUserId)) ||
          !sameHistoricalCheckpoint(txn.getFirstSync<ChatHistoricalRecoveryCheckpoint>(READ_HISTORICAL_CHECKPOINT, ...scope), expected)) return false;
        if (!expected) txn.runSync(clearProjection, ownerUserId);
        else if (replacePending) txn.runSync(clearPage, ownerUserId, checkpoint.pageIndex);
        txn.runSync(WRITE_HISTORICAL_CHECKPOINT, ...values);
        for (const params of writes) txn.runSync(WRITE_HISTORICAL_ENTRY, ...params);
        txn.runSync(generationWrite, phase, ownerUserId);
        assertActive();
        return true;
      },
      async (txn) => {
        if (!isCurrentGeneration(await getMutationGenerationRowAsync(txn, ownerUserId)) ||
          !sameHistoricalCheckpoint(await txn.getFirstAsync<ChatHistoricalRecoveryCheckpoint>(READ_HISTORICAL_CHECKPOINT, ...scope), expected)) return false;
        if (!expected) await txn.runAsync(clearProjection, ownerUserId);
        else if (replacePending) await txn.runAsync(clearPage, ownerUserId, checkpoint.pageIndex);
        await txn.runAsync(WRITE_HISTORICAL_CHECKPOINT, ...values);
        for (const params of writes) await txn.runAsync(WRITE_HISTORICAL_ENTRY, ...params);
        await txn.runAsync(generationWrite, phase, ownerUserId);
        return true;
      },
      { assertActive, priority: 'background', label: 'stage-chat-historical-recovery' },
    );
  },

  async getChatRecoveryLiveCheckpoint(
    ownerUserId: string,
    history: ChatHistoricalRecoveryCheckpoint,
  ): Promise<ChatRecoveryLiveCheckpoint | null> {
    if (!isCompletedChatHistory(history)) return null;
    const db = await getChatDb();
    const scope = recoveryLiveScope(ownerUserId, history);
    return readRecoveryLiveCheckpoint(await runBoundedSerializedRead(
      () => db.getFirstSync<ChatRecoveryLiveScopeRow>(READ_RECOVERY_LIVE_SCOPE, ...scope),
      () => db.getFirstAsync<ChatRecoveryLiveScopeRow>(READ_RECOVERY_LIVE_SCOPE, ...scope),
      { priority: 'background', label: 'read-chat-recovery-live-checkpoint' },
    ));
  },

  async stageChatRecoveryLivePage(
    ownerUserId: string,
    history: ChatHistoricalRecoveryCheckpoint,
    expected: ChatRecoveryLiveCheckpoint | null,
    next: ChatRecoveryLivePage,
    entries: ChatHistoricalRecoveryEntry[],
    assertActive: () => void,
    replacePending = false,
  ): Promise<boolean> {
    const priorPageIndex = expected?.pageIndex ?? history.pageIndex;
    const eventKeys = next.eventKeys.split(',');
    const isValidEventKey = (key: string) => /^[1-9]\d{0,19}:[1-9]\d{0,19}:[1-9]\d{0,19}$/.test(key);
    if (!isCompletedChatHistory(history) || !sameRecoveryLiveScope(next, history) ||
      (expected && !sameRecoveryLiveScope(expected, history)) ||
      !Number.isSafeInteger(next.pageIndex) || next.pageIndex !== priorPageIndex + (replacePending ? 0 : 1) ||
      !generationUuid.test(next.pageAck) || eventKeys.length > 16 || !eventKeys.every(isValidEventKey) ||
      entries.length > 16 || (replacePending && (!expected?.pageAck || expected.idleCursor !== null ||
        next.eventKeys !== expected.eventKeys))) {
      throw new Error('chat_recovery_live_checkpoint_invalid');
    }
    return persistRecoveryLiveState(ownerUserId, history, expected, { ...next, idleCursor: null },
      entries, assertActive, replacePending);
  },

  async recordChatRecoveryLiveIdle(
    ownerUserId: string,
    history: ChatHistoricalRecoveryCheckpoint,
    expected: ChatRecoveryLiveCheckpoint | null,
    checkpointCursor: string,
    assertActive: () => void,
  ): Promise<boolean> {
    if (!isCompletedChatHistory(history) || (expected && !sameRecoveryLiveScope(expected, history)) ||
      typeof checkpointCursor !== 'string' || !checkpointCursor.length || checkpointCursor.length > 4096) {
      throw new Error('chat_recovery_live_checkpoint_invalid');
    }
    const next = expected ?? {
      generationId: history.generationId, targetId: history.targetId,
      recoveryId: history.recoveryId, proof: history.proof, pageIndex: history.pageIndex, pageAck: null, eventKeys: null,
    };
    // Keep the last durable acknowledgement for idempotent polling after idle.
    return persistRecoveryLiveState(ownerUserId, history, expected, { ...next, idleCursor: checkpointCursor },
      [], assertActive);
  },

  async getChatRecoverySnapshotCheckpoint(ownerUserId: string): Promise<ChatRecoverySnapshotCheckpoint | null> {
    const db = await getChatDb();
    return runBoundedSerializedRead(
      () => db.getFirstSync<ChatRecoverySnapshotCheckpoint>(SNAPSHOT_CHECKPOINT, ownerUserId),
      () => db.getFirstAsync<ChatRecoverySnapshotCheckpoint>(SNAPSHOT_CHECKPOINT, ownerUserId),
      { label: 'read-chat-recovery-snapshot', priority: 'background' },
    );
  },

  async stageChatRecoverySnapshot(
    ownerUserId: string,
    expected: ChatRecoverySnapshotCheckpoint | null,
    next: ChatRecoverySnapshotCheckpoint,
    conversations: ChatRecoveredConversation[],
    mode: 'restart' | 'replace' | 'advance',
    assertActive: () => void,
  ): Promise<boolean> {
    const checkCheckpoint = (current: ChatRecoverySnapshotCheckpoint | null) => {
      if (!sameSnapshotCheckpoint(current, expected)) return false;
      return mode === 'restart'
        ? next.pageIndex === 0
        : Boolean(current && matchesSnapshotScope(current, next) &&
          next.pageIndex === current.pageIndex + (mode === 'replace' ? 0 : 1));
    };
    const scoped = snapshotScopeArgs(ownerUserId, next);
    const writes: RecoveryWrite[] = [
      ...(mode === 'restart' ? [{
        sql: 'delete from chat_recovery_snapshot_conversations where owner_user_id = ?', params: [ownerUserId],
      }] : mode === 'replace' ? [{
        sql: 'delete from chat_recovery_snapshot_conversations where owner_user_id = ? and page_index = ?',
        params: [ownerUserId, next.pageIndex],
      }] : []),
      { sql: `insert into chat_recovery_snapshot values (?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(owner_user_id) do update set generation_id = excluded.generation_id, target_id = excluded.target_id,
        recovery_id = excluded.recovery_id, proof = excluded.proof, checkpoint_cursor = excluded.checkpoint_cursor,
        page_index = excluded.page_index, page_ack = excluded.page_ack`,
        params: [...scoped, next.pageIndex, next.pageAck] },
      ...conversations.map((conversation) => ({
        sql: 'insert into chat_recovery_snapshot_conversations values (?, ?, ?, ?)',
        params: [ownerUserId, conversation.peerId, next.pageIndex, JSON.stringify(conversation)],
      })),
    ];
    return runRecoveredWrites('stage-chat-recovery-snapshot', assertActive, (txn) => {
      if (!txn.getFirstSync(recoverySnapshotScope, ...scoped) ||
        !checkCheckpoint(txn.getFirstSync(SNAPSHOT_CHECKPOINT, ownerUserId))) return false;
      for (const { sql, params } of writes) txn.runSync(sql, ...params);
      assertActive();
      return true;
    }, async (txn) => {
      if (!await txn.getFirstAsync(recoverySnapshotScope, ...scoped) ||
        !checkCheckpoint(await txn.getFirstAsync(SNAPSHOT_CHECKPOINT, ownerUserId))) return false;
      for (const { sql, params } of writes) await txn.runAsync(sql, ...params);
      return true;
    });
  },

  async promoteChatRecoverySnapshot(
    ownerUserId: string,
    snapshot: ChatRecoverySnapshotCheckpoint,
    ready: RecoveredChatSnapshotReady,
    assertActive: () => void,
  ): Promise<boolean> {
    if (!matchesSnapshotScope(snapshot, ready) || ready.pageIndex !== snapshot.pageIndex + 1) {
      throw new Error('chat_recovery_promotion_snapshot_invalid');
    }
    const scoped = snapshotScopeArgs(ownerUserId, ready);
    const matchesCheckpoint = (current: ChatRecoverySnapshotCheckpoint | null) =>
      sameSnapshotCheckpoint(current, snapshot);
    const clearOwnerTables = [
      'chat_recovered_messages', 'chat_recovered_conversations', 'chat_recovered_feed',
      'chat_threads', 'chat_read_states', 'chat_participants', 'chat_view_once_status',
      'chat_mutation_hidden', 'chat_sync_state',
    ];
    const writes: RecoveryWrite[] = [
      ...clearOwnerTables.map((table) => ({ sql: `delete from ${table} where owner_user_id = ?`, params: [ownerUserId] })),
      { sql: `delete from chat_message_media where owner_user_id = ? and not exists (
        select 1 from chat_messages m where m.owner_user_id = chat_message_media.owner_user_id
          and m.thread_id = chat_message_media.thread_id and m.id = chat_message_media.message_id and m.local_only = 1
      ) and not exists (
        select 1 from chat_pending_outbox o where o.owner_user_id = chat_message_media.owner_user_id
          and o.thread_id = chat_message_media.thread_id and o.local_message_id = chat_message_media.message_id
      )`, params: [ownerUserId] },
      { sql: 'delete from chat_messages where owner_user_id = ? and local_only = 0', params: [ownerUserId] },
      { sql: 'insert into chat_recovered_feed values (?, ?, ?, ?, ?, ?)',
        params: [ownerUserId, ready.generationId, ready.targetId, ready.permit, ready.cursor, +ready.shareReadReceipts] },
      { sql: `insert into chat_recovered_conversations select owner_user_id, peer_id, conversation_json
        from chat_recovery_snapshot_conversations where owner_user_id = ?`, params: [ownerUserId] },
      { sql: COPY_RECOVERED_MESSAGES, params: [ownerUserId, ownerUserId, ownerUserId, ownerUserId] },
      // The durable feed supersedes the staging transcript. A later v2
      // revocation must have no alternative staged copy to expose or retain.
      { sql: 'delete from chat_historical_recovery where owner_user_id = ?', params: [ownerUserId] },
    ];
    const admissionParams = [ownerUserId, 'RECOVERED', ready.generationId, ready.targetId, ready.generationId, ready.targetId];
    const promote = await runRecoveredWrites('promote-chat-recovery', assertActive, (txn) => {
      if (!txn.getFirstSync(recoverySnapshotScope, ...scoped) ||
        !matchesCheckpoint(txn.getFirstSync(SNAPSHOT_CHECKPOINT, ownerUserId))) return false;
      for (const { sql, params } of writes) txn.runSync(sql, ...params);
      if (txn.getFirstSync<{ count: number }>(ensureRecoveredSummariesMatch, ownerUserId)?.count) {
        throw new Error('chat_recovered_projection_incomplete');
      }
      txn.runSync(WRITE_MUTATION_GENERATION_STATE, ...admissionParams);
      assertActive();
      return true;
    }, async (txn) => {
      if (!await txn.getFirstAsync(recoverySnapshotScope, ...scoped) ||
        !matchesCheckpoint(await txn.getFirstAsync(SNAPSHOT_CHECKPOINT, ownerUserId))) return false;
      for (const { sql, params } of writes) await txn.runAsync(sql, ...params);
      if ((await txn.getFirstAsync<{ count: number }>(ensureRecoveredSummariesMatch, ownerUserId))?.count) {
        throw new Error('chat_recovered_projection_incomplete');
      }
      await txn.runAsync(WRITE_MUTATION_GENERATION_STATE, ...admissionParams);
      return true;
    });
    if (promote) notify(threadListeners, ownerUserId);
    return promote;
  },

  async getRecoveredFeed(ownerUserId: string): Promise<ChatRecoveredFeed | null> {
    const db = await getChatDb();
    return runBoundedSerializedRead(
      () => readRecoveredFeed(db.getFirstSync(RECOVERY_FEED, ownerUserId)),
      async () => readRecoveredFeed(await db.getFirstAsync(RECOVERY_FEED, ownerUserId)),
      { label: 'read-chat-recovered-feed', priority: 'background' },
    );
  },

  async beginRecoveredFeedRenewal(
    ownerUserId: string,
    expected: ChatRecoveredFeed,
    assertActive: () => void,
  ): Promise<boolean> {
    const matchesFeed = (feed: ChatRecoveredFeed | null) => feed && sameGeneration(feed, expected) &&
      feed.permit === expected.permit && feed.cursor === expected.cursor;
    // The old canonical projection and checkpoint stay stored, hidden by the
    // held phase. Only a fresh proof may replace them. Pending work is left
    // intact and the existing hold trigger quarantines uncertain sends.
    const writes: RecoveryWrite[] = [
      { sql: `update chat_mutation_generation set phase = 'RECOVERY_BLOCKED'
        where owner_user_id = ?`, params: [ownerUserId] },
      ...[
        'chat_recovery_snapshot_conversations', 'chat_recovery_snapshot',
        'chat_historical_recovery_projection', 'chat_recovery_live', 'chat_historical_recovery',
      ].map(table => ({ sql: `delete from ${table} where owner_user_id = ?`, params: [ownerUserId] })),
    ];
    return runRecoveredWrites('begin-chat-recovered-renewal', assertActive, (txn) => {
      if (!matchesFeed(txn.getFirstSync<ChatRecoveredFeed>(RECOVERY_FEED, ownerUserId))) return false;
      for (const { sql, params } of writes) txn.runSync(sql, ...params);
      assertActive();
      return true;
    }, async (txn) => {
      if (!matchesFeed(await txn.getFirstAsync<ChatRecoveredFeed>(RECOVERY_FEED, ownerUserId))) return false;
      for (const { sql, params } of writes) await txn.runAsync(sql, ...params);
      return true;
    });
  },

  async getRecoveredConversations(ownerUserId: string): Promise<ChatRecoveredConversation[]> {
    const db = await getChatDb();
    const query = `select conversation_json from chat_recovered_conversations c
      join chat_mutation_generation g using (owner_user_id)
      where c.owner_user_id = ? and g.phase = 'RECOVERED'
      order by json_extract(conversation_json, '$.pinned') desc, json_extract(conversation_json, '$.latestAt') desc, peer_id`;
    const rows = await runBoundedSerializedRead(
      () => db.getAllSync<{ conversation_json: string }>(query, ownerUserId),
      () => db.getAllAsync<{ conversation_json: string }>(query, ownerUserId),
      { label: 'read-chat-recovered-conversations', priority: 'user-blocking' },
    );
    return rows.map(({ conversation_json }) => JSON.parse(conversation_json) as ChatRecoveredConversation);
  },

  async getRecoveredConversation(ownerUserId: string, peerId: string): Promise<ChatRecoveredConversation | null> {
    const db = await getChatDb();
    const query = `select conversation_json from chat_recovered_conversations c
      join chat_mutation_generation g using (owner_user_id)
      where c.owner_user_id = ? and g.phase = 'RECOVERED' and c.peer_id = ?`;
    const row = await runBoundedSerializedRead(
      () => db.getFirstSync<{ conversation_json: string }>(query, ownerUserId, peerId),
      () => db.getFirstAsync<{ conversation_json: string }>(query, ownerUserId, peerId),
      { label: 'read-chat-recovered-conversation', priority: 'user-blocking' },
    );
    return row ? JSON.parse(row.conversation_json) as ChatRecoveredConversation : null;
  },

  async getRecoveredMessages(
    ownerUserId: string, peerId: string, options: { limit?: number; before?: ChatHistoryCursor | null } = {},
  ): Promise<ChatMessageRow[]> {
    const db = await getChatDb();
    const query = `select message_json from chat_recovered_messages m
      join chat_mutation_generation g using (owner_user_id)
      where m.owner_user_id = ? and g.phase = 'RECOVERED' and m.peer_id = ?
      ${options.before ? 'and (m.created_at, m.message_id) < (?, ?)' : ''}
      order by m.created_at desc, m.message_id desc limit ?`;
    const params = [ownerUserId, peerId,
      ...(options.before ? [toChatHistoryTime(options.before.createdAt), options.before.id] : []),
      Math.max(1, Math.min(options.limit ?? 50, 200))];
    const rows = await runBoundedSerializedRead(
      () => db.getAllSync<{ message_json: string }>(query, ...params),
      () => db.getAllAsync<{ message_json: string }>(query, ...params),
      { label: 'read-chat-recovered-messages', priority: 'user-blocking' },
    );
    return rows.reverse().map(({ message_json }) => readRecoveredChatMessage(ownerUserId, message_json));
  },

  async getRecoveredPendingCount(ownerUserId: string, peerId?: string): Promise<number> {
    const db = await getChatDb();
    const query = `select count(*) as count from chat_outbox_recovery_quarantine q
      join chat_pending_outbox o on o.id = q.outbox_id and o.owner_user_id = q.owner_user_id
      join chat_mutation_generation g on g.owner_user_id = q.owner_user_id and g.phase = 'RECOVERED'
      where q.owner_user_id = ?
      ${peerId ? `and o.thread_id = ? and exists (select 1 from chat_recovered_conversations c
        where c.owner_user_id = o.owner_user_id and c.peer_id = o.thread_id)` : ''}`;
    const params = peerId ? [ownerUserId, peerId] : [ownerUserId];
    const row = await runBoundedSerializedRead(
      () => db.getFirstSync<{ count: number }>(query, ...params),
      () => db.getFirstAsync<{ count: number }>(query, ...params),
      { label: 'read-chat-recovered-pending-count', priority: 'user-blocking' },
    );
    return row?.count ?? 0;
  },

  async applyRecoveredMutationPage(
    ownerUserId: string,
    expected: ChatRecoveredFeed,
    page: RecoveredChatMutationPage,
    assertActive: () => void,
  ): Promise<boolean> {
    const matchesFeed = (row: ChatRecoveredFeed | null) => row && sameGeneration(row, expected) &&
      row.permit === expected.permit && row.cursor === expected.cursor;
    const writes = [...recoveredConversationWrites(ownerUserId, page.conversations),
      ...recoveredMessageWrites(ownerUserId, page.entries),
      { sql: 'update chat_recovered_feed set cursor = ? where owner_user_id = ?', params: [page.nextCursor, ownerUserId] }];
    const applied = await runRecoveredWrites('apply-chat-recovered-mutation-page', assertActive, (txn) => {
      if (!matchesFeed(txn.getFirstSync(RECOVERY_FEED, ownerUserId))) return false;
      for (const { sql, params } of writes) txn.runSync(sql, ...params);
      assertActive();
      return true;
    }, async (txn) => {
      if (!matchesFeed(await txn.getFirstAsync(RECOVERY_FEED, ownerUserId))) return false;
      for (const { sql, params } of writes) await txn.runAsync(sql, ...params);
      return true;
    });
    if (applied) {
      notify(threadListeners, ownerUserId);
      for (const { peerId } of page.conversations) notify(messageListeners, threadMessageKey(ownerUserId, peerId));
    }
    return applied;
  },

  async recordMutationGenerationState(
    ownerUserId: string,
    expected: ChatMutationGenerationState,
    next: ChatMutationGenerationUpdate,
    assertActive: () => void,
  ): Promise<boolean> {
    validateMutationGenerationUpdate(expected, next);
    const db = await getChatDb();
    const scope = [ownerUserId, mutationCursorId(ownerUserId), mutationBaselineId(ownerUserId)] as const;
    const params = [ownerUserId, next.phase, next.active?.generationId ?? null, next.active?.targetId ?? null,
      next.observed?.generationId ?? null, next.observed?.targetId ?? null];
    const bindInitialGeneration = !expected.persisted && next.phase === 'NORMAL';
    return withBoundedSerializedTransaction(db,
      (txn) => {
        const current = readMutationGenerationState(getMutationGenerationRowSync(txn, ownerUserId));
        if (!sameMutationGenerationState(current, expected)) return false;
        // A previously unversioned numeric cursor has no proof that it belongs to
        // this server generation. Rebuild the v1 baseline without clearing messages.
        if (bindInitialGeneration) txn.runSync(DELETE_MUTATION_BASELINE, ...scope);
        txn.runSync(WRITE_MUTATION_GENERATION_STATE, ...params);
        assertActive();
        return true;
      },
      async (txn) => {
        const current = readMutationGenerationState(await getMutationGenerationRowAsync(txn, ownerUserId));
        if (!sameMutationGenerationState(current, expected)) return false;
        if (bindInitialGeneration) await txn.runAsync(DELETE_MUTATION_BASELINE, ...scope);
        await txn.runAsync(WRITE_MUTATION_GENERATION_STATE, ...params);
        return true;
      },
      { assertActive, priority: 'background', label: 'write-chat-mutation-generation' },
    );
  },

  async getMutationCursor(ownerUserId: string, generation?: ChatGenerationIdentity): Promise<string> {
    const db = await getChatDb();
    const row = await runBoundedSerializedRead(
      () => getMutationGenerationRowSync(db, ownerUserId),
      () => getMutationGenerationRowAsync(db, ownerUserId),
      { priority: 'background', label: 'read-chat-mutation-cursor' },
    );
    assertMutationGenerationScope(row, generation);
    return readCursor(row);
  },

  async hasMutationBaseline(ownerUserId: string, generation?: ChatGenerationIdentity): Promise<boolean> {
    const db = await getChatDb();
    const key = mutationBaselineId(ownerUserId);
    const state = await runBoundedSerializedRead(
      () => {
        assertMutationGenerationScope(getMutationGenerationRowSync(db, ownerUserId), generation);
        return db.getFirstSync<MutationCursorRow>(READ_MUTATION_CURSOR, key);
      },
      async () => {
        assertMutationGenerationScope(await getMutationGenerationRowAsync(db, ownerUserId), generation);
        return db.getFirstAsync<MutationCursorRow>(READ_MUTATION_CURSOR, key);
      },
      { priority: 'background', label: 'read-chat-mutation-baseline' },
    );
    return state?.last_cursor === 'complete';
  },

  async markMutationBaselineComplete(
    ownerUserId: string,
    assertActive?: () => void,
    generation?: ChatGenerationIdentity,
  ): Promise<void> {
    const db = await getChatDb();
    const at = nowIso();
    const params = [mutationBaselineId(ownerUserId), ownerUserId, 'conversation_mutations_baseline', 'complete', at, at];
    await withBoundedSerializedTransaction(db,
      (txn) => {
        assertMutationGenerationScope(getMutationGenerationRowSync(txn, ownerUserId), generation);
        txn.runSync(WRITE_MUTATION_CURSOR, ...params);
        assertActive?.();
      },
      async (txn) => {
        assertMutationGenerationScope(await getMutationGenerationRowAsync(txn, ownerUserId), generation);
        await txn.runAsync(WRITE_MUTATION_CURSOR, ...params);
      },
      { assertActive, priority: 'background', label: 'write-chat-mutation-baseline' },
    );
  },

  async resetMutationBaseline(
    ownerUserId: string,
    expectedCursor: string,
    assertActive?: () => void,
    generation?: ChatGenerationIdentity,
  ): Promise<boolean> {
    if (!isChatMutationCursor(expectedCursor)) throw new Error('chat_mutation_cursor_invalid');
    const db = await getChatDb();
    const cursorKey = mutationCursorId(ownerUserId);
    const params = [ownerUserId, cursorKey, mutationBaselineId(ownerUserId)];
    return withBoundedSerializedTransaction(db,
      (txn) => {
        const row = getMutationGenerationRowSync(txn, ownerUserId);
        assertMutationGenerationScope(row, generation);
        if (readCursor(row) !== expectedCursor) return false;
        txn.runSync(DELETE_MUTATION_BASELINE, ...params);
        assertActive?.();
        return true;
      },
      async (txn) => {
        const row = await getMutationGenerationRowAsync(txn, ownerUserId);
        assertMutationGenerationScope(row, generation);
        if (readCursor(row) !== expectedCursor) return false;
        await txn.runAsync(DELETE_MUTATION_BASELINE, ...params);
        return true;
      },
      { assertActive, priority: 'background', label: 'reset-chat-mutation-cursor' },
    );
  },

  async getCachedCanonicalKeys(
    ownerUserId: string,
    options: { afterId?: string | null; limit?: number } = {},
  ): Promise<ChatMutationKey[]> {
    const db = await getChatDb();
    const limit = Math.max(1, Math.min(options.limit ?? 100, 200));
    const query = `
      select id as messageId, thread_id as threadId from chat_messages
      where owner_user_id = ? and server_created_at is not null and local_only = 0
        and message_type <> 'system' and length(id) = 36
        and id not glob '*[^0-9a-fA-F-]*'
        and id > ?
      order by id
      limit ?
    `;
    const params = [ownerUserId, options.afterId ?? '', limit];
    return runBoundedSerializedRead(
      () => db.getAllSync<ChatMutationKey>(query, ...params),
      () => db.getAllAsync<ChatMutationKey>(query, ...params),
      { priority: 'background', label: 'get-chat-cached-canonical-keys' },
    );
  },

  async getMutationHiddenMessageIds(ownerUserId: string, threadId: string): Promise<string[]> {
    const db = await getChatDb();
    const query = 'select message_id from chat_mutation_hidden where owner_user_id = ? and thread_id = ?';
    const rows = await runBoundedSerializedRead(
      () => db.getAllSync<{ message_id: string }>(query, ownerUserId, threadId),
      () => db.getAllAsync<{ message_id: string }>(query, ownerUserId, threadId),
      { priority: 'user-blocking', label: 'get-chat-mutation-hidden-ids' },
    );
    return rows.map((row) => row.message_id);
  },

  async applyMutationPage(page: ChatMutationPage, generation?: ChatGenerationIdentity): Promise<boolean> {
    validateChatMutationPage(page);
    const { ownerUserId, fromCursor, nextCursor, assertActive } = page;
    const db = await getChatDb();
    const key = mutationCursorId(ownerUserId);
    const ids = [...page.upserts.map((row) => row.id), ...page.removals.map((row) => row.messageId)];
    const threads = new Set([...page.upserts.map((row) => row.thread_id), ...page.removals.map((row) => row.threadId)]);
    const query = `select * from chat_messages where owner_user_id = ? and id in (${ids.map(() => '?').join(', ')})`;
    const at = nowIso();
    const params = [key, ownerUserId, 'conversation_mutations', nextCursor, at, at];
    const applied = await withBoundedSerializedTransaction(db,
      (txn) => {
        const row = getMutationGenerationRowSync(txn, ownerUserId);
        assertMutationGenerationScope(row, generation);
        if (readCursor(row) !== fromCursor) return false;
        const current = ids.length ? txn.getAllSync<ChatMessageRow>(query, ownerUserId, ...ids) : [];
        for (const write of buildChatMutationWrites(page, current)) txn.runSync(write.sql, ...write.params);
        for (const threadId of threads) refreshThreadSummaryFromMessagesSync(txn, ownerUserId, threadId);
        txn.runSync(WRITE_MUTATION_CURSOR, ...params);
        assertActive?.();
        return true;
      },
      async (txn) => {
        const row = await getMutationGenerationRowAsync(txn, ownerUserId);
        assertMutationGenerationScope(row, generation);
        if (readCursor(row) !== fromCursor) return false;
        const current = ids.length ? await txn.getAllAsync<ChatMessageRow>(query, ownerUserId, ...ids) : [];
        for (const write of buildChatMutationWrites(page, current)) await txn.runAsync(write.sql, ...write.params);
        for (const threadId of threads) await refreshThreadSummaryFromMessages(txn, ownerUserId, threadId);
        await txn.runAsync(WRITE_MUTATION_CURSOR, ...params);
        return true;
      },
      { assertActive, priority: 'background', label: 'apply-chat-mutation-page' },
    );
    if (applied && threads.size) {
      notify(threadListeners, ownerUserId);
      for (const threadId of threads) notify(messageListeners, threadMessageKey(ownerUserId, threadId));
    }
    return applied;
  },

  async upsertMessages(
    ownerUserId: string,
    threadId: string,
    messages: ChatMessageRow[],
    operationOptions: ChatRepositoryOperationOptions = {},
  ): Promise<void> {
    if (messages.length === 0) return;
    const db = await getChatDb();
    const normalizedMessages = messages.map((message) => ({
      ...message,
      owner_user_id: ownerUserId,
      thread_id: threadId,
    }));

    const persistMessages = async (
      txn: ChatDb,
      messageBatch: ChatMessageRow[],
      refreshSummary: boolean,
    ) => {
      const generation = await getMutationGenerationRowAsync(txn, ownerUserId);
      if (operationOptions.legacyProjection || generation?.phase === 'RECOVERED') assertMutationGenerationScope(generation);
      const canonicalMessages = messageBatch.filter(
        (message) => message.sender_user_id === ownerUserId &&
          message.local_id && !message.local_only && !String(message.id).startsWith('temp-'),
      );

      for (const cleanupBatch of chunkChatMessageWrites(
        canonicalMessages,
        CHAT_MESSAGE_CLEANUP_BATCH_SIZE,
      )) {
        await txn.runAsync(
          `
            delete from chat_messages
            where owner_user_id = ?
              and thread_id = ?
              and sender_user_id = owner_user_id
              and local_only = 1
              and (${buildCanonicalMessageCleanupPredicates(cleanupBatch.length)})
          `,
          ownerUserId,
          threadId,
          ...cleanupBatch.flatMap((message) => [message.local_id, message.id]),
        );
      }

      for (const writeBatch of chunkChatMessageWrites(
        messageBatch,
        CHAT_MESSAGE_WRITE_BATCH_SIZE,
      )) {
        await txn.runAsync(
          `
            insert into chat_messages (${CHAT_MESSAGE_INSERT_COLUMNS})
            values ${buildChatMessageValueGroups(writeBatch.length)}
            ${CHAT_MESSAGE_UPSERT_CLAUSE}
          `,
          ...writeBatch.flatMap(toMessageParams),
        );
      }

      if (refreshSummary) {
        await refreshThreadSummaryFromMessages(txn, ownerUserId, threadId);
      }
    };

    const persistMessagesSync = (
      txn: ChatDb,
      messageBatch: ChatMessageRow[],
      refreshSummary: boolean,
    ) => {
      const generation = getMutationGenerationRowSync(txn, ownerUserId);
      if (operationOptions.legacyProjection || generation?.phase === 'RECOVERED') assertMutationGenerationScope(generation);
      const canonicalMessages = messageBatch.filter(
        (message) => message.sender_user_id === ownerUserId &&
          message.local_id && !message.local_only && !String(message.id).startsWith('temp-'),
      );

      for (const cleanupBatch of chunkChatMessageWrites(
        canonicalMessages,
        CHAT_MESSAGE_CLEANUP_BATCH_SIZE,
      )) {
        txn.runSync(
          `
            delete from chat_messages
            where owner_user_id = ?
              and thread_id = ?
              and sender_user_id = owner_user_id
              and local_only = 1
              and (${buildCanonicalMessageCleanupPredicates(cleanupBatch.length)})
          `,
          ownerUserId,
          threadId,
          ...cleanupBatch.flatMap((message) => [message.local_id, message.id]),
        );
      }

      for (const writeBatch of chunkChatMessageWrites(
        messageBatch,
        CHAT_MESSAGE_WRITE_BATCH_SIZE,
      )) {
        txn.runSync(
          `
            insert into chat_messages (${CHAT_MESSAGE_INSERT_COLUMNS})
            values ${buildChatMessageValueGroups(writeBatch.length)}
            ${CHAT_MESSAGE_UPSERT_CLAUSE}
          `,
          ...writeBatch.flatMap(toMessageParams),
        );
      }

      if (refreshSummary) {
        refreshThreadSummaryFromMessagesSync(txn, ownerUserId, threadId);
      }
    };

    if (
      operationOptions.priority === 'background' &&
      normalizedMessages.length > CHAT_MESSAGE_WRITE_BATCH_SIZE
    ) {
      const batches = chunkChatMessageWrites(
        normalizedMessages,
        CHAT_MESSAGE_WRITE_BATCH_SIZE,
      );
      for (let index = 0; index < batches.length; index += 1) {
        await withBoundedSerializedTransaction(
          db,
          (txn) => persistMessagesSync(txn, batches[index], index === batches.length - 1),
          (txn) => persistMessages(txn, batches[index], index === batches.length - 1),
          { ...operationOptions, label: 'upsert-message-cache-chunk' },
        );
      }
    } else {
      await withBoundedSerializedTransaction(
        db,
        (txn) => persistMessagesSync(txn, normalizedMessages, true),
        (txn) => persistMessages(txn, normalizedMessages, true),
        { ...operationOptions, label: 'upsert-messages' },
      );
    }
    notify(threadListeners, ownerUserId);
    notify(messageListeners, threadMessageKey(ownerUserId, threadId));
  },

  async listMediaPreparations(ownerUserId: string, threadId: string): Promise<ChatMediaReservationScope[]> {
    const db = await getChatDb();
    const sql = `select payload_json from chat_pending_outbox
      where owner_user_id = ? and thread_id = ? and status = 'queued'
        and error_code = '${CHAT_MEDIA_PREPARING}' and ${OUTBOX_OPERATION_NOT_QUARANTINED}
      order by (select sequence from chat_outbox_sequence where outbox_id = chat_pending_outbox.id)`;
    const rows = await runBoundedSerializedRead(
      () => db.getAllSync<{ payload_json: string }>(sql, ownerUserId, threadId),
      () => db.getAllAsync<{ payload_json: string }>(sql, ownerUserId, threadId),
      { priority: 'user-blocking', label: 'list-media-preparations' },
    );
    return rows.map((row) => parseMediaReservationPayload(row.payload_json)).filter(
      (scope): scope is ChatMediaReservationScope => Boolean(scope &&
        scope.ownerUserId === ownerUserId && scope.threadId === threadId),
    );
  },

  async getMediaPreparationMessage(scope: ChatMediaReservationScope): Promise<ChatMessageRow | null> {
    const db = await getChatDb();
    const sql = `select message.* from chat_messages message
      join chat_pending_outbox item on item.owner_user_id = message.owner_user_id
        and item.thread_id = message.thread_id and item.local_message_id = message.id
      where item.id = ? and item.owner_user_id = ? and item.thread_id = ?
        and item.error_code = '${CHAT_MEDIA_PREPARING}' and item.status = 'queued' and item.payload_json = ?`;
    const params = [scope.messageId, scope.ownerUserId, scope.threadId, mediaReservationPayload(scope)] as const;
    return runBoundedSerializedRead(
      () => db.getFirstSync<ChatMessageRow>(sql, ...params),
      () => db.getFirstAsync<ChatMessageRow>(sql, ...params),
      { priority: 'user-blocking', label: 'get-media-preparation-message' },
    );
  },

  // All reservation transitions are transactional: the ordering marker
  // and its local message are never committed independently.
  async reserveMediaPreparation(
    scope: ChatMediaReservationScope, message: ChatMessageRow, maxAttempts: number,
    assertActive: () => void,
  ): Promise<boolean> {
    if (message.owner_user_id !== scope.ownerUserId || message.sender_user_id !== scope.ownerUserId ||
        message.thread_id !== scope.threadId || message.receiver_user_id !== scope.threadId ||
        message.id !== scope.messageId || (message.local_id || message.id) !== scope.messageId ||
        message.local_only !== 1 || Boolean(message.is_view_once) !== (scope.kind === 'view_once') ||
        !Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
      throw new Error('chat_media_reservation_identity_mismatch');
    }
    const db = await getChatDb();
    const now = nowIso();
    const insertParams = mediaReservationInsertParams(scope, now, maxAttempts);
    const messageQuery = `insert into chat_messages (${CHAT_MESSAGE_INSERT_COLUMNS})
      values ${buildChatMessageValueGroups(1)} ${CHAT_MESSAGE_UPSERT_CLAUSE}`;
    const messageParams = toMessageParams(message);
    const existingMessage = 'select 1 as found from chat_messages where owner_user_id = ? and id = ?';
    const reserve = await withBoundedSerializedTransaction(db, (txn) => {
      assertActive();
      if (txn.getFirstSync(existingMessage, scope.ownerUserId, scope.messageId)) return false;
      if (txn.runSync(INSERT_MEDIA_RESERVATION, ...insertParams).changes !== 1) return false;
      if (txn.runSync(messageQuery, ...messageParams).changes !== 1) throw new Error('chat_media_reservation_projection_failed');
      refreshThreadSummaryFromMessagesSync(txn, scope.ownerUserId, scope.threadId);
      assertActive();
      return true;
    }, async (txn) => {
      assertActive();
      if (await txn.getFirstAsync(existingMessage, scope.ownerUserId, scope.messageId)) return false;
      if ((await txn.runAsync(INSERT_MEDIA_RESERVATION, ...insertParams)).changes !== 1) return false;
      if ((await txn.runAsync(messageQuery, ...messageParams)).changes !== 1) throw new Error('chat_media_reservation_projection_failed');
      await refreshThreadSummaryFromMessages(txn, scope.ownerUserId, scope.threadId);
      assertActive();
      return true;
    }, { assertActive, priority: 'user-blocking', label: 'reserve-media-preparation',
      lockRetryDelays: CHAT_DB_DURABLE_ENQUEUE_LOCK_RETRY_DELAYS, preferSynchronous: true });
    if (reserve) {
      notify(threadListeners, scope.ownerUserId);
      notify(messageListeners, threadMessageKey(scope.ownerUserId, scope.threadId));
    }
    return reserve;
  },

  async promoteMediaPreparation(
    scope: ChatMediaReservationScope, message: ChatMessageRow, item: ChatPendingOutboxRow,
    assertActive: () => void,
  ): Promise<boolean> {
    if (message.owner_user_id !== scope.ownerUserId || message.sender_user_id !== scope.ownerUserId ||
        message.thread_id !== scope.threadId || message.receiver_user_id !== scope.threadId ||
        message.id !== scope.messageId || (message.local_id || message.id) !== scope.messageId || message.local_only !== 1 ||
        Boolean(message.is_view_once) !== (scope.kind === 'view_once') ||
        item.id !== scope.messageId || item.local_message_id !== scope.messageId ||
        item.owner_user_id !== scope.ownerUserId || item.thread_id !== scope.threadId ||
        item.status !== 'queued' || item.attempt_count !== 0 || item.error_code !== null) {
      throw new Error('chat_media_reservation_identity_mismatch');
    }
    validatePreparedMediaPayload(scope, item.payload_json);
    const db = await getChatDb();
    const params = [item.payload_json, nowIso(), ...mediaReservationWhereParams(scope)] as const;
    const messageQuery = `insert into chat_messages (${CHAT_MESSAGE_INSERT_COLUMNS})
      values ${buildChatMessageValueGroups(1)} ${CHAT_MESSAGE_UPSERT_CLAUSE}`;
    const messageParams = toMessageParams(message);
    const projection = `select 1 as found from chat_messages where owner_user_id = ? and thread_id = ?
      and id = ? and sender_user_id = ? and local_only = 1`;
    const projectionParams = [scope.ownerUserId, scope.threadId, scope.messageId, scope.ownerUserId] as const;
    const promoted = await withBoundedSerializedTransaction(db, (txn) => {
      assertActive();
      if (!txn.getFirstSync(projection, ...projectionParams)) return false;
      if (txn.runSync(PROMOTE_MEDIA_RESERVATION, ...params).changes !== 1) return false;
      if (txn.runSync(messageQuery, ...messageParams).changes !== 1) throw new Error('chat_media_reservation_projection_failed');
      refreshThreadSummaryFromMessagesSync(txn, scope.ownerUserId, scope.threadId);
      assertActive();
      return true;
    }, async (txn) => {
      assertActive();
      if (!await txn.getFirstAsync(projection, ...projectionParams)) return false;
      if ((await txn.runAsync(PROMOTE_MEDIA_RESERVATION, ...params)).changes !== 1) return false;
      if ((await txn.runAsync(messageQuery, ...messageParams)).changes !== 1) throw new Error('chat_media_reservation_projection_failed');
      await refreshThreadSummaryFromMessages(txn, scope.ownerUserId, scope.threadId);
      assertActive();
      return true;
    }, { assertActive, priority: 'user-blocking', label: 'promote-media-preparation',
      lockRetryDelays: CHAT_DB_DURABLE_ENQUEUE_LOCK_RETRY_DELAYS, preferSynchronous: true });
    if (promoted) {
      notify(threadListeners, scope.ownerUserId);
      notify(messageListeners, threadMessageKey(scope.ownerUserId, scope.threadId));
    }
    return promoted;
  },

  async reselectMediaPreparation(
    previous: ChatMediaReservationScope, next: ChatMediaReservationScope, assertActive: () => void,
  ): Promise<boolean> {
    const nextPayload = validateMediaReselection(previous, next);
    const db = await getChatDb();
    const params = [nextPayload, nowIso(), ...mediaReservationWhereParams(previous)] as const;
    return withBoundedSerializedTransaction(db, (txn) => {
      assertActive();
      const updated = txn.runSync(RESELECT_MEDIA_RESERVATION, ...params).changes === 1;
      assertActive(); return updated;
    }, async (txn) => {
      assertActive();
      const updated = (await txn.runAsync(RESELECT_MEDIA_RESERVATION, ...params)).changes === 1;
      assertActive(); return updated;
    }, { assertActive, priority: 'user-blocking', label: 'reselect-media-preparation' });
  },

  async cancelMediaPreparation(scope: ChatMediaReservationScope, assertActive: () => void): Promise<boolean> {
    const db = await getChatDb();
    const params = [nowIso(), ...mediaReservationWhereParams(scope)] as const;
    const remove = `delete from chat_messages where owner_user_id = ? and thread_id = ?
      and id = ? and local_only = 1 and sender_user_id = ?`;
    const removeParams = [scope.ownerUserId, scope.threadId, scope.messageId, scope.ownerUserId] as const;
    const cancelled = await withBoundedSerializedTransaction(db, (txn) => {
      assertActive();
      if (txn.runSync(CANCEL_MEDIA_RESERVATION, ...params).changes !== 1) return false;
      txn.runSync(remove, ...removeParams);
      refreshThreadSummaryFromMessagesSync(txn, scope.ownerUserId, scope.threadId);
      assertActive(); return true;
    }, async (txn) => {
      assertActive();
      if ((await txn.runAsync(CANCEL_MEDIA_RESERVATION, ...params)).changes !== 1) return false;
      await txn.runAsync(remove, ...removeParams);
      await refreshThreadSummaryFromMessages(txn, scope.ownerUserId, scope.threadId);
      assertActive(); return true;
    }, { assertActive, priority: 'user-blocking', label: 'cancel-media-preparation' });
    if (cancelled) {
      notify(threadListeners, scope.ownerUserId);
      notify(messageListeners, threadMessageKey(scope.ownerUserId, scope.threadId));
    }
    return cancelled;
  },

  async enqueueMessageWithOutbox(
    ownerUserId: string,
    threadId: string,
    message: ChatMessageRow,
    item: ChatPendingOutboxRow,
    options?: { legacyEnvelope?: true },
  ): Promise<void> {
    const payload = JSON.parse(item.payload_json) as {
      kind?: string;
      senderId?: string;
      receiverId?: string;
      clientMessageId?: string | null;
    } | null;
    if (
      message.owner_user_id !== ownerUserId || message.sender_user_id !== ownerUserId ||
      item.owner_user_id !== ownerUserId || item.thread_id !== threadId ||
      message.thread_id !== threadId || (message.local_id || message.id) !== item.local_message_id ||
      payload?.senderId !== ownerUserId || !payload.receiverId || payload.receiverId !== message.receiver_user_id ||
      (payload.clientMessageId ?? item.local_message_id) !== item.local_message_id
    ) throw new Error('chat_outbox_enqueue_identity_mismatch');

    const db = await getChatDb();
    const messageQuery = `
      insert into chat_messages (${CHAT_MESSAGE_INSERT_COLUMNS})
      values ${buildChatMessageValueGroups(1)}
      ${CHAT_MESSAGE_UPSERT_CLAUSE}
    `;
    const outboxQuery = `
      insert into chat_pending_outbox (
        id, local_message_id, thread_id, owner_user_id, payload_json, attempt_count,
        max_attempts, next_retry_at, status, error_code, error_message, created_at, updated_at
      )
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const findExisting = `
      select id, owner_user_id, thread_id, local_message_id from chat_pending_outbox
      where id = ? or (owner_user_id = ? and local_message_id = ?)
    `;
    type ExistingItem = Pick<ChatPendingOutboxRow, 'id' | 'owner_user_id' | 'thread_id' | 'local_message_id'>;
    const identityArgs = [item.id, ownerUserId, item.local_message_id] as const;
    const alreadyEnqueued = (existing: ExistingItem[]) => {
      if (existing.some((row) => row.owner_user_id !== ownerUserId || row.thread_id !== threadId ||
        row.local_message_id !== item.local_message_id)) {
        throw new Error('chat_outbox_enqueue_identity_conflict');
      }
      return existing.length > 0;
    };
    const messageParams = toMessageParams(message);
    const outboxParams = toOutboxParams(!options?.legacyEnvelope && payload.kind === 'chat_text_send' &&
      item.status === 'queued' && item.attempt_count === 0 && !item.error_code
      ? { ...item, payload_json: JSON.stringify({ ...payload, guardedDeliveryState: 'never_claimed' }) }
      : item);
    const quarantineLegacyEnvelope = `
      insert or ignore into chat_outbox_recovery_quarantine (
        outbox_id, owner_user_id, prior_generation_id, prior_target_id, recovery_generation_id, recovery_target_id
      )
      select o.id, o.owner_user_id, null, null, g.active_generation_id, g.active_target_id
      from chat_pending_outbox o join chat_mutation_generation g on g.owner_user_id = o.owner_user_id
      where o.owner_user_id = ? and o.id = ? and g.phase = 'RECOVERED'
        and o.status in ('queued', 'sending', 'failed')
    `;

    await withBoundedSerializedTransaction(
      db,
      (txn) => {
        const existing = txn.getAllSync<ExistingItem>(findExisting, ...identityArgs);
        if (alreadyEnqueued(existing)) {
          if (options?.legacyEnvelope) for (const row of existing) {
            txn.runSync(quarantineLegacyEnvelope, ownerUserId, row.id);
          }
          return;
        }
        txn.runSync(messageQuery, ...messageParams);
        txn.runSync(outboxQuery, ...outboxParams);
        if (options?.legacyEnvelope) txn.runSync(quarantineLegacyEnvelope, ownerUserId, item.id);
        refreshThreadSummaryFromMessagesSync(txn, ownerUserId, threadId);
      },
      async (txn) => {
        const existing = await txn.getAllAsync<ExistingItem>(findExisting, ...identityArgs);
        if (alreadyEnqueued(existing)) {
          if (options?.legacyEnvelope) for (const row of existing) {
            await txn.runAsync(quarantineLegacyEnvelope, ownerUserId, row.id);
          }
          return;
        }
        await txn.runAsync(messageQuery, ...messageParams);
        await txn.runAsync(outboxQuery, ...outboxParams);
        if (options?.legacyEnvelope) await txn.runAsync(quarantineLegacyEnvelope, ownerUserId, item.id);
        await refreshThreadSummaryFromMessages(txn, ownerUserId, threadId);
      },
      {
        priority: 'user-blocking',
        label: 'enqueue-message-with-outbox',
        lockRetryDelays: CHAT_DB_DURABLE_ENQUEUE_LOCK_RETRY_DELAYS,
        // This transaction is deliberately tiny. On iOS a synchronous commit
        // avoids Expo SQLite's async finaliser race while preserving the
        // message + outbox all-or-nothing boundary.
        preferSynchronous: true,
      },
    );
    notify(threadListeners, ownerUserId);
    notify(messageListeners, threadMessageKey(ownerUserId, threadId));
  },

  async settleOutboxMessage(
    ownerUserId: string,
    threadId: string,
    localMessageId: string,
    message: ChatMessageRow,
    assertActive?: () => void,
    expectedItem?: ChatPendingOutboxRow,
  ): Promise<boolean> {
    const db = await getChatDb();
    const guarded = expectedItem && guardedOutboxPayload(expectedItem) ? expectedItem : undefined;
    const canonicalMessage = {
      ...message,
      local_id: message.local_id || localMessageId,
      owner_user_id: ownerUserId,
      thread_id: threadId,
      local_only: 0 as const,
    };
    const updatedAt = nowIso();
    const cleanupQuery = `
      delete from chat_messages
      where owner_user_id = ?
        and thread_id = ?
        and sender_user_id = owner_user_id
        and local_only = 1
        and coalesce(nullif(local_id, ''), id) = ?
        and id <> ?
    `;
    const messageQuery = `
      insert into chat_messages (${CHAT_MESSAGE_INSERT_COLUMNS})
      values ${buildChatMessageValueGroups(1)}
      ${CHAT_MESSAGE_UPSERT_CLAUSE}
    `;
    const outboxQuery = `
      update chat_pending_outbox
      set status = 'sent',
          next_retry_at = null,
          error_code = null,
          error_message = null,
          updated_at = ?
      where owner_user_id = ?
        and thread_id = ?
        and local_message_id = ?
        ${guarded ? GUARDED_OUTBOX_SNAPSHOT_SCOPE : expectedItem ? OUTBOX_SNAPSHOT_SCOPE : ''}
    `;
    const cleanupParams = [
      ownerUserId,
      threadId,
      canonicalMessage.local_id,
      canonicalMessage.id,
    ] as const;
    const messageParams = toMessageParams(canonicalMessage);
    const outboxParams = [
      updatedAt, ownerUserId, threadId, localMessageId,
      ...(guarded ? guardedOutboxSnapshotParams(guarded) : outboxSnapshotParams(expectedItem)),
    ] as const;

    const settled = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        if (txn.runSync(outboxQuery, ...outboxParams).changes === 0) return false;
        txn.runSync(cleanupQuery, ...cleanupParams);
        txn.runSync(messageQuery, ...messageParams);
        refreshThreadSummaryFromMessagesSync(txn, ownerUserId, threadId);
        return true;
      },
      async (txn) => {
        if ((await txn.runAsync(outboxQuery, ...outboxParams)).changes === 0) return false;
        await txn.runAsync(cleanupQuery, ...cleanupParams);
        await txn.runAsync(messageQuery, ...messageParams);
        await refreshThreadSummaryFromMessages(txn, ownerUserId, threadId);
        return true;
      },
      { priority: 'user-blocking', label: 'settle-outbox-message', assertActive },
    );
    if (settled) {
      notify(threadListeners, ownerUserId);
      notify(messageListeners, threadMessageKey(ownerUserId, threadId));
    }
    return settled;
  },

  async getPendingOutboxItems(
    ownerUserId: string,
    options?: {
      limit?: number;
      recoverInterrupted?: boolean;
      eligibleAt?: string;
      after?: ChatOutboxPageCursor;
    },
  ): Promise<ChatPendingOutboxRow[]> {
    const db = await getChatDb();
    const limit = Math.max(1, Math.min(options?.limit ?? 50, 200));
    const now = options?.eligibleAt ?? nowIso();
    // Only the owner-serialized dispatcher may recover every interrupted send.
    const staleSendingBefore = options?.recoverInterrupted
      ? now
      : new Date(Date.parse(now) - 2 * 60 * 1000).toISOString();
    const params = buildPendingOutboxDueQueryParams({
      ownerUserId,
      now,
      staleSendingBefore,
      after: options?.after,
      limit,
    });
    return runBoundedSerializedRead(
      () => db.getAllSync<ChatPendingOutboxRow>(CHAT_PENDING_OUTBOX_DUE_QUERY, ...params),
      () => db.getAllAsync<ChatPendingOutboxRow>(CHAT_PENDING_OUTBOX_DUE_QUERY, ...params),
      { priority: 'background', label: 'get-pending-outbox-items' },
    );
  },

  async getNextQueuedOutboxRetryAt(ownerUserId: string): Promise<string | null> {
    const db = await getChatDb();
    const query = `select min(next_retry_at) as due from chat_pending_outbox
      where owner_user_id = ? and next_retry_at is not null
        and ((status = 'queued' and coalesce(error_code, '') <> '${CHAT_MEDIA_PREPARING}')
          or (status = 'failed' and error_code = '${CHAT_MEDIA_OUTCOME_UNRESOLVED}'))
        and ${OUTBOX_OPERATION_NOT_QUARANTINED}
        and ${outboxConversationHeadPredicate('chat_pending_outbox')}`;
    const row = await runBoundedSerializedRead(
      () => db.getFirstSync<{ due: string | null }>(query, ownerUserId),
      () => db.getFirstAsync<{ due: string | null }>(query, ownerUserId),
      { priority: 'background', label: 'get-next-outbox-retry' },
    );
    return row?.due ?? null;
  },

  async getFailedOutboxItems(ownerUserId: string): Promise<ChatPendingOutboxRow[]> {
    const db = await getChatDb();
    return runBoundedSerializedRead(
      () => db.getAllSync<ChatPendingOutboxRow>(
        `select * from chat_pending_outbox
         where owner_user_id = ? and status = 'failed'
           and ${OUTBOX_OPERATION_NOT_QUARANTINED}
         order by updated_at asc`,
        ownerUserId,
      ),
      () => db.getAllAsync<ChatPendingOutboxRow>(
        `select * from chat_pending_outbox
         where owner_user_id = ? and status = 'failed'
           and ${OUTBOX_OPERATION_NOT_QUARANTINED}
         order by updated_at asc`,
        ownerUserId,
      ),
      { priority: 'background', label: 'get-failed-outbox-items' },
    );
  },

  async getOldestUnresolvedMediaOutboxItem(
    ownerUserId: string,
    threadId: string,
    excludeLocalMessageId?: string,
  ): Promise<ChatPendingOutboxRow | null> {
    const db = await getChatDb();
    const query = `select item.*, 0 as recovery_quarantined
      from chat_pending_outbox item
      join chat_outbox_sequence item_order on item_order.outbox_id = item.id
      where item.owner_user_id = ? and item.thread_id = ?
        and item.status = 'failed' and item.error_code = '${CHAT_MEDIA_OUTCOME_UNRESOLVED}'
        and item.local_message_id <> coalesce(?, '')
        and ${OUTBOX_OPERATION_NOT_QUARANTINED.replaceAll('chat_pending_outbox', 'item')}
      order by item_order.sequence asc
      limit 1`;
    const params = [ownerUserId, threadId, excludeLocalMessageId ?? null] as const;
    return runBoundedSerializedRead(
      () => db.getFirstSync<ChatPendingOutboxRow>(query, ...params),
      () => db.getFirstAsync<ChatPendingOutboxRow>(query, ...params),
      { priority: 'user-blocking', label: 'get-oldest-unresolved-media-outbox-item' },
    );
  },

  async getLatestRecoveredMediaRejection(ownerUserId: string, threadId: string) {
    const db = await getChatDb();
    type Rejection = { local_message_id: string; error_message: string; updated_at: string };
    const query = `select local_message_id, error_message, updated_at from chat_pending_outbox
      where owner_user_id = ? and thread_id = ? and status in ('cancelled', 'failed')
        and error_code = ? and error_message = 'image_content_not_allowed'
      order by updated_at desc, id desc limit 1`;
    return runBoundedSerializedRead(
      () => db.getFirstSync<Rejection>(query, ownerUserId, threadId, CHAT_MEDIA_OUTCOME_REJECTED),
      () => db.getFirstAsync<Rejection>(query, ownerUserId, threadId, CHAT_MEDIA_OUTCOME_REJECTED),
      { priority: 'user-blocking', label: 'get-recovered-media-rejection' },
    );
  },

  async getOutboxItem(
    ownerUserId: string,
    localMessageId: string,
  ): Promise<ChatPendingOutboxRow | null> {
    const db = await getChatDb();
    const query = `select *, not (${OUTBOX_OPERATION_NOT_QUARANTINED}) as recovery_quarantined
      from chat_pending_outbox where owner_user_id = ? and local_message_id = ? limit 1`;
    return runBoundedSerializedRead(
      () => db.getFirstSync<ChatPendingOutboxRow>(query, ownerUserId, localMessageId),
      () => db.getFirstAsync<ChatPendingOutboxRow>(query, ownerUserId, localMessageId),
      { priority: 'user-blocking', label: 'get-outbox-item' },
    );
  },

  async updateOutboxPayloadAndMessageMetadata(
    ownerUserId: string,
    localMessageId: string,
    payloadJson: string,
    metadataJson: string,
  ): Promise<boolean> {
    const db = await getChatDb();
    const updatedAt = nowIso();
    const outcome = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        const outbox = txn.runSync(
          `update chat_pending_outbox
           set payload_json = ?, status = 'queued', next_retry_at = null,
               error_code = null, error_message = null, updated_at = ?
           where owner_user_id = ? and local_message_id = ?
             and status in ('queued', 'failed') and ${OUTBOX_MEDIA_MUTABLE}`,
          payloadJson, updatedAt, ownerUserId, localMessageId,
        );
        if (outbox.changes > 0) {
          txn.runSync(
            `update chat_messages
             set metadata_json = ?, status = 'pending', error_code = null,
                 local_only = 1, local_updated_at = ?
             where ${OUTBOX_LOCAL_MESSAGE_SCOPE}`,
            metadataJson, updatedAt, ownerUserId, localMessageId, localMessageId,
          );
        }
        return outbox.changes > 0;
      },
      async (txn) => {
        const outbox = await txn.runAsync(
          `update chat_pending_outbox
           set payload_json = ?, status = 'queued', next_retry_at = null,
               error_code = null, error_message = null, updated_at = ?
           where owner_user_id = ? and local_message_id = ?
             and status in ('queued', 'failed') and ${OUTBOX_MEDIA_MUTABLE}`,
          payloadJson, updatedAt, ownerUserId, localMessageId,
        );
        if (outbox.changes > 0) {
          await txn.runAsync(
            `update chat_messages
             set metadata_json = ?, status = 'pending', error_code = null,
                 local_only = 1, local_updated_at = ?
             where ${OUTBOX_LOCAL_MESSAGE_SCOPE}`,
            metadataJson, updatedAt, ownerUserId, localMessageId, localMessageId,
          );
        }
        return outbox.changes > 0;
      },
      { label: 'update-outbox-album-composition' },
    );
    return outcome;
  },

  async updateOutboxPayload(
    ownerUserId: string,
    localMessageId: string,
    payloadJson: string,
    assertActive?: () => void,
  ): Promise<boolean> {
    const db = await getChatDb();
    const query = `update chat_pending_outbox set payload_json = ?, updated_at = ?
         where owner_user_id = ? and local_message_id = ?
           and status not in ('sent', 'cancelled')`;
    const args = [payloadJson, nowIso(), ownerUserId, localMessageId] as const;
    const result = await withBoundedSerializedTransaction(
      db,
      (txn) => txn.runSync(query, ...args),
      (txn) => txn.runAsync(query, ...args),
      { priority: 'user-blocking', label: 'update-outbox-payload', assertActive },
    );
    return result.changes > 0;
  },

  async setOutboxPublicationOutcomeRequired(
    item: ChatPendingOutboxRow,
    required: boolean,
    compositionRevision: number,
    assertActive: () => void,
  ): Promise<boolean> {
    const db = await getChatDb();
    const query = `update chat_pending_outbox
      set payload_json = json_set(payload_json, '$.publicationOutcomeRequired', json(?)), updated_at = ?
      where owner_user_id = ? and thread_id = ? and id = ? and local_message_id = ?
        and status = 'sending' and attempt_count = ?
        and coalesce(json_extract(payload_json, '$.compositionRevision'), 0) = ?`;
    const args = [JSON.stringify(required), nowIso(), item.owner_user_id, item.thread_id,
      item.id, item.local_message_id, item.attempt_count + 1, compositionRevision] as const;
    const result = await withBoundedSerializedTransaction(
      db,
      (txn) => txn.runSync(query, ...args),
      (txn) => txn.runAsync(query, ...args),
      { priority: 'user-blocking', label: 'set-media-outcome-recovery-required', assertActive },
    );
    return result.changes > 0;
  },

  async resumeOutboxAfterApprovedPreflight(
    item: ChatPendingOutboxRow,
    compositionRevision: number,
    assertActive: () => void,
  ): Promise<boolean> {
    const db = await getChatDb();
    const updatedAt = nowIso();
    const updateOutboxQuery = `update chat_pending_outbox
      set payload_json = json_remove(
            json_set(payload_json, '$.publicationOutcomeRequired', json('false')),
            '$.publicationOutcomeLookupCount'
          ),
          status = 'queued', next_retry_at = null,
          error_code = null, error_message = null, updated_at = ?
      where owner_user_id = ? and thread_id = ? and id = ? and local_message_id = ?
        and status in ('sending', 'failed') and ${OUTBOX_OPERATION_NOT_QUARANTINED}
        and coalesce(json_extract(payload_json, '$.compositionRevision'), 0) = ?
        ${OUTBOX_SNAPSHOT_SCOPE}`;
    const updateOutboxParams = [
      updatedAt,
      item.owner_user_id,
      item.thread_id,
      item.id,
      item.local_message_id,
      compositionRevision,
      ...outboxSnapshotParams(item),
    ] as const;
    const updateMessageQuery = `update chat_messages
      set status = 'pending', error_code = null, local_only = 1, local_updated_at = ?
      where ${OUTBOX_LOCAL_MESSAGE_SCOPE}`;
    const updateMessageParams = [
      updatedAt,
      item.owner_user_id,
      item.local_message_id,
      item.local_message_id,
    ] as const;
    const resumed = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        const outbox = txn.runSync(updateOutboxQuery, ...updateOutboxParams);
        if (outbox.changes > 0) txn.runSync(updateMessageQuery, ...updateMessageParams);
        return outbox.changes > 0;
      },
      async (txn) => {
        const outbox = await txn.runAsync(updateOutboxQuery, ...updateOutboxParams);
        if (outbox.changes > 0) await txn.runAsync(updateMessageQuery, ...updateMessageParams);
        return outbox.changes > 0;
      },
      { priority: 'user-blocking', label: 'resume-approved-media-preflight', assertActive },
    );
    if (resumed) {
      notify(threadListeners, item.owner_user_id);
      notify(messageListeners, threadMessageKey(item.owner_user_id, item.thread_id));
    }
    return resumed;
  },

  async parkUnresolvedMediaOutcome(
    item: ChatPendingOutboxRow,
    nextRetryAt: string,
    assertActive: () => void,
  ): Promise<boolean> {
    const db = await getChatDb();
    const updatedAt = nowIso();
    const updateOutboxQuery = `update chat_pending_outbox
      set status = 'failed', next_retry_at = ?,
          error_code = '${CHAT_MEDIA_OUTCOME_UNRESOLVED}',
          error_message = ?,
          payload_json = json_set(
            payload_json,
            '$.publicationOutcomeLookupCount',
            coalesce(json_extract(payload_json, '$.publicationOutcomeLookupCount'), 0) + 1
          ),
          updated_at = ?
      where owner_user_id = ? and thread_id = ? and id = ? and local_message_id = ?
        and status in ('sending', 'failed') and ${OUTBOX_OPERATION_NOT_QUARANTINED}
        ${OUTBOX_SNAPSHOT_SCOPE}`;
    const updateOutboxParams = [
      nextRetryAt,
      CHAT_MEDIA_OUTCOME_FAILURE_MESSAGE,
      updatedAt,
      item.owner_user_id,
      item.thread_id,
      item.id,
      item.local_message_id,
      ...outboxSnapshotParams(item),
    ] as const;
    const updateMessageQuery = `update chat_messages
      set status = 'failed', error_code = '${CHAT_MEDIA_OUTCOME_UNRESOLVED}',
          local_only = 1, local_updated_at = ?
      where ${OUTBOX_LOCAL_MESSAGE_SCOPE}`;
    const updateMessageParams = [
      updatedAt,
      item.owner_user_id,
      item.local_message_id,
      item.local_message_id,
    ] as const;
    const parked = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        const outbox = txn.runSync(updateOutboxQuery, ...updateOutboxParams);
        if (outbox.changes > 0) txn.runSync(updateMessageQuery, ...updateMessageParams);
        return outbox.changes > 0;
      },
      async (txn) => {
        const outbox = await txn.runAsync(updateOutboxQuery, ...updateOutboxParams);
        if (outbox.changes > 0) await txn.runAsync(updateMessageQuery, ...updateMessageParams);
        return outbox.changes > 0;
      },
      { priority: 'user-blocking', label: 'park-unresolved-media-outcome', assertActive },
    );
    if (parked) {
      notify(threadListeners, item.owner_user_id);
      notify(messageListeners, threadMessageKey(item.owner_user_id, item.thread_id));
    }
    return parked;
  },

  async updateAlbumTransferSnapshot(
    ownerUserId: string,
    threadId: string,
    localMessageId: string,
    payloadJson: string,
    mediaItemsJson: string,
    expectedCompositionRevision = 0,
    assertActive?: () => void,
  ): Promise<boolean> {
    const db = await getChatDb();
    const updatedAt = nowIso();
    const outcome = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        const outbox = txn.runSync(
          `update chat_pending_outbox set payload_json = ?, updated_at = ?
           where owner_user_id = ? and local_message_id = ?
             and status not in ('sent', 'cancelled') and ${OUTBOX_MEDIA_MUTABLE}
             and coalesce(json_extract(payload_json, '$.compositionRevision'), 0) = ?`,
          payloadJson, updatedAt, ownerUserId, localMessageId, expectedCompositionRevision,
        );
        if (outbox.changes > 0) {
          txn.runSync(
            `update chat_messages
             set metadata_json = json_set(metadata_json, '$.mediaItems', json(?)),
                 local_updated_at = ?
             where ${OUTBOX_LOCAL_MESSAGE_SCOPE}`,
            mediaItemsJson, updatedAt, ownerUserId, localMessageId, localMessageId,
          );
        }
        return outbox.changes > 0;
      },
      async (txn) => {
        const outbox = await txn.runAsync(
          `update chat_pending_outbox set payload_json = ?, updated_at = ?
           where owner_user_id = ? and local_message_id = ?
             and status not in ('sent', 'cancelled') and ${OUTBOX_MEDIA_MUTABLE}
             and coalesce(json_extract(payload_json, '$.compositionRevision'), 0) = ?`,
          payloadJson, updatedAt, ownerUserId, localMessageId, expectedCompositionRevision,
        );
        if (outbox.changes > 0) {
          await txn.runAsync(
            `update chat_messages
             set metadata_json = json_set(metadata_json, '$.mediaItems', json(?)),
                 local_updated_at = ?
             where ${OUTBOX_LOCAL_MESSAGE_SCOPE}`,
            mediaItemsJson, updatedAt, ownerUserId, localMessageId, localMessageId,
          );
        }
        return outbox.changes > 0;
      },
      { label: 'update-album-transfer-snapshot', assertActive },
    );
    if (outcome) {
      notify(threadListeners, ownerUserId);
      notify(messageListeners, threadMessageKey(ownerUserId, threadId));
    }
    return outcome;
  },

  async updateQueuedAlbumCaption(
    ownerUserId: string,
    threadId: string,
    localMessageId: string,
    payloadJson: string,
    caption: string | null,
  ): Promise<boolean> {
    const db = await getChatDb();
    const updatedAt = nowIso();
    const outcome = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        const outbox = txn.runSync(
          `update chat_pending_outbox set payload_json = ?, updated_at = ?
           where owner_user_id = ? and local_message_id = ?
             and status not in ('sent', 'cancelled') and ${OUTBOX_MEDIA_MUTABLE}`,
          payloadJson, updatedAt, ownerUserId, localMessageId,
        );
        if (outbox.changes > 0) {
          txn.runSync(
            `update chat_messages
             set metadata_json = json_set(coalesce(metadata_json, '{}'), '$.mediaCaption', json(?)),
                 local_updated_at = ?
             where ${OUTBOX_LOCAL_MESSAGE_SCOPE}`,
            JSON.stringify(caption), updatedAt, ownerUserId, localMessageId, localMessageId,
          );
        }
        return outbox.changes > 0;
      },
      async (txn) => {
        const outbox = await txn.runAsync(
          `update chat_pending_outbox set payload_json = ?, updated_at = ?
           where owner_user_id = ? and local_message_id = ?
             and status not in ('sent', 'cancelled') and ${OUTBOX_MEDIA_MUTABLE}`,
          payloadJson, updatedAt, ownerUserId, localMessageId,
        );
        if (outbox.changes > 0) {
          await txn.runAsync(
            `update chat_messages
             set metadata_json = json_set(coalesce(metadata_json, '{}'), '$.mediaCaption', json(?)),
                 local_updated_at = ?
             where ${OUTBOX_LOCAL_MESSAGE_SCOPE}`,
            JSON.stringify(caption), updatedAt, ownerUserId, localMessageId, localMessageId,
          );
        }
        return outbox.changes > 0;
      },
      { priority: 'user-blocking', label: 'update-album-caption' },
    );
    if (outcome) {
      notify(threadListeners, ownerUserId);
      notify(messageListeners, threadMessageKey(ownerUserId, threadId));
    }
    return outcome;
  },

  async updateQueuedAlbumComposition(
    ownerUserId: string,
    threadId: string,
    localMessageId: string,
    payloadJson: string,
    mediaItemsJson: string,
    expectedCount: number,
    expectedCompositionRevision = 0,
    assertActive?: () => void,
  ): Promise<boolean> {
    const db = await getChatDb();
    const updatedAt = nowIso();
    const outcome = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        const outbox = txn.runSync(
          `update chat_pending_outbox
           set payload_json = ?, status = 'queued', next_retry_at = null,
               error_code = null, error_message = null, updated_at = ?
           where owner_user_id = ? and local_message_id = ?
             and status in ('queued', 'sending', 'failed') and ${OUTBOX_MEDIA_MUTABLE}
             and coalesce(json_extract(payload_json, '$.compositionRevision'), 0) = ?`,
          payloadJson, updatedAt, ownerUserId, localMessageId, expectedCompositionRevision,
        );
        if (outbox.changes > 0) {
          txn.runSync(
            `update chat_messages
             set metadata_json = json_set(metadata_json,
                   '$.mediaItems', json(?), '$.mediaExpectedCount', ?),
                 status = 'pending', error_code = null, local_only = 1,
                 local_updated_at = ?
             where ${OUTBOX_LOCAL_MESSAGE_SCOPE}`,
            mediaItemsJson, expectedCount, updatedAt, ownerUserId, localMessageId, localMessageId,
          );
        }
        return outbox.changes > 0;
      },
      async (txn) => {
        const outbox = await txn.runAsync(
          `update chat_pending_outbox
           set payload_json = ?, status = 'queued', next_retry_at = null,
               error_code = null, error_message = null, updated_at = ?
           where owner_user_id = ? and local_message_id = ?
             and status in ('queued', 'sending', 'failed') and ${OUTBOX_MEDIA_MUTABLE}
             and coalesce(json_extract(payload_json, '$.compositionRevision'), 0) = ?`,
          payloadJson, updatedAt, ownerUserId, localMessageId, expectedCompositionRevision,
        );
        if (outbox.changes > 0) {
          await txn.runAsync(
            `update chat_messages
             set metadata_json = json_set(metadata_json,
                   '$.mediaItems', json(?), '$.mediaExpectedCount', ?),
                 status = 'pending', error_code = null, local_only = 1,
                 local_updated_at = ?
             where ${OUTBOX_LOCAL_MESSAGE_SCOPE}`,
            mediaItemsJson, expectedCount, updatedAt, ownerUserId, localMessageId, localMessageId,
          );
        }
        return outbox.changes > 0;
      },
      { label: 'update-queued-album-composition', assertActive },
    );
    if (outcome) {
      notify(threadListeners, ownerUserId);
      notify(messageListeners, threadMessageKey(ownerUserId, threadId));
    }
    return outcome;
  },

  async purgeTerminalOutboxItems(
    ownerUserId: string,
    olderThanIso: string,
  ): Promise<number> {
    const db = await getChatDb();
    const query = `
      delete from chat_pending_outbox
      where owner_user_id = ?
        and status in ('sent', 'cancelled')
        and ${OUTBOX_OPERATION_NOT_QUARANTINED}
        and updated_at < ?
    `;
    const result = await runBoundedSerializedWrite(
      () => db.runSync(query, ownerUserId, olderThanIso),
      () => db.runAsync(query, ownerUserId, olderThanIso),
      { priority: 'background', label: 'purge-terminal-outbox-items' },
    );
    return result.changes;
  },

  async discardRejectedOutboxMessage(
    ownerUserId: string,
    threadId: string,
    localMessageId: string,
    assertActive?: () => void,
    recovery?: { reason: 'image_content_not_allowed'; expectedItem?: ChatPendingOutboxRow },
  ): Promise<boolean> {
    const db = await getChatDb();
    const updatedAt = nowIso();
    const cancelOutboxQuery =
      `update chat_pending_outbox
       set status = 'cancelled', next_retry_at = null,
           error_code = ?, error_message = ?, updated_at = ?
       where owner_user_id = ? and thread_id = ? and local_message_id = ?
         and status not in ('sent', 'cancelled') ${recovery?.expectedItem ? OUTBOX_SNAPSHOT_SCOPE : ''}`;
    const deleteMediaQuery =
      `delete from chat_message_media
       where owner_user_id = ? and thread_id = ? and message_id in (
         select id from chat_messages
         where thread_id = ? and ${OUTBOX_LOCAL_MESSAGE_SCOPE}
       )`;
    const deleteViewOnceQuery =
      `delete from chat_view_once_status
       where owner_user_id = ? and thread_id = ? and message_id in (
         select id from chat_messages
         where thread_id = ? and ${OUTBOX_LOCAL_MESSAGE_SCOPE}
       )`;
    const deleteMessageQuery =
      `delete from chat_messages
       where thread_id = ? and ${OUTBOX_LOCAL_MESSAGE_SCOPE}`;
    const relatedMessageParams = [
      ownerUserId,
      threadId,
      threadId,
      ownerUserId,
      localMessageId,
      localMessageId,
    ] as const;
    const deleteMessageParams = [
      threadId,
      ownerUserId,
      localMessageId,
      localMessageId,
    ] as const;

    const cancelOutboxParams = [
      recovery ? CHAT_MEDIA_OUTCOME_REJECTED : CHAT_MEDIA_POLICY_REJECTED,
      recovery?.reason ?? null, updatedAt, ownerUserId, threadId, localMessageId,
      ...outboxSnapshotParams(recovery?.expectedItem),
    ] as const;
    const discarded = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        if (txn.runSync(cancelOutboxQuery, ...cancelOutboxParams).changes === 0) return false;
        txn.runSync(deleteMediaQuery, ...relatedMessageParams);
        txn.runSync(deleteViewOnceQuery, ...relatedMessageParams);
        txn.runSync(deleteMessageQuery, ...deleteMessageParams);
        refreshThreadSummaryFromMessagesSync(txn, ownerUserId, threadId);
        return true;
      },
      async (txn) => {
        const cancelled = await txn.runAsync(cancelOutboxQuery, ...cancelOutboxParams);
        if (cancelled.changes === 0) return false;
        await txn.runAsync(deleteMediaQuery, ...relatedMessageParams);
        await txn.runAsync(deleteViewOnceQuery, ...relatedMessageParams);
        await txn.runAsync(deleteMessageQuery, ...deleteMessageParams);
        await refreshThreadSummaryFromMessages(txn, ownerUserId, threadId);
        return true;
      },
      { priority: 'user-blocking', label: 'discard-rejected-outbox-message', assertActive },
    );
    if (discarded) {
      notify(threadListeners, ownerUserId);
      notify(messageListeners, threadMessageKey(ownerUserId, threadId));
    }
    return discarded;
  },

  async markOutboxItemStatus(
    ownerUserId: string,
    localMessageId: string,
    status: ChatPendingOutboxRow['status'],
    error?: { code?: string | null; message?: string | null },
    options?: {
      nextRetryAt?: string | null;
      expectedItem?: ChatPendingOutboxRow;
      returnClaimedAttempt?: boolean;
      guardedDeliveryState?: Exclude<GuardedDeliveryState, 'never_claimed'>;
    },
    assertActive?: () => void,
  ): Promise<boolean> {
    const expected = options?.expectedItem;
    const guarded = expected && guardedOutboxPayload(expected) ? expected : undefined;
    const guardedState = options?.guardedDeliveryState;
    if (options?.returnClaimedAttempt && (guarded || status !== 'queued' || expected?.status !== 'sending' ||
      expected.attempt_count < 1)) return false;
    if (guardedState && (!guarded || !matchesGuardedOutboxIdentity(guarded) ||
      guarded.owner_user_id !== ownerUserId || guarded.local_message_id !== localMessageId ||
      guardedOutboxPayload(guarded)?.guardedDeliveryState === 'rejected' ||
      (guardedState === 'rejected' ? status !== 'failed' : status !== 'queued'))) return false;
    const db = await getChatDb();
    const nextMessageStatus = mapOutboxStatusToMessageStatus(status);
    const updatedAt = nowIso();
    const updateOutboxQuery = `
      update chat_pending_outbox
      set status = ?,
          attempt_count = attempt_count - ?,
          next_retry_at = ?,
          error_code = ?,
          error_message = ?,
          updated_at = ?
          ${guardedState ? ", payload_json = json_set(payload_json, '$.guardedDeliveryState', ?)" : ''}
      where owner_user_id = ?
        and local_message_id = ?
        and status not in ('sent', 'cancelled')
        ${guarded ? GUARDED_OUTBOX_SNAPSHOT_SCOPE : expected ? OUTBOX_SNAPSHOT_SCOPE : ''}
    `;
    const updateOutboxParams = [
      status,
      options?.returnClaimedAttempt ? 1 : 0,
      status === 'queued' ? options?.nextRetryAt ?? null : null,
      error?.code ?? null,
      error?.message ?? null,
      updatedAt,
      ...(guardedState ? [guardedState] : []),
      ownerUserId,
      localMessageId,
      ...(guarded ? guardedOutboxSnapshotParams(guarded) : outboxSnapshotParams(expected)),
    ] as const;
    const updateMessageQuery = `
      update chat_messages
      set status = ?,
          error_code = ?,
          local_only = ?,
          local_updated_at = ?
      where ${OUTBOX_LOCAL_MESSAGE_SCOPE}
    `;
    const updateMessageParams = nextMessageStatus
      ? [
          nextMessageStatus,
          error?.code ?? null,
          status === 'sent' ? 0 : 1,
          updatedAt,
          ownerUserId,
          localMessageId,
          localMessageId,
        ] as const
      : null;
    const lookupThreadQuery = `
      select thread_id
      from chat_pending_outbox
      where owner_user_id = ?
        and local_message_id = ?
      limit 1
    `;

    const thread = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        const row = txn.getFirstSync<{ thread_id: string }>(
          lookupThreadQuery,
          ownerUserId,
          localMessageId,
        );
        if (txn.runSync(updateOutboxQuery, ...updateOutboxParams).changes === 0) return null;
        if (updateMessageParams) {
          txn.runSync(updateMessageQuery, ...updateMessageParams);
        }
        return row;
      },
      async (txn) => {
        const row = await txn.getFirstAsync<{ thread_id: string }>(
          lookupThreadQuery,
          ownerUserId,
          localMessageId,
        );
        const result = await txn.runAsync(updateOutboxQuery, ...updateOutboxParams);
        if (result.changes === 0) return null;
        if (updateMessageParams) {
          await txn.runAsync(updateMessageQuery, ...updateMessageParams);
        }
        return row;
      },
      { label: 'mark-outbox-item-status', assertActive },
    );

    if (thread?.thread_id) {
      notify(threadListeners, ownerUserId);
      notify(messageListeners, threadMessageKey(ownerUserId, thread.thread_id));
    }
    return Boolean(thread?.thread_id);
  },

  async markOutboxItemAttempting(
    item: ChatPendingOutboxRow,
    assertActive?: () => void,
  ): Promise<boolean> {
    const guarded = guardedOutboxPayload(item);
    if (guarded && (!matchesGuardedOutboxIdentity(item) || item.status !== 'queued')) return false;
    const db = await getChatDb();
    const { owner_user_id: ownerUserId, local_message_id: localMessageId } = item;
    const updatedAt = nowIso();
    const updateOutboxQuery = `
      update chat_pending_outbox
      set status = 'sending',
          attempt_count = attempt_count + 1,
          next_retry_at = null,
          error_code = null,
          error_message = null,
          updated_at = ?
          ${guarded ? ", payload_json = json_set(payload_json, '$.guardedDeliveryState', 'uncertain')" : ''}
      where owner_user_id = ?
        ${guarded
          ? `and local_message_id = ? and status = 'queued' and attempt_count < max_attempts ${GUARDED_OUTBOX_SNAPSHOT_SCOPE}`
          : `and id = ? and status in ('queued', 'sending')
             and status = ? and attempt_count = ? and updated_at = ? and payload_json = ?`}
        and coalesce(error_code, '') <> '${CHAT_MEDIA_PREPARING}'
        and ${outboxConversationHeadPredicate('chat_pending_outbox')}
    `;
    const outboxParams = guarded
      ? [updatedAt, ownerUserId, localMessageId, ...guardedOutboxSnapshotParams(item)] as const
      : [
        updatedAt, ownerUserId, item.id, item.status, item.attempt_count, item.updated_at, item.payload_json,
      ] as const;
    const updateMessageQuery = `
      update chat_messages
      set status = 'sending',
          error_code = null,
          local_only = 1,
          local_updated_at = ?
      where ${OUTBOX_LOCAL_MESSAGE_SCOPE}
    `;

    const claimed = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        if (txn.runSync(updateOutboxQuery, ...outboxParams).changes === 0) return false;
        txn.runSync(
          updateMessageQuery,
          updatedAt,
          ownerUserId,
          localMessageId,
          localMessageId,
        );
        return true;
      },
      async (txn) => {
        const result = await txn.runAsync(updateOutboxQuery, ...outboxParams);
        if (result.changes === 0) return false;
        await txn.runAsync(
          updateMessageQuery,
          updatedAt,
          ownerUserId,
          localMessageId,
          localMessageId,
        );
        return true;
      },
      { label: 'mark-outbox-item-attempting', assertActive },
    );

    if (claimed) {
      notify(threadListeners, ownerUserId);
      notify(messageListeners, threadMessageKey(ownerUserId, item.thread_id));
    }
    return claimed;
  },

  async cancelGuardedOutboxItem(
    expected: ChatPendingOutboxRow,
    discardFailedLocally: boolean,
    assertActive?: () => void,
  ): Promise<boolean> {
    if (!matchesGuardedOutboxIdentity(expected)) return false;
    const state = guardedOutboxPayload(expected)?.guardedDeliveryState;
    const neverClaimed = state === 'never_claimed' && expected.attempt_count === 0 && expected.error_code === null;
    const rejected = state === 'rejected';
    if (!(expected.status === 'queued' && neverClaimed) &&
      !(expected.status === 'failed' && rejected && discardFailedLocally) &&
      !(expected.status === 'cancelled' && (neverClaimed || rejected))) return false;

    const db = await getChatDb();
    const { owner_user_id: ownerUserId, thread_id: threadId, local_message_id: localMessageId } = expected;
    const cancelOutboxQuery = `
      update chat_pending_outbox
      set status = 'cancelled', next_retry_at = null,
          updated_at = case when status = 'cancelled' then updated_at else ? end
      where owner_user_id = ? and local_message_id = ? ${GUARDED_OUTBOX_SNAPSHOT_SCOPE}
    `;
    const projection = `thread_id = ? and server_created_at is null and ${OUTBOX_LOCAL_MESSAGE_SCOPE}`;
    const deleteMediaQuery = `delete from chat_message_media
      where owner_user_id = ? and thread_id = ?
        and message_id in (select id from chat_messages where ${projection})`;
    const deleteMessageQuery = `delete from chat_messages where ${projection}`;
    const cancelParams = [nowIso(), ownerUserId, localMessageId, ...guardedOutboxSnapshotParams(expected)] as const;
    const messageParams = [threadId, ownerUserId, localMessageId, localMessageId] as const;
    const discarded = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        if (txn.runSync(cancelOutboxQuery, ...cancelParams).changes === 0) return false;
        txn.runSync(deleteMediaQuery, ownerUserId, threadId, ...messageParams);
        txn.runSync(deleteMessageQuery, ...messageParams);
        refreshThreadSummaryFromMessagesSync(txn, ownerUserId, threadId);
        return true;
      },
      async (txn) => {
        if ((await txn.runAsync(cancelOutboxQuery, ...cancelParams)).changes === 0) return false;
        await txn.runAsync(deleteMediaQuery, ownerUserId, threadId, ...messageParams);
        await txn.runAsync(deleteMessageQuery, ...messageParams);
        await refreshThreadSummaryFromMessages(txn, ownerUserId, threadId);
        return true;
      },
      { priority: 'user-blocking', label: 'cancel-guarded-outbox-item', assertActive },
    );
    if (discarded) {
      notify(threadListeners, ownerUserId);
      notify(messageListeners, threadMessageKey(ownerUserId, threadId));
    }
    return discarded;
  },

  async requeueGuardedOutboxItem(expected: ChatPendingOutboxRow, assertActive?: () => void): Promise<boolean> {
    if (!matchesGuardedOutboxIdentity(expected) || (expected.status !== 'queued' && expected.status !== 'failed')) return false;
    const rejected = guardedOutboxPayload(expected)?.guardedDeliveryState === 'rejected';
    const db = await getChatDb();
    const { owner_user_id: ownerUserId, thread_id: threadId, local_message_id: localMessageId } = expected;
    const updatedAt = nowIso();
    const requeue = `update chat_pending_outbox set status = 'queued', next_retry_at = null, updated_at = ?
      where owner_user_id = ? and local_message_id = ?
      ${rejected ? 'and attempt_count < max_attempts' : ''} ${GUARDED_OUTBOX_SNAPSHOT_SCOPE}`;
    const updateMessage = `update chat_messages set status = 'pending', local_updated_at = ?
      where thread_id = ? and ${OUTBOX_LOCAL_MESSAGE_SCOPE}`;
    const requeueParams = [updatedAt, ownerUserId, localMessageId, ...guardedOutboxSnapshotParams(expected)] as const;
    const messageParams = [updatedAt, threadId, ownerUserId, localMessageId, localMessageId] as const;
    const changed = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        if (txn.runSync(requeue, ...requeueParams).changes === 0) return false;
        txn.runSync(updateMessage, ...messageParams);
        return true;
      },
      async (txn) => {
        if ((await txn.runAsync(requeue, ...requeueParams)).changes === 0) return false;
        await txn.runAsync(updateMessage, ...messageParams);
        return true;
      },
      { label: 'requeue-guarded-outbox-item', assertActive },
    );
    if (changed) {
      notify(threadListeners, ownerUserId);
      notify(messageListeners, threadMessageKey(ownerUserId, threadId));
    }
    return changed;
  },

  async requeueOutboxItem(ownerUserId: string, localMessageId: string, maxAttempts = 48): Promise<boolean> {
    const db = await getChatDb();
    const updatedAt = nowIso();
    const lookupThreadQuery = `
      select thread_id
      from chat_pending_outbox
      where owner_user_id = ?
        and local_message_id = ?
      limit 1
    `;
    const updateOutboxQuery = `
      update chat_pending_outbox
      set status = 'queued',
          attempt_count = 0,
          max_attempts = max(max_attempts, ?),
          next_retry_at = null,
          error_code = null,
          error_message = null,
          updated_at = ?
      where owner_user_id = ?
        and local_message_id = ?
        and status in ('failed', 'queued')
        and (case when json_valid(payload_json) then json_extract(payload_json, '$.kind') end) is not 'chat_text_send'
        and ${OUTBOX_MEDIA_MUTABLE}
    `;
    const updateMessageQuery = `
      update chat_messages
      set status = 'pending',
          error_code = null,
          local_only = 1,
          local_updated_at = ?
      where ${OUTBOX_LOCAL_MESSAGE_SCOPE}
    `;
    const outcome = await withBoundedSerializedTransaction(
      db,
      (txn) => {
        const thread = txn.getFirstSync<{ thread_id: string }>(
          lookupThreadQuery,
          ownerUserId,
          localMessageId,
        );
        const result = txn.runSync(
          updateOutboxQuery,
          maxAttempts,
          updatedAt,
          ownerUserId,
          localMessageId,
        );
        if (result.changes > 0) {
          txn.runSync(
            updateMessageQuery,
            updatedAt,
            ownerUserId,
            localMessageId,
            localMessageId,
          );
        }
        return { changed: result.changes > 0, threadId: thread?.thread_id ?? null };
      },
      async (txn) => {
        const thread = await txn.getFirstAsync<{ thread_id: string }>(
          lookupThreadQuery,
          ownerUserId,
          localMessageId,
        );
        const result = await txn.runAsync(
          updateOutboxQuery,
          maxAttempts,
          updatedAt,
          ownerUserId,
          localMessageId,
        );
        if (result.changes > 0) {
          await txn.runAsync(
            updateMessageQuery,
            updatedAt,
            ownerUserId,
            localMessageId,
            localMessageId,
          );
        }
        return { changed: result.changes > 0, threadId: thread?.thread_id ?? null };
      },
      { label: 'requeue-outbox-item' },
    );
    if (outcome.changed) {
      notify(threadListeners, ownerUserId);
      if (outcome.threadId) {
        notify(messageListeners, threadMessageKey(ownerUserId, outcome.threadId));
      }
    }
    return outcome.changed;
  },

  async markThreadRead(ownerUserId: string, threadId: string): Promise<void> {
    const db = await getChatDb();
    const snapshot = await runBoundedSerializedRead(
      () => db.getFirstSync<{
        unread_count: number;
        has_unread_incoming: number;
        has_read_state: number;
      }>(
        `
          select
            coalesce(t.unread_count, 0) as unread_count,
            exists (
              select 1
              from chat_messages m
              where m.owner_user_id = t.owner_user_id
                and m.thread_id = t.id
                and m.direction = 'incoming'
                and m.status not in ('read', 'deleted')
            ) as has_unread_incoming,
            exists (
              select 1
              from chat_read_states r
              where r.owner_user_id = t.owner_user_id
                and r.thread_id = t.id
                and r.user_id = t.owner_user_id
            ) as has_read_state
          from chat_threads t
          where t.owner_user_id = ?
            and t.id = ?
          limit 1
        `,
        ownerUserId,
        threadId,
      ),
      () => db.getFirstAsync<{
        unread_count: number;
        has_unread_incoming: number;
        has_read_state: number;
      }>(
        `
          select
            coalesce(t.unread_count, 0) as unread_count,
            exists (
              select 1
              from chat_messages m
              where m.owner_user_id = t.owner_user_id
                and m.thread_id = t.id
                and m.direction = 'incoming'
                and m.status not in ('read', 'deleted')
            ) as has_unread_incoming,
            exists (
              select 1
              from chat_read_states r
              where r.owner_user_id = t.owner_user_id
                and r.thread_id = t.id
                and r.user_id = t.owner_user_id
            ) as has_read_state
          from chat_threads t
          where t.owner_user_id = ?
            and t.id = ?
          limit 1
        `,
        ownerUserId,
        threadId,
      ),
      { priority: 'user-blocking', label: 'get-thread-read-persistence-state' },
    );
    if (!shouldPersistThreadReadState(snapshot
      ? {
          threadUnreadCount: snapshot.unread_count,
          hasUnreadIncoming: snapshot.has_unread_incoming === 1,
          hasReadState: snapshot.has_read_state === 1,
        }
      : null)) {
      return;
    }
    const persistReadStateSync = (txn: ChatDb) => {
      const now = nowIso();
      const latestRead = txn.getFirstSync<{ id: string; created_at: string }>(
        `
          select id, created_at
          from chat_messages
          where owner_user_id = ?
            and thread_id = ?
            and direction = 'incoming'
            and status <> 'deleted'
          order by created_at desc, local_updated_at desc
          limit 1
        `,
        ownerUserId,
        threadId,
      );
      txn.runSync(
        `
          update chat_messages
          set status = 'read',
              local_updated_at = ?
          where owner_user_id = ?
            and thread_id = ?
            and direction = 'incoming'
            and status not in ('read', 'deleted')
        `,
        now,
        ownerUserId,
        threadId,
      );
      txn.runSync(
        `
          update chat_threads
          set unread_count = 0,
              local_updated_at = ?
          where owner_user_id = ?
            and id = ?
        `,
        now,
        ownerUserId,
        threadId,
      );
      txn.runSync(
        `
          insert into chat_read_states (
            id, thread_id, owner_user_id, user_id, last_read_message_id, last_read_at, unread_count, updated_at
          )
          values (?, ?, ?, ?, ?, ?, 0, ?)
          on conflict(thread_id, user_id, owner_user_id) do update set
            last_read_message_id = excluded.last_read_message_id,
            last_read_at = excluded.last_read_at,
            unread_count = 0,
            updated_at = excluded.updated_at
        `,
        `${ownerUserId}:${threadId}:${ownerUserId}`,
        threadId,
        ownerUserId,
        ownerUserId,
        latestRead?.id ?? null,
        latestRead?.created_at ?? now,
        now,
      );
    };
    const persistReadStateAsync = async (txn: ChatDb) => {
      const now = nowIso();
      const latestRead = await txn.getFirstAsync<{ id: string; created_at: string }>(
        `
          select id, created_at
          from chat_messages
          where owner_user_id = ?
            and thread_id = ?
            and direction = 'incoming'
            and status <> 'deleted'
          order by created_at desc, local_updated_at desc
          limit 1
        `,
        ownerUserId,
        threadId,
      );
      await txn.runAsync(
        `
          update chat_messages
          set status = 'read',
              local_updated_at = ?
          where owner_user_id = ?
            and thread_id = ?
            and direction = 'incoming'
            and status not in ('read', 'deleted')
        `,
        now,
        ownerUserId,
        threadId,
      );
      await txn.runAsync(
        `
          update chat_threads
          set unread_count = 0,
              local_updated_at = ?
          where owner_user_id = ?
            and id = ?
        `,
        now,
        ownerUserId,
        threadId,
      );
      await txn.runAsync(
        `
          insert into chat_read_states (
            id, thread_id, owner_user_id, user_id, last_read_message_id, last_read_at, unread_count, updated_at
          )
          values (?, ?, ?, ?, ?, ?, 0, ?)
          on conflict(thread_id, user_id, owner_user_id) do update set
            last_read_message_id = excluded.last_read_message_id,
            last_read_at = excluded.last_read_at,
            unread_count = 0,
            updated_at = excluded.updated_at
        `,
        `${ownerUserId}:${threadId}:${ownerUserId}`,
        threadId,
        ownerUserId,
        ownerUserId,
        latestRead?.id ?? null,
        latestRead?.created_at ?? now,
        now,
      );
    };
    await withBoundedSerializedTransaction(
      db,
      persistReadStateSync,
      persistReadStateAsync,
      { priority: 'user-blocking', label: 'mark-thread-read' },
    );
    notify(threadListeners, ownerUserId);
    notify(messageListeners, threadMessageKey(ownerUserId, threadId));
  },

  async markIncomingMessageLocallyRead(
    ownerUserId: string,
    threadId: string,
    messageId: string,
  ): Promise<void> {
    if (!messageId) return;
    await incomingReadWriteBuffer.enqueue({
      ownerUserId,
      threadId,
      messageId,
      status: 'read',
    });
  },

  async mergeOutgoingReceiptProof(
    ownerUserId: string,
    threadId: string,
    messageId: string,
    receipt: CanonicalReceipt,
    assertActive?: () => void,
  ): Promise<void> {
    const proof = normalizeCanonicalReceipt(receipt);
    if (!messageId || !proof?.deliveredAt) return;
    assertActive?.();
    const db = await getChatDb();
    assertActive?.();
    const query = `
      update chat_messages
      set recipient_delivered_at = coalesce(recipient_delivered_at, ?),
          recipient_read_at = coalesce(recipient_read_at, ?),
          status = case when coalesce(recipient_read_at, ?) is not null then 'read' else 'delivered' end,
          local_updated_at = ?
      where owner_user_id = ? and thread_id = ? and id = ?
        and sender_user_id = ? and receiver_user_id = ? and direction = 'outgoing'
        and server_created_at is not null and local_only = 0 and status <> 'deleted'
        and (recipient_delivered_at is null or (recipient_read_at is null and ? is not null))
    `;
    const params = [
      proof.deliveredAt, proof.readAt ?? null, proof.readAt ?? null, nowIso(),
      ownerUserId, threadId, messageId, ownerUserId, threadId, proof.readAt ?? null,
    ] as const;
    let changed = false;
    await withBoundedSerializedTransaction(
      db,
      (txn) => {
        assertActive?.();
        changed = txn.runSync(query, ...params).changes > 0;
        if (changed) refreshThreadSummaryFromMessagesSync(txn, ownerUserId, threadId);
        assertActive?.();
      },
      async (txn) => {
        assertActive?.();
        changed = (await txn.runAsync(query, ...params)).changes > 0;
        assertActive?.();
        if (changed) await refreshThreadSummaryFromMessages(txn, ownerUserId, threadId);
        assertActive?.();
      },
      { priority: 'background', label: 'merge-outgoing-receipt-proof', assertActive },
    );
    assertActive?.();
    if (!changed) return;
    notify(threadListeners, ownerUserId);
    notify(messageListeners, threadMessageKey(ownerUserId, threadId));
  },

  async deleteMessages(ownerUserId: string, threadId: string, messageIds: string[]): Promise<void> {
    const ids = Array.from(new Set(messageIds.filter(Boolean)));
    if (ids.length === 0) return;
    const db = await getChatDb();
    const placeholders = ids.map(() => '?').join(',');
    await withSerializedTransaction(db, async (txn) => {
      await txn.runAsync(
        `delete from chat_qualified_read_observations where owner_user_id = ? and peer_user_id = ?
          and message_id in (${placeholders})`,
        ownerUserId, threadId, ...ids,
      );
      await txn.runAsync(
        `
          delete from chat_message_media
          where owner_user_id = ?
            and thread_id = ?
            and message_id in (${placeholders})
        `,
        ownerUserId,
        threadId,
        ...ids,
      );
      await txn.runAsync(
        `
          delete from chat_messages
          where owner_user_id = ?
            and thread_id = ?
            and id in (${placeholders})
        `,
        ownerUserId,
        threadId,
        ...ids,
      );
      await txn.runAsync(
        `
          delete from chat_view_once_status
          where owner_user_id = ?
            and thread_id = ?
            and message_id in (${placeholders})
        `,
        ownerUserId,
        threadId,
        ...ids,
      );
      await refreshThreadSummaryFromMessages(txn, ownerUserId, threadId);
    }, { label: 'delete-messages' });
    notify(threadListeners, ownerUserId);
    notify(messageListeners, threadMessageKey(ownerUserId, threadId));
  },

  async clearThreadMessages(ownerUserId: string, threadId: string): Promise<void> {
    const db = await getChatDb();
    await withSerializedTransaction(db, async (txn) => {
      await txn.runAsync(
        'delete from chat_qualified_read_observations where owner_user_id = ? and peer_user_id = ?',
        ownerUserId, threadId,
      );
      await txn.runAsync(
        'delete from chat_message_media where owner_user_id = ? and thread_id = ?',
        ownerUserId,
        threadId,
      );
      await txn.runAsync(
        'delete from chat_messages where owner_user_id = ? and thread_id = ?',
        ownerUserId,
        threadId,
      );
      await txn.runAsync(
        'delete from chat_view_once_status where owner_user_id = ? and thread_id = ?',
        ownerUserId,
        threadId,
      );
      await refreshThreadSummaryFromMessages(txn, ownerUserId, threadId);
    }, { label: 'clear-thread-messages' });
    notify(threadListeners, ownerUserId);
    notify(messageListeners, threadMessageKey(ownerUserId, threadId));
  },

  async hideThreadForUser(ownerUserId: string, threadId: string): Promise<void> {
    const db = await getChatDb();
    await withSerializedTransaction(db, async (txn) => {
      await txn.runAsync(
        'delete from chat_qualified_read_observations where owner_user_id = ? and peer_user_id = ?',
        ownerUserId, threadId,
      );
      await txn.runAsync(
        'delete from chat_message_media where owner_user_id = ? and thread_id = ?',
        ownerUserId,
        threadId,
      );
      await txn.runAsync(
        'delete from chat_messages where owner_user_id = ? and thread_id = ?',
        ownerUserId,
        threadId,
      );
      await txn.runAsync(
        'delete from chat_pending_outbox where owner_user_id = ? and thread_id = ?',
        ownerUserId,
        threadId,
      );
      await txn.runAsync(
        'delete from chat_view_once_status where owner_user_id = ? and thread_id = ?',
        ownerUserId,
        threadId,
      );
      await txn.runAsync(
        `
          update chat_threads
          set local_status = 'hidden',
              last_message_id = null,
              last_message_preview = '',
              last_message_sender_id = null,
              last_message_status = null,
              last_message_recipient_delivered_at = null,
              last_message_recipient_read_at = null,
              last_message_media_kind = null,
              last_message_edited_at = null,
              last_message_reaction_emoji = null,
              last_message_reaction_user_id = null,
              last_message_reaction_created_at = null,
              last_message_reaction_target_type = null,
              last_activity_kind = null,
              last_activity_message_id = null,
              last_activity_preview = null,
              last_activity_at = null,
              last_message_at = null,
              unread_count = 0,
              local_updated_at = ?
          where owner_user_id = ?
            and id = ?
        `,
        nowIso(),
        ownerUserId,
        threadId,
      );
    }, { label: 'hide-thread-for-user' });
    notify(threadListeners, ownerUserId);
    notify(messageListeners, threadMessageKey(ownerUserId, threadId));
  },

  async getSyncState(
    ownerUserId: string,
    scope: ChatSyncScope,
    threadId?: string | null,
    operationOptions: ChatRepositoryOperationOptions = {},
  ): Promise<ChatSyncStateRow | null> {
    const db = await getChatDb();
    const id = buildSyncStateId(ownerUserId, scope, threadId ?? null);
    const query = 'select * from chat_sync_state where id = ? limit 1';
    return runBoundedSerializedRead(
      () => db.getFirstSync<ChatSyncStateRow>(query, id),
      () => db.getFirstAsync<ChatSyncStateRow>(query, id),
      {
        priority: operationOptions.priority ?? 'normal',
        label: scope === 'thread_messages' ? 'get-thread-sync-state' : 'get-list-sync-state',
      },
    );
  },

  async getViewOnceStatuses(
    ownerUserId: string,
    messageIds: string[],
    operationOptions: ChatRepositoryOperationOptions = {},
  ): Promise<ChatViewOnceStatusRow[]> {
    const uniqueIds = Array.from(new Set(messageIds.filter(Boolean)));
    if (uniqueIds.length === 0) return [];
    const db = await getChatDb();
    const placeholders = uniqueIds.map(() => '?').join(',');
    const query = `
      select owner_user_id, message_id, thread_id, viewed_by_me, viewed_by_peer,
        open_attempt_id, open_attempt_expires_at, updated_at
      from chat_view_once_status
      where owner_user_id = ? and message_id in (${placeholders})
    `;
    const params = [ownerUserId, ...uniqueIds];
    return runBoundedSerializedRead(
      () => db.getAllSync<ChatViewOnceStatusRow>(query, ...params),
      () => db.getAllAsync<ChatViewOnceStatusRow>(query, ...params),
      {
        priority: operationOptions.priority ?? 'user-blocking',
        label: 'get-view-once-statuses',
      },
    );
  },

  async getOrCreateViewOnceOpenAttempt(
    ownerUserId: string,
    threadId: string,
    messageId: string,
    proposedAttemptId: string,
    proposedExpiresAt: string,
  ): Promise<{ attemptId: string; expiresAt: string }> {
    const db = await getChatDb();
    const now = Date.now();
    const readQuery = `select open_attempt_id, open_attempt_expires_at
      from chat_view_once_status where owner_user_id = ? and message_id = ? limit 1`;
    const writeQuery = `insert into chat_view_once_status (
        owner_user_id, message_id, thread_id, viewed_by_me, viewed_by_peer,
        open_attempt_id, open_attempt_expires_at, updated_at
      ) values (?, ?, ?, 0, 0, ?, ?, ?)
      on conflict(owner_user_id, message_id) do update set
        thread_id = excluded.thread_id,
        open_attempt_id = excluded.open_attempt_id,
        open_attempt_expires_at = excluded.open_attempt_expires_at,
        updated_at = excluded.updated_at`;
    const choose = (row: { open_attempt_id: string | null; open_attempt_expires_at: string | null } | null) => {
      const existingExpiry = Date.parse(row?.open_attempt_expires_at ?? '');
      if (row?.open_attempt_id && Number.isFinite(existingExpiry) && existingExpiry > now) {
        return { attemptId: row.open_attempt_id, expiresAt: row.open_attempt_expires_at! };
      }
      return { attemptId: proposedAttemptId, expiresAt: proposedExpiresAt };
    };
    return withBoundedSerializedTransaction(
      db,
      (txn) => {
        const selected = choose(txn.getFirstSync(readQuery, ownerUserId, messageId));
        if (selected.attemptId === proposedAttemptId) {
          txn.runSync(writeQuery, ownerUserId, messageId, threadId, selected.attemptId,
            selected.expiresAt, nowIso());
        }
        return selected;
      },
      async (txn) => {
        const selected = choose(await txn.getFirstAsync(readQuery, ownerUserId, messageId));
        if (selected.attemptId === proposedAttemptId) {
          await txn.runAsync(writeQuery, ownerUserId, messageId, threadId, selected.attemptId,
            selected.expiresAt, nowIso());
        }
        return selected;
      },
      { priority: 'user-blocking', label: 'reserve-view-once-open-attempt' },
    );
  },

  async completeViewOnceOpenAttempt(
    ownerUserId: string,
    threadId: string,
    messageId: string,
    attemptId: string,
  ): Promise<boolean> {
    const db = await getChatDb();
    const query = `update chat_view_once_status
      set viewed_by_me = 1, open_attempt_id = null, open_attempt_expires_at = null, updated_at = ?
      where owner_user_id = ? and message_id = ? and thread_id = ?
        and open_attempt_id = ?`;
    const params = [nowIso(), ownerUserId, messageId, threadId, attemptId] as const;
    const result = await runBoundedSerializedWrite(
      () => db.runSync(query, ...params),
      () => db.runAsync(query, ...params),
      { priority: 'user-blocking', label: 'complete-view-once-open-attempt' },
    );
    if (result.changes > 0) {
      notify(messageListeners, threadMessageKey(ownerUserId, threadId));
    }
    return result.changes > 0;
  },

  async upsertViewOnceStatuses(
    ownerUserId: string,
    threadId: string,
    statuses: { messageId: string; viewedByMe: boolean; viewedByPeer: boolean }[],
    operationOptions: ChatRepositoryOperationOptions = {},
  ): Promise<void> {
    const unique = new Map<string, { viewedByMe: boolean; viewedByPeer: boolean }>();
    statuses.forEach((status) => {
      if (!status.messageId) return;
      const current = unique.get(status.messageId);
      unique.set(status.messageId, {
        viewedByMe: Boolean(current?.viewedByMe || status.viewedByMe),
        viewedByPeer: Boolean(current?.viewedByPeer || status.viewedByPeer),
      });
    });
    if (unique.size === 0) return;

    const db = await getChatDb();
    const updatedAt = nowIso();
    const valueGroups = Array.from(unique.keys()).map(() => '(?, ?, ?, ?, ?, ?)').join(',');
    const params = Array.from(unique.entries()).flatMap(([messageId, status]) => [
      ownerUserId,
      messageId,
      threadId,
      status.viewedByMe ? 1 : 0,
      status.viewedByPeer ? 1 : 0,
      updatedAt,
    ]);
    const query = `
      insert into chat_view_once_status (
        owner_user_id, message_id, thread_id, viewed_by_me, viewed_by_peer, updated_at
      ) values ${valueGroups}
      on conflict(owner_user_id, message_id) do update set
        thread_id = excluded.thread_id,
        viewed_by_me = max(chat_view_once_status.viewed_by_me, excluded.viewed_by_me),
        viewed_by_peer = max(chat_view_once_status.viewed_by_peer, excluded.viewed_by_peer),
        updated_at = excluded.updated_at
    `;
    await runBoundedSerializedWrite(
      () => db.runSync(query, ...params),
      () => db.runAsync(query, ...params),
      {
        priority: operationOptions.priority ?? 'normal',
        label: 'upsert-view-once-statuses',
      },
    );
  },

  async markSyncSucceeded(
    ownerUserId: string,
    scope: ChatSyncScope,
    options?: {
      threadId?: string | null;
      cursor?: string | null;
      syncedAt?: string | null;
      operationPriority?: ChatDbOperationOptions['priority'];
    },
  ): Promise<void> {
    const db = await getChatDb();
    const updatedAt = nowIso();
    const state: ChatSyncStateRow = {
      id: buildSyncStateId(ownerUserId, scope, options?.threadId ?? null),
      owner_user_id: ownerUserId,
      scope,
      thread_id: options?.threadId ?? null,
      last_cursor: options?.cursor ?? null,
      last_synced_at: options?.syncedAt ?? updatedAt,
      last_error: null,
      updated_at: updatedAt,
    };
    const query = `
        insert into chat_sync_state (
          id, owner_user_id, scope, thread_id, last_cursor, last_synced_at, last_error, updated_at
        )
        values (?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(id) do update set
          last_cursor = case
            when excluded.last_cursor is null then chat_sync_state.last_cursor
            when chat_sync_state.last_cursor is null then excluded.last_cursor
            when datetime(excluded.last_cursor) > datetime(chat_sync_state.last_cursor) then excluded.last_cursor
            else chat_sync_state.last_cursor
          end,
          last_synced_at = excluded.last_synced_at,
          last_error = null,
          updated_at = excluded.updated_at
      `;
    const params = toSyncStateParams(state);
    await runBoundedSerializedWrite(
      () => db.runSync(query, ...params),
      () => db.runAsync(query, ...params),
      {
        priority: options?.operationPriority ?? 'background',
        label: 'mark-sync-succeeded',
      },
    );
  },

  async markSyncFailed(
    ownerUserId: string,
    scope: ChatSyncScope,
    error: { code?: string | null; message?: string | null },
    options?: { threadId?: string | null },
  ): Promise<void> {
    const db = await getChatDb();
    const updatedAt = nowIso();
    await runSerializedWrite(() => db.runAsync(
      `
        insert into chat_sync_state (
          id, owner_user_id, scope, thread_id, last_cursor, last_synced_at, last_error, updated_at
        )
        values (?, ?, ?, ?, null, null, ?, ?)
        on conflict(id) do update set
          last_error = excluded.last_error,
          updated_at = excluded.updated_at
      `,
      buildSyncStateId(ownerUserId, scope, options?.threadId ?? null),
      ownerUserId,
      scope,
      options?.threadId ?? null,
      error.message ?? error.code ?? 'sync_failed',
      updatedAt,
    ), { priority: 'background', label: 'mark-sync-failed' });
  },

  async getStorageDiagnostics(ownerUserId?: string | null): Promise<ChatStorageDiagnosticsSnapshot> {
    const db = await getChatDb();
    return runSerializedRead(async () => {
      const ownerClause = ownerUserId ? 'where owner_user_id = ?' : '';
      const ownerParams = ownerUserId ? [ownerUserId] : [];
      const countForTable = async (table: string) => {
        const row = await db.getFirstAsync<ChatDiagnosticsCountRow>(
          `select count(*) as count from ${table} ${ownerClause}`,
          ...ownerParams,
        );
        return Number(row?.count ?? 0);
      };

      const schemaRow = await db.getFirstAsync<{ value: string }>(
        `
          select value
          from local_schema_meta
          where key = 'chat_schema_version'
          limit 1
        `,
      );

      // Keep diagnostics on the same serialized connection too. Parallel
      // native statements can otherwise reintroduce finalizer contention.
      const threads = await countForTable('chat_threads');
      const participants = await countForTable('chat_participants');
      const messages = await countForTable('chat_messages');
      const media = await countForTable('chat_message_media');
      const readStates = await countForTable('chat_read_states');
      const pendingOutbox = await countForTable('chat_pending_outbox');
      const syncStates = await countForTable('chat_sync_state');

    const messageStatusCounts = await db.getAllAsync<ChatDiagnosticsStatusCountRow>(
      `
        select status, count(*) as count
        from chat_messages
        ${ownerClause}
        group by status
        order by count desc, status asc
      `,
      ...ownerParams,
    );

    const outboxStatusCounts = await db.getAllAsync<ChatDiagnosticsStatusCountRow>(
      `
        select status, count(*) as count
        from chat_pending_outbox
        ${ownerClause}
        group by status
        order by count desc, status asc
      `,
      ...ownerParams,
    );

    const recentThreads = await db.getAllAsync<ChatDiagnosticsRecentThreadRow>(
      `
        select
          id,
          peer_user_id,
          peer_profile_id,
          peer_name,
          last_message_preview,
          last_message_at,
          unread_count,
          is_pinned,
          is_archived,
          local_status
        from chat_threads
        ${ownerClause}
        order by coalesce(last_message_at, created_at, local_updated_at) desc
        limit 10
      `,
      ...ownerParams,
    );

    const pendingOutboxItems = await db.getAllAsync<ChatDiagnosticsOutboxRow>(
      `
        select
          id,
          local_message_id,
          thread_id,
          status,
          attempt_count,
          next_retry_at,
          error_code,
          updated_at
        from chat_pending_outbox
        ${ownerClause}
        order by updated_at desc
        limit 10
      `,
      ...ownerParams,
    );

    const syncStateRows = await db.getAllAsync<ChatDiagnosticsSyncRow>(
      `
        select
          id,
          scope,
          thread_id,
          last_cursor,
          last_synced_at,
          last_error,
          updated_at
        from chat_sync_state
        ${ownerClause}
        order by updated_at desc
        limit 10
      `,
      ...ownerParams,
    );

      return {
        dbName: CHAT_DB_NAME,
        targetSchemaVersion: CHAT_SCHEMA_VERSION,
        actualSchemaVersion: Number(schemaRow?.value ?? 0) || 0,
        ownerUserId: ownerUserId ?? null,
        generatedAt: nowIso(),
        counts: {
          threads,
          participants,
          messages,
          media,
          readStates,
          pendingOutbox,
          syncStates,
        },
        messageStatusCounts: messageStatusCounts.map((row) => ({
          status: row.status,
          count: Number(row.count ?? 0),
        })),
        outboxStatusCounts: outboxStatusCounts.map((row) => ({
          status: row.status,
          count: Number(row.count ?? 0),
        })),
        recentThreads,
        pendingOutboxItems,
        syncStates: syncStateRows,
      };
    }, { priority: 'background', label: 'get-storage-diagnostics' });
  },
};
