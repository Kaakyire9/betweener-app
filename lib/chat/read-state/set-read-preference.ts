import type { ChatGenerationIdentity } from '../local/chat-schema.ts';
import type { ChatOutboxDispatch } from '../outbox/chat-outbox-dispatch.ts';
import { classifyChatReceiptError } from '../delivery-receipts.ts';
import { withReadPreferenceOwnerLock } from './read-preference-owner-lock.ts';

type Ticket = { localChangeEpoch: number };
type Repository = {
  beginLocalReadPreferenceChange: (owner: string, generation: ChatGenerationIdentity, assertActive: () => void, enabled: boolean, confirmedRevision?: string | null, expectedEpoch?: number) => Promise<Ticket>;
  getPendingLocalReadPreferenceChange: (owner: string, generation: ChatGenerationIdentity, assertActive: () => void) => Promise<(Ticket & { enabled: boolean; optInBaseRevision: string | null }) | null>;
  finishLocalReadPreferenceChange: (owner: string, generation: ChatGenerationIdentity, ticket: Ticket,
    assertActive: () => void) => Promise<boolean>;
};

const wakeListeners = new Map<string, Set<() => void>>();
export function subscribePendingReadPreference(owner: string, listener: () => void): () => void {
  const listeners = wakeListeners.get(owner) ?? new Set<() => void>();
  listeners.add(listener); wakeListeners.set(owner, listeners);
  return () => { listeners.delete(listener); if (listeners.size === 0) wakeListeners.delete(owner); };
}
function wakePendingReadPreference(owner: string) { wakeListeners.get(owner)?.forEach((listener) => listener()); }

const REQUEST_TIMEOUT_MS = 10_000;
const TIMEOUT = Symbol('preference_request_timeout');

async function boundedRequest<T>(create: (signal: AbortSignal) => PromiseLike<T>, timeoutMs: number): Promise<T | typeof TIMEOUT> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMEOUT>((resolve) => {
    timer = setTimeout(() => { resolve(TIMEOUT); controller.abort(); }, Math.max(1, timeoutMs));
  });
  try { return await Promise.race([Promise.resolve(create(controller.signal)), timeout]); }
  finally { if (timer) clearTimeout(timer); }
}

