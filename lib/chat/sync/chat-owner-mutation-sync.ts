import { MESSAGE_SELECT_FIELDS, LEGACY_MESSAGE_SELECT_FIELDS } from '@/constants/chat';
import { selectWithCanonicalReceipts } from '@/lib/chat/delivery-receipts';
import { ChatRepository, type ChatMessageRow } from '@/lib/chat/local/chat-db';
import { readRecoveredChatMessage } from '@/lib/chat/local/chat-recovered-projection';
import { chatMessageToLocalRow, type MessageDatabaseRow } from '@/lib/chat/message-mappers';
import {
  beginChatGenerationProbe, beginChatOutboxDispatch, type ChatOutboxDispatch, type ChatOwnerProbe,
} from '@/lib/chat/outbox/chat-outbox-dispatch';

import { mapCanonicalChatMessage } from './chat-canonical-message';
import {
  blockChatGenerationAdmission, getChatGenerationAdmission, suspendChatGenerationAdmission,
  getRecoveredChatGeneration, verifyOwnerChatGeneration,
} from './chat-generation-admission';
import { drainRecoveredChatFeed } from './chat-historical-recovery';
import {
  drainChatMutationRecovery, EMPTY_CHAT_MUTATION_CURSOR, type ChatMutationPage, type ChatMutationTarget,
} from './chat-mutation-recovery';
import { isMissingOptionalChatMediaColumnsError } from './chat-sync-policy';

type MutationNotice = { upserts: ChatMessageRow[]; removals: ChatMutationTarget[] };
type Listener = (notice: MutationNotice) => void;
const listeners = new Map<string, Set<Listener>>();
const orderedSessions = new Map<string, () => boolean>();
const ownerWake = new Map<string, () => void>();
const FOLLOW_UP_MS = 120;
const IDLE_POLL_MS = 30_000;
// A broadcast can precede the feed's safe transaction horizon. Recheck a
// bounded number of times without advancing the cursor past an unseen event.
const WAKE_RECHECK_DELAYS_MS = [500, 1_500, 4_000];

export const hasOrderedChatMutationFeed = (ownerUserId?: string | null) =>
  Boolean(ownerUserId && getChatGenerationAdmission(ownerUserId).permitted && orderedSessions.get(ownerUserId)?.());

export const wakeOwnerChatMutationSync = (ownerUserId: string) => ownerWake.get(ownerUserId)?.();

export const subscribeChatMutationProjection = (ownerUserId: string, listener: Listener) => {
  const ownerListeners = listeners.get(ownerUserId) ?? new Set<Listener>();
  listeners.set(ownerUserId, ownerListeners);
  ownerListeners.add(listener);
  return () => {
    ownerListeners.delete(listener);
    if (!ownerListeners.size && listeners.get(ownerUserId) === ownerListeners) listeners.delete(ownerUserId);
  };
};

const isMissingRpc = (error: { code?: string } | null) =>
  error?.code === 'PGRST202' || error?.code === '42883';

const fetchMutationPage = (dispatch: ChatOwnerProbe, cursor: string, limit: number) => {
  const [txid, eventId] = cursor.split(':');
  return dispatch.client.rpc('rpc_chat_mutation_page' as never, {
    p_after_txid: txid, p_after_event_id: eventId, p_limit: limit,
  } as never);
};

