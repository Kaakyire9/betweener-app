import * as SQLite from 'expo-sqlite';

import { CHAT_DB_NAME } from '@/lib/chat/local/chat-schema';
import { runChatMigrations } from '@/lib/chat/local/chat-migrations';
import { refreshThreadSummaryFromMessages } from '@/lib/chat/local/chat-thread-summary-repository';
import {
  type ChatOperationPriority,
  createPriorityOperationScheduler,
  type PriorityOperationScheduler,
} from '@/lib/chat/local/priority-operation-scheduler';
import {
  CHAT_DB_BUSY_TIMEOUT_MS,
  getChatDbLockRetryDelays,
} from '@/lib/chat/local/chat-db-lock-policy';
import { captureException, captureMessage } from '@/lib/telemetry/sentry';

export type ChatSQLiteDatabase = SQLite.SQLiteDatabase;
export type ChatDbOperationOptions = {
  priority?: ChatOperationPriority;
  label?: string;
  lockRetryDelays?: readonly number[];
};

type ChatDbRuntime = {
  dbPromise: Promise<SQLite.SQLiteDatabase> | null;
  operationQueue?: Promise<unknown>;
  operationScheduler?: PriorityOperationScheduler;
};

const CHAT_DB_RUNTIME_KEY = '__betweenerChatDbRuntime';
const globalWithChatDbRuntime = globalThis as typeof globalThis & {
  [CHAT_DB_RUNTIME_KEY]?: ChatDbRuntime;
};
const chatDbRuntime =
  globalWithChatDbRuntime[CHAT_DB_RUNTIME_KEY] ??
  (globalWithChatDbRuntime[CHAT_DB_RUNTIME_KEY] = {
    dbPromise: null,
    operationQueue: Promise.resolve(),
  });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const isChatDatabaseLockedError = (error: unknown) => {
  const message = String((error as { message?: unknown })?.message ?? error).toLowerCase();
  return message.includes('database is locked') || message.includes('error code 5');
};

const recoverInterruptedChatDbTransaction = async () => {
  const db = chatDbRuntime.dbPromise ? await chatDbRuntime.dbPromise.catch(() => null) : null;
  if (!db) return false;
  try {
    if (!db.isInTransactionSync()) return false;
    db.execSync('ROLLBACK');
  } catch {
    return false;
  }
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.log('[chat][db] interrupted-transaction-recovered');
  }
  return true;
};

const getOperationScheduler = () => {
  if (chatDbRuntime.operationScheduler) return chatDbRuntime.operationScheduler;

  // A hot reload can retain work queued by the previous implementation. Keep it
  // as a one-time barrier so the new scheduler never overlaps that operation.
  const legacyQueueBarrier = chatDbRuntime.operationQueue?.catch(() => undefined);
  const scheduler = createPriorityOperationScheduler();
  if (!legacyQueueBarrier) {
    chatDbRuntime.operationScheduler = scheduler;
    return scheduler;
  }

  const guardedScheduler: PriorityOperationScheduler = {
    ...scheduler,
    schedule<T>(task: () => Promise<T>, priority?: ChatOperationPriority) {
      return scheduler.schedule(async () => {
        await legacyQueueBarrier;
        return task();
      }, priority);
    },
  };
  chatDbRuntime.operationScheduler = guardedScheduler;
  return guardedScheduler;
};

export async function runSerializedChatDbOperation<T>(
  task: () => Promise<T>,
  options: ChatDbOperationOptions = {},
): Promise<T> {
  const queuedAt = Date.now();
  let executionStartedAt = queuedAt;
  const runWithRetry = async () => {
    executionStartedAt = Date.now();
    const priority = options.priority ?? 'normal';
    const retryDelays =
      options.lockRetryDelays ?? getChatDbLockRetryDelays(priority);
    try {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await task();
        } catch (error) {
          const delay = retryDelays[attempt];
          if (!isChatDatabaseLockedError(error)) {
            throw error;
          }
          await recoverInterruptedChatDbTransaction();
          if (delay == null) throw error;
          await wait(delay);
        }
      }
    } finally {
      const completedAt = Date.now();
      const queueWaitMs = executionStartedAt - queuedAt;
      const executionMs = completedAt - executionStartedAt;
      if (
        typeof __DEV__ !== 'undefined' &&
        __DEV__ &&
        (queueWaitMs >= 250 || executionMs >= 500)
      ) {
        console.log('[chat][db] operation-slow', {
          label: options.label ?? 'unlabelled',
          priority: options.priority ?? 'normal',
          queueWaitMs,
          executionMs,
        });
      }
    }
  };

  return getOperationScheduler().schedule(runWithRetry, options.priority);
}