/** Retry a persisted intent without creating a newer intent or changing its owner. */
export async function reconcilePendingReadPreference(
  dispatch: ChatOutboxDispatch,
  generation: ChatGenerationIdentity,
  repository: Repository,
  timeoutMs = REQUEST_TIMEOUT_MS,
  expectedEpoch?: number,
): Promise<'updated' | 'pending' | 'blocked' | 'retired' | 'idle'> {
  if (dispatch.recovered || !dispatch.isCurrent()) return 'retired';
  return withReadPreferenceOwnerLock(dispatch.ownerUserId, async () => {
    const assertActive = () => { if (!dispatch.isCurrent()) throw new Error('chat_read_preference_scope_retired'); };
    try {
      assertActive();
      const ticket = await repository.getPendingLocalReadPreferenceChange(dispatch.ownerUserId, generation, assertActive);
      assertActive();
      if (!ticket) return 'idle';
      if (expectedEpoch !== undefined && expectedEpoch !== ticket.localChangeEpoch) return 'pending';
      const enabled = ticket.enabled;
      // A previous offline opt-in must not overwrite another device's newer
      // opt-out. Only the exact revision the user confirmed may be enabled.
      // Old durable intents without that proof remain withheld.
      if (enabled && !ticket.optInBaseRevision) return 'blocked';
      // Conflict retry is bounded; every attempt fetches a fresh revision. A
      // timed-out request may still commit and must never clear the fence.
      for (let attempt = 0; attempt < 3; attempt++) {
        const snapshotResult = await boundedRequest((signal) => {
          const request = dispatch.client.rpc('rpc_get_chat_read_preference_snapshot' as never);
          return typeof request.abortSignal === 'function' ? request.abortSignal(signal) : request;
        }, timeoutMs);
        assertActive();
        if (snapshotResult === TIMEOUT) return 'pending';
        if (snapshotResult.error) return classifyChatReceiptError({ code: snapshotResult.error.code, status: snapshotResult.status }) === 'retry' ? 'pending' : 'blocked';
        if (!snapshotResult.data || typeof snapshotResult.data !== 'object') return 'blocked';
        const snapshot = snapshotResult.data as { enabled?: unknown; revision?: unknown };
        if (typeof snapshot.enabled !== 'boolean' || typeof snapshot.revision !== 'string' ||
          !/^(0|[1-9][0-9]{0,18})$/.test(snapshot.revision)) return 'pending';
        if (enabled && snapshot.revision !== ticket.optInBaseRevision) return 'blocked';
        const current = await repository.getPendingLocalReadPreferenceChange(dispatch.ownerUserId, generation, assertActive);
        assertActive();
        if (!current || current.localChangeEpoch !== ticket.localChangeEpoch || current.enabled !== enabled) return 'pending';
        const result = await boundedRequest((signal) => {
          const request = dispatch.client.rpc('rpc_set_chat_read_preference_if_revision' as never, {
            p_enabled: enabled, p_expected_revision: snapshot.revision,
            p_expected_generation: generation.generationId, p_expected_target: generation.targetId,
          } as never);
          return typeof request.abortSignal === 'function' ? request.abortSignal(signal) : request;
        }, timeoutMs);
        assertActive();
        if (result === TIMEOUT) return 'pending';
        if (result.error) return classifyChatReceiptError({ code: result.error.code, status: result.status }) === 'retry' ? 'pending' : 'blocked';
        if (!result.data || typeof result.data !== 'object') return 'blocked';
        const outcome = result.data as { kind?: unknown; enabled?: unknown; revision?: unknown };
        if (outcome.kind === 'conflict') {
          if (enabled) return 'blocked';
          continue;
        }
        if (outcome.kind !== 'applied' || outcome.enabled !== enabled || typeof outcome.revision !== 'string' ||
          !/^(0|[1-9][0-9]{0,18})$/.test(outcome.revision) || outcome.revision === snapshot.revision) return 'pending';
        const completed = await repository.finishLocalReadPreferenceChange(dispatch.ownerUserId, generation, ticket, assertActive);
        assertActive();
        return completed ? 'updated' : 'pending';
      }
      return 'pending';
    } catch {
      return dispatch.isCurrent() ? 'pending' : 'retired';
    }
  });
}

/** Persist intent before waiting for network or another owner-scoped operation. */
export async function setReadPreference(
  dispatch: ChatOutboxDispatch,
  generation: ChatGenerationIdentity,
  enabled: boolean,
  repository: Repository,
  timeoutMs = REQUEST_TIMEOUT_MS,
  confirmedRevision?: string | null,
  expectedEpoch?: number,
): Promise<'updated' | 'pending' | 'blocked' | 'retired' | 'unavailable'> {
  if (dispatch.recovered || !dispatch.isCurrent()) return 'retired';
  const assertActive = () => { if (!dispatch.isCurrent()) throw new Error('chat_read_preference_scope_retired'); };
  try {
    const ticket = await repository.beginLocalReadPreferenceChange(dispatch.ownerUserId, generation, assertActive, enabled, confirmedRevision, expectedEpoch);
    assertActive();
    const result = await reconcilePendingReadPreference(dispatch, generation, repository, timeoutMs, ticket.localChangeEpoch);
    if (result === 'pending' || result === 'idle') wakePendingReadPreference(dispatch.ownerUserId);
    return result === 'idle' ? 'pending' : result;
  } catch {
    // If persistence failed there may be no local privacy fence at all.
    return dispatch.isCurrent() ? 'unavailable' : 'retired';
  }
}