// Seen state is private account data. Sharing a public Read receipt stays independent.
export const recordPrivateChatSeen = async (dispatch: ChatOutboxDispatch, peerId: string, messageId: string) => {
  const args = { p_peer_user_id: peerId, p_message_ids: [messageId] };
  const { data, error } = dispatch.recovered
    ? await dispatch.client.rpc('rpc_chat_recovered_record_private_seen' as never, {
        ...args,
        p_generation_id: dispatch.recovered.generationId,
        p_target_id: dispatch.recovered.targetId,
        p_permit: dispatch.recovered.permit,
      } as never)
    : await dispatch.client.rpc('rpc_chat_record_private_seen' as never, args as never);
  if (error && (dispatch.recovered || !isMissingRpc(error))) throw error;
  if (error || !dispatch.isCurrent()) return false;
  if (data === 1) return true;
  // An ordinary readback is not bound to a recovered-session permit.
  if (dispatch.recovered) return false;
  // Zero can mean already seen or not eligible. Only an owner-scoped readback
  // confirms the former; it must not be inferred from an error-free response.
  const seen = await dispatch.client.rpc('rpc_chat_private_seen' as never, {
    p_message_ids: [messageId],
  } as never);
  if (!dispatch.isCurrent()) return false;
  if (seen.error) {
    if (isMissingRpc(seen.error)) return false;
    throw seen.error;
  }
  return (seen.data as { message_id: string; seen_at: string | null }[] | null)?.some(
    (item) => item.message_id === messageId && Boolean(item.seen_at),
  ) ?? false;
};

const hydrateMutationTargets = async (
  dispatch: ChatOutboxDispatch,
  targets: ChatMutationTarget[],
  assertActive: () => void,
): Promise<MutationNotice> => {
  const owner = dispatch.ownerUserId;
  const ids = [...new Set(targets.map(({ messageId }) => messageId))];
  const selectMessages = (fields: string) => dispatch.client.from('messages').select(fields).in('id', ids);
  let { data, error } = await selectWithCanonicalReceipts(MESSAGE_SELECT_FIELDS, selectMessages);
  if (isMissingOptionalChatMediaColumnsError(error)) {
    ({ data, error } = await selectWithCanonicalReceipts(LEGACY_MESSAGE_SELECT_FIELDS, selectMessages));
  }
  if (error) throw error;
  assertActive();

  const rows = (data ?? []) as unknown as MessageDatabaseRow[];
  const visibleIds = rows.filter((row) => (row.sender_id === owner || row.receiver_id === owner) &&
    !row.deleted_for_all).map((row) => row.id);
  const reactions = new Map<string, { userId: string; emoji: string }[]>();
  const seen = new Set<string>();
  if (visibleIds.length) {
    const [reactionResult, seenResult] = await Promise.all([
      dispatch.client.from('message_reactions').select('message_id,user_id,emoji')
        .in('message_id', visibleIds).order('user_id'),
      dispatch.client.rpc('rpc_chat_private_seen' as never, { p_message_ids: visibleIds } as never),
    ]);
    if (reactionResult.error) throw reactionResult.error;
    if (seenResult.error && !isMissingRpc(seenResult.error)) throw seenResult.error;
    for (const row of reactionResult.data ?? []) {
      if (!row.message_id || !row.user_id || typeof row.emoji !== 'string') continue;
      const items = reactions.get(row.message_id) ?? [];
      items.push({ userId: row.user_id, emoji: row.emoji });
      reactions.set(row.message_id, items);
    }
    for (const row of (seenResult.data ?? []) as { message_id: string }[]) seen.add(row.message_id);
  }
  assertActive();

  const byId = new Map(rows.map((row) => [row.id, row]));
  const upserts: ChatMessageRow[] = [];
  const removals: ChatMutationTarget[] = [];
  for (const target of targets) {
    const row = byId.get(target.messageId);
    if (!row || !((row.sender_id === owner && row.receiver_id === target.threadId) ||
      (row.receiver_id === owner && row.sender_id === target.threadId))) {
      removals.push(target);
      continue;
    }
    const message = mapCanonicalChatMessage(
      { ...row, is_read: row.is_read || (row.receiver_id === owner && seen.has(row.id)) },
      owner,
    );
    message.reactions = row.deleted_for_all ? [] : reactions.get(row.id) ?? [];
    upserts.push(chatMessageToLocalRow(owner, target.threadId, message));
  }
  return { upserts, removals };
};