export async function withSerializedChatDbTransaction(
  task: (db: SQLite.SQLiteDatabase) => Promise<void>,
  options: ChatDbOperationOptions = {},
): Promise<void> {
  const db = await getChatDb();
  await runSerializedChatDbOperation(async () => {
    // The operation scheduler already provides exclusivity. Expo's
    // withExclusiveTransactionAsync opens a second native connection, which
    // can contend with the primary connection for SQLite's single writer lock
    // during statement finalization on iOS.
    await db.withTransactionAsync(async () => {
      await task(db);
    });
  }, options);
}

const CHAT_TABLES_SCOPED_BY_OWNER = [
  'chat_composer_drafts',
  'chat_read_preference_snapshots',
  'chat_qualified_read_observations',
  'chat_message_media',
  'chat_messages',
  'chat_outbox_recovery_quarantine',
  'chat_pending_outbox',
  'chat_read_states',
  'chat_participants',
  'chat_threads',
  'chat_sync_state',
  'chat_view_once_status',
  'chat_mutation_hidden',
  'chat_recovered_messages',
  'chat_recovered_conversations',
  'chat_recovered_feed',
  'chat_recovery_snapshot_conversations',
  'chat_recovery_snapshot',
  'chat_mutation_generation',
  'chat_historical_recovery_projection',
  'chat_recovery_live',
  'chat_historical_recovery',
  'chat_private_unread_snapshots',
  'chat_private_unread_high_water',
  'chat_private_unread_local_epoch',
] as const;

export async function initLocalChatDb(): Promise<SQLite.SQLiteDatabase> {
  if (chatDbRuntime.dbPromise) return chatDbRuntime.dbPromise;

  chatDbRuntime.dbPromise = (async () => {
    captureMessage('chat_db_init_started');
    try {
      // This runtime owns one explicit native connection. All repository work
      // is serialized through it and sign-out can close it deterministically.
      const db = await SQLite.openDatabaseAsync(CHAT_DB_NAME, {
        useNewConnection: true,
      });
      await db.execAsync(`
        pragma journal_mode = WAL;
        pragma busy_timeout = ${CHAT_DB_BUSY_TIMEOUT_MS};
        pragma foreign_keys = on;
      `);
      await runChatMigrations(db);
      captureMessage('chat_db_init_succeeded');
      return db;
    } catch (error) {
      chatDbRuntime.dbPromise = null;
      captureException(error, { where: 'initLocalChatDb' });
      throw error;
    }
  })();

  return chatDbRuntime.dbPromise;
}

export async function getChatDb(): Promise<SQLite.SQLiteDatabase> {
  return initLocalChatDb();
}

export async function clearChatDataForUser(ownerUserId: string): Promise<void> {
  await withSerializedChatDbTransaction(async (db) => {
    for (const table of CHAT_TABLES_SCOPED_BY_OWNER) {
      await db.runAsync(`delete from ${table} where owner_user_id = ?`, ownerUserId);
    }
  }, { priority: 'user-blocking', label: 'clear-user-chat-data' });
}

export async function resetChatDbForUserSignOut(
  ownerUserId?: string | null,
  { preservePendingSends = false } = {},
): Promise<void> {
  if (ownerUserId) {
    if (preservePendingSends) {
      await clearChatCacheKeepingOutbox(ownerUserId);
      return;
    }
    await withSerializedChatDbTransaction(async (db) => {
      await invalidateReadPreferenceSnapshotsForSignOut(db, ownerUserId);
      for (const table of CHAT_TABLES_SCOPED_BY_OWNER) {
        if (table !== 'chat_read_preference_snapshots') {
          await db.runAsync(`delete from ${table} where owner_user_id = ?`, ownerUserId);
        }
      }
    }, { priority: 'user-blocking', label: 'clear-user-chat-data-for-signout' });
    return;
  }

  await runSerializedChatDbOperation(async () => {
    const existingDb = chatDbRuntime.dbPromise
      ? await chatDbRuntime.dbPromise.catch(() => null)
      : null;
    if (existingDb) {
      await existingDb.closeAsync().catch(() => undefined);
    }
    chatDbRuntime.dbPromise = null;
    await SQLite.deleteDatabaseAsync(CHAT_DB_NAME).catch((error) => {
      captureException(error, { where: 'resetChatDbForUserSignOut' });
    });
  }, { priority: 'user-blocking', label: 'reset-chat-database' });
}

