import type { ChatGenerationIdentity } from '../local/chat-schema.ts';
import type { ChatOutboxDispatch } from '../outbox/chat-outbox-dispatch.ts';
import { classifyChatReceiptError } from '../delivery-receipts.ts';
import { withReadPreferenceOwnerLock } from './read-preference-owner-lock.ts';

type Repository = {
  getGuardedReadObservationRevision: (
    owner: string, peer: string, message: string, generation: ChatGenerationIdentity, assertActive: () => void,
  ) => Promise<string | null>;
};
type Outcome = 'submitted' | 'already_confirmed' | 'privacy_suppressed' | 'withheld' | 'ineligible' | 'deferred' | 'unavailable' | 'retry' | 'uncertain' | 'retired';
const RECEIPT_TIMEOUT_MS = 10_000;
const TIMEOUT = Symbol('receipt_timeout');

function reportGuardedReadOutcome(kind: unknown, revision: string): void {
  if (typeof __DEV__ === 'undefined' || !__DEV__) return;
  const outcome = typeof kind === 'string' ? kind : 'invalid';
  console.info('[chat][public-read] guarded-outcome', {
    outcome,
    revision: revision === '0' ? 'zero' : 'nonzero',
  });
}

/**
 * The owner lock must also guard every preference-changing entry point. This
 * The lock is held only for a bounded network wait. A timed-out request has
 * an uncertain server outcome, even when abort is supported. The server must
 * serialize the expected preference revision against preference updates.
 */
export async function submitGuardedOfflineRead(
  dispatch: ChatOutboxDispatch,
  generation: ChatGenerationIdentity,
  peer: string,
  message: string,
  repository: Repository,
  timeoutMs = RECEIPT_TIMEOUT_MS,
): Promise<Outcome> {
  if (dispatch.recovered || !dispatch.isCurrent()) return 'retired';
  try {
    return await withReadPreferenceOwnerLock(dispatch.ownerUserId, async () => {
      const assertActive = () => { if (!dispatch.isCurrent()) throw new Error('chat_guarded_read_scope_retired'); };
      assertActive();
      const revision = await repository.getGuardedReadObservationRevision(
        dispatch.ownerUserId, peer, message, generation, assertActive,
      );
      assertActive();
      if (revision === null) return 'deferred';
      const controller = new AbortController();
      const request = dispatch.client.rpc('rpc_ack_chat_read_if_preference_unchanged' as never, {
        p_peer_user_id: peer, p_message_ids: [message], p_expected_revision: revision,
        p_expected_generation: generation.generationId, p_expected_target: generation.targetId,
      } as never);
      // Some test transports do not implement abortSignal. It is an efficiency
      // hint, never evidence that a request did not reach the database.
      const operation = typeof request.abortSignal === 'function' ? request.abortSignal(controller.signal) : request;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<typeof TIMEOUT>((resolve) => {
        timer = setTimeout(() => { resolve(TIMEOUT); controller.abort(); }, Math.max(1, timeoutMs));
      });
      let response: Awaited<typeof operation> | typeof TIMEOUT;
      try { response = await Promise.race([Promise.resolve(operation), timeout]); }
      finally { if (timer) clearTimeout(timer); }
      if (!dispatch.isCurrent()) return 'retired';
      // Do not interpret a late completion as local success. Retry is safe only
      // because it keeps the message ID and the server rechecks the revision.
      if (response === TIMEOUT) return 'uncertain';
      const { data, error, status } = response;
      if (error) return classifyChatReceiptError({ code: error.code, status }) === 'retry' ? 'retry' : 'unavailable';
      // Fence responses against an invalidated generation or a local change
      // that happened through another lifecycle while the request was in flight.
      const currentRevision = await repository.getGuardedReadObservationRevision(
        dispatch.ownerUserId, peer, message, generation, assertActive,
      );
      assertActive();
      if (currentRevision !== revision) return 'deferred';
      if (!data || typeof data !== 'object') return 'unavailable';
      const result = data as { kind?: unknown; changed?: unknown };
      reportGuardedReadOutcome(result.kind, revision);
      if (result.kind === 'privacy_suppressed' || result.kind === 'withheld' || result.kind === 'ineligible' || result.kind === 'uncertain') return result.kind;
      if (result.kind === 'already_confirmed' && result.changed === 0) return 'already_confirmed';
      if (result.kind === 'submitted' && typeof result.changed === 'number' &&
        Number.isSafeInteger(result.changed) && result.changed === 1) {
        // A successful submission (including a changed row) is never public
        // Read evidence; only canonical server receipt projection can be Gold.
        return 'submitted';
      }
      // Older guarded backends returned a zero count for several different
      // outcomes. Preserve it as uncertain, never as confirmation.
      if (result.kind === 'submitted' && result.changed === 0) return 'uncertain';
      return 'unavailable';
    });
  } catch (error) {
    return !dispatch.isCurrent() ? 'retired' : classifyChatReceiptError(error) === 'retry' ? 'retry' : 'unavailable';
  }
}