/** One account worker uses Realtime only to wake the durable pull. */
export const startOwnerChatMutationSync = (ownerUserId: string, isForegroundOnline: () => boolean) => {
  let inFlight: object | undefined;
  let stopped = false;
  let wakeRequested = false;
  let wakeRecheckIndex: number | undefined;
  let failures = 0;
  let baselineAfterId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dueAt = 0;
  let scope: ChatOwnerProbe | null = null;
  let epoch = 0;
  const canRun = () => !stopped && ownerWake.get(ownerUserId) === wake && isForegroundOnline();
  const enqueue = (delay: number) => {
    if (!canRun()) return;
    const target = Date.now() + delay;
    if (timer && dueAt <= target) return;
    if (timer) clearTimeout(timer);
    dueAt = target;
    timer = setTimeout(() => { timer = undefined; void run(); }, delay);
  };

  async function run() {
    if (!canRun() || inFlight) return;
    const probe = scope?.isCurrent() ? scope : beginChatGenerationProbe(ownerUserId);
    if (!probe) return;
    if (scope !== probe) baselineAfterId = undefined;
    scope = probe;
    const runEpoch = epoch;
    let nextDelay = IDLE_POLL_MS;
    const runToken = {};
    inFlight = runToken;
    wakeRequested = false;
    const isProbeCurrent = () => canRun() && epoch === runEpoch && scope === probe && probe.isCurrent();
    const assertProbeActive = () => {
      if (!isProbeCurrent()) throw new Error('chat_mutation_scope_retired');
    };
    const backoff = () => {
      nextDelay = Math.min(IDLE_POLL_MS, 1000 * 2 ** failures);
      failures = Math.min(failures + 1, 5);
    };

    try {
      const needsFeedProbe = !hasOrderedChatMutationFeed(ownerUserId);
      // Install the ordered consumer before admission fires. Realtime then
      // wakes this worker without projecting raw events during the probe.
      orderedSessions.set(ownerUserId, isProbeCurrent);
      const generation = await verifyOwnerChatGeneration(probe, assertProbeActive, needsFeedProbe ? async () => {
        assertProbeActive();
        const result = await fetchMutationPage(probe, EMPTY_CHAT_MUTATION_CURSOR, 1);
        assertProbeActive();
        if (result.error) throw result.error;
        const page = result.data as unknown as ChatMutationPage | null;
        if (!page || !Array.isArray(page.events) || page.events.length > 1 || typeof page.hasMore !== 'boolean' ||
          page.resetRequired === true) {
          throw new Error('chat_mutation_probe_invalid');
        }
      } : undefined);
      assertProbeActive();
      if (!generation) {
        baselineAfterId = undefined;
        backoff();
        return;
      }
      const dispatch = beginChatOutboxDispatch(ownerUserId);
      if (!dispatch || dispatch.sessionGeneration !== probe.sessionGeneration) return;
      const assertActive = () => {
        assertProbeActive();
        if (!dispatch.isCurrent()) throw new Error('chat_mutation_scope_retired');
      };
      if (getRecoveredChatGeneration(ownerUserId)) {
        const result = await drainRecoveredChatFeed(dispatch, generation, assertActive, (page) => {
          const upserts = page.entries.flatMap((entry) => entry.messageJson
            ? [readRecoveredChatMessage(ownerUserId, entry.messageJson)] : []);
          if (upserts.length) listeners.get(ownerUserId)?.forEach((listener) => listener({ upserts, removals: [] }));
        });
        assertActive();
        failures = 0;
        if (result.hasMore) nextDelay = FOLLOW_UP_MS;
        return;
      }
      const assertVerifiedGeneration = async () => {
        assertActive();
        const verified = await verifyOwnerChatGeneration(probe, assertProbeActive);
        assertActive();
        if (!verified || verified.generationId !== generation.generationId || verified.targetId !== generation.targetId) {
          throw new Error('chat_mutation_generation_scope_invalid');
        }
      };

      const result = await drainChatMutationRecovery({
        ownerUserId,
        getCursor: () => ChatRepository.getMutationCursor(ownerUserId, generation),
        hasBaseline: () => ChatRepository.hasMutationBaseline(ownerUserId, generation),
        cachedKeys: (afterId, limit) => ChatRepository.getCachedCanonicalKeys(ownerUserId, { afterId, limit }),
        completeBaseline: async () => {
          await assertVerifiedGeneration();
          await ChatRepository.markMutationBaselineComplete(ownerUserId, assertActive, generation);
        },
        resetBaseline: async (expectedCursor) => {
          await assertVerifiedGeneration();
          return ChatRepository.resetMutationBaseline(ownerUserId, expectedCursor, assertActive, generation);
        },
        fetchPage: async (cursor, limit) => {
          const { data, error } = await fetchMutationPage(dispatch, cursor, limit);
          if (error) throw error;
          return data as unknown as ChatMutationPage;
        },
        apply: async (fromCursor, nextCursor, targets) => {
          const { upserts, removals } = await hydrateMutationTargets(dispatch, targets, assertActive);
          await assertVerifiedGeneration();
          const applied = await ChatRepository.applyMutationPage({
            ownerUserId, fromCursor, nextCursor, upserts, removals, assertActive,
          }, generation);
          assertActive();
          if (applied) listeners.get(ownerUserId)?.forEach((listener) => listener({
            upserts: upserts.map((row) => ({ ...row, mutation_cursor: nextCursor })), removals,
          }));
          return applied;
        },
        assertActive,
      }, baselineAfterId);
      baselineAfterId = result.baselineAfterId;
      failures = 0;
      if (result.hasMore) nextDelay = FOLLOW_UP_MS;
    } catch {
      if (isProbeCurrent()) {
        baselineAfterId = undefined;
        orderedSessions.delete(ownerUserId);
        if (getChatGenerationAdmission(ownerUserId).permitted) blockChatGenerationAdmission(ownerUserId);
        backoff();
      }
    } finally {
      if (inFlight === runToken) {
        inFlight = undefined;
        if (canRun()) {
          if (failures === 0 && wakeRequested) {
            enqueue(FOLLOW_UP_MS);
          } else if (failures === 0 && nextDelay === IDLE_POLL_MS && wakeRecheckIndex !== undefined) {
            const delay = WAKE_RECHECK_DELAYS_MS[wakeRecheckIndex++];
            if (wakeRecheckIndex >= WAKE_RECHECK_DELAYS_MS.length) wakeRecheckIndex = undefined;
            enqueue(delay);
          } else {
            enqueue(nextDelay);
          }
        }
      }
    }
  }

  const wake = () => {
    if (!canRun()) return;
    wakeRecheckIndex = 0;
    if (inFlight) wakeRequested = true;
    else if (failures === 0 || !timer) enqueue(FOLLOW_UP_MS);
  };
  ownerWake.set(ownerUserId, wake);
  const suspend = (revokeAdmission: boolean) => {
    epoch += 1;
    baselineAfterId = undefined;
    scope = null;
    inFlight = undefined;
    wakeRequested = false;
    wakeRecheckIndex = undefined;
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (ownerWake.get(ownerUserId) === wake) {
      orderedSessions.delete(ownerUserId);
      if (revokeAdmission) suspendChatGenerationAdmission(ownerUserId);
    }
  };
  return {
    wake,
    /** Retire network work while preserving the already verified local projection. */
    pause() { suspend(false); },
    suspend() { suspend(true); },
    resume() {
      failures = 0;
      if (inFlight) wakeRequested = true;
      else enqueue(FOLLOW_UP_MS);
    },
    stop() {
      stopped = true;
      suspend(true);
      if (ownerWake.get(ownerUserId) === wake) ownerWake.delete(ownerUserId);
    },
  };
};