async function invalidateReadPreferenceSnapshotsForSignOut(db: SQLite.SQLiteDatabase, ownerUserId: string) {
  // An interrupted local change remains a durable fence until explicitly
  // reconciled; cached server evidence and outstanding fetch tickets do not.
  await db.runAsync(`update chat_read_preference_snapshots set enabled = null, revision = null,
    local_change_epoch = local_change_epoch + 1 where owner_user_id = ?`, ownerUserId);
  await db.runAsync(`delete from chat_read_preference_snapshots
    where owner_user_id = ? and local_change_pending = 0`, ownerUserId);
}

async function clearChatCacheKeepingOutbox(ownerUserId: string): Promise<void> {
  const pendingScope = `send.owner_user_id = ? and send.status in ('queued', 'sending', 'failed')`;
  await withSerializedChatDbTransaction(async (db) => {
    await invalidateReadPreferenceSnapshotsForSignOut(db, ownerUserId);
    await db.runAsync(
      `delete from chat_messages where owner_user_id = ? and (
         direction <> 'outgoing' or not exists (
           select 1 from chat_pending_outbox send where ${pendingScope}
             and send.thread_id = chat_messages.thread_id
             and send.local_message_id in (chat_messages.id, chat_messages.local_id)
         )
       )`,
      ownerUserId, ownerUserId,
    );
    await db.runAsync(
      `delete from chat_message_media where owner_user_id = ? and not exists (
         select 1 from chat_messages message
         where message.owner_user_id = chat_message_media.owner_user_id
           and message.thread_id = chat_message_media.thread_id
           and chat_message_media.message_id in (message.id, message.local_id)
       )`,
      ownerUserId,
    );
    await db.runAsync(
      `delete from chat_threads where owner_user_id = ? and not exists (
         select 1 from chat_pending_outbox send where ${pendingScope}
           and send.thread_id = chat_threads.id
       )`,
      ownerUserId, ownerUserId,
    );
    await db.runAsync(
      `delete from chat_pending_outbox
       where owner_user_id = ? and status not in ('queued', 'sending', 'failed')`,
      ownerUserId,
    );
    // Keep generation authority beside pending sends so re-authenticating the
    // same owner cannot clear a durable recovery hold.
    for (const table of [
      'chat_composer_drafts', 'chat_read_states', 'chat_participants', 'chat_sync_state', 'chat_view_once_status', 'chat_mutation_hidden',
      'chat_historical_recovery_projection', 'chat_recovery_live', 'chat_recovery_snapshot_conversations',
      'chat_recovery_snapshot', 'chat_historical_recovery', 'chat_recovered_messages',
      'chat_recovered_conversations', 'chat_recovered_feed',
      'chat_private_unread_snapshots', 'chat_private_unread_high_water', 'chat_private_unread_local_epoch',
    ]) {
      await db.runAsync(`delete from ${table} where owner_user_id = ?`, ownerUserId);
    }
    // A recovered permit is bound to the retired Auth session. Retain the
    // generation hold so another login must reconstruct before reopening.
    await db.runAsync(`update chat_mutation_generation set phase = 'RECOVERY_BLOCKED'
      where owner_user_id = ? and phase = 'RECOVERED'`, ownerUserId);
    await db.runAsync(
      `update chat_threads set
         last_message_reaction_emoji = null, last_message_reaction_user_id = null,
         last_message_reaction_created_at = null, last_message_reaction_target_type = null,
         last_activity_kind = null, last_activity_message_id = null,
         last_activity_preview = null, last_activity_at = null, remote_updated_at = null
       where owner_user_id = ?`,
      ownerUserId,
    );
    const pendingThreads = await db.getAllAsync<{ thread_id: string }>(
      'select distinct thread_id from chat_pending_outbox where owner_user_id = ?',
      ownerUserId,
    );
    for (const { thread_id } of pendingThreads) {
      await refreshThreadSummaryFromMessages(db, ownerUserId, thread_id);
    }
  }, { priority: 'user-blocking', label: 'clear-user-chat-cache-keeping-outbox' });
}
