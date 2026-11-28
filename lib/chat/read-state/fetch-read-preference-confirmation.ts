import type { ChatGenerationIdentity } from '../local/chat-schema.ts';
import type { ChatOutboxDispatch } from '../outbox/chat-outbox-dispatch.ts';

type Ticket = { localChangeEpoch: number };
type Repository = {
  beginReadPreferenceConfirmationFetch: (owner: string, generation: ChatGenerationIdentity, assertActive: () => void) => Promise<Ticket | null>;
  saveReadPreferenceConfirmationSnapshot: (owner: string, generation: ChatGenerationIdentity, ticket: Ticket,
    snapshot: { enabled: boolean; revision: string }, assertActive: () => void) => Promise<boolean>;
};
type Result = { kind: 'ready'; enabled: boolean; revision: string } | { kind: 'unavailable' | 'retired' };
const TIMEOUT = Symbol('preference_confirmation_timeout');

/**
 * Refresh a blocked opt-in for display without enabling sharing or lifting the
 * local fence. The caller must obtain a separate explicit confirmation and
 * pass the displayed revision to setReadPreference.
 */
export async function fetchReadPreferenceConfirmation(
  dispatch: ChatOutboxDispatch,
  generation: ChatGenerationIdentity,
  repository: Repository,
  timeoutMs = 10_000,
): Promise<Result> {
  if (dispatch.recovered || !dispatch.isCurrent()) return { kind: 'retired' };
  const assertActive = () => { if (!dispatch.isCurrent()) throw new Error('chat_read_preference_scope_retired'); };
  try {
    const ticket = await repository.beginReadPreferenceConfirmationFetch(dispatch.ownerUserId, generation, assertActive);
    assertActive();
    if (!ticket) return { kind: 'unavailable' };
    const controller = new AbortController();
    const request = dispatch.client.rpc('rpc_get_chat_read_preference_snapshot' as never);
    const operation = typeof request.abortSignal === 'function' ? request.abortSignal(controller.signal) : request;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof TIMEOUT>((resolve) => {
      timer = setTimeout(() => { resolve(TIMEOUT); controller.abort(); }, Math.max(1, timeoutMs));
    });
    let response: Awaited<typeof operation> | typeof TIMEOUT;
    try { response = await Promise.race([Promise.resolve(operation), timeout]); }
    finally { if (timer) clearTimeout(timer); }
    assertActive();
    if (response === TIMEOUT || response.error || !response.data || typeof response.data !== 'object') return { kind: 'unavailable' };
    const value = response.data as { enabled?: unknown; revision?: unknown };
    if (typeof value.enabled !== 'boolean' || typeof value.revision !== 'string') return { kind: 'unavailable' };
    const snapshot = { enabled: value.enabled, revision: value.revision };
    const saved = await repository.saveReadPreferenceConfirmationSnapshot(dispatch.ownerUserId, generation, ticket, snapshot, assertActive);
    assertActive();
    return saved ? { kind: 'ready', ...snapshot } : { kind: 'unavailable' };
  } catch {
    return { kind: dispatch.isCurrent() ? 'unavailable' : 'retired' };
  }
}
