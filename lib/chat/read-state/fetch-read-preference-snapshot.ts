import type { ChatGenerationIdentity } from '../local/chat-schema.ts';
import type { ChatOutboxDispatch } from '../outbox/chat-outbox-dispatch.ts';

type Ticket = { localChangeEpoch: number };
type Repository = {
  beginReadPreferenceSnapshotFetch: (owner: string, generation: ChatGenerationIdentity, assertActive: () => void) => Promise<Ticket | null>;
  saveReadPreferenceSnapshot: (owner: string, generation: ChatGenerationIdentity, ticket: Ticket,
    snapshot: { enabled: boolean; revision: string }, assertActive: () => void) => Promise<boolean>;
};
const TIMEOUT = Symbol('preference_snapshot_timeout');

/** Fetch and fence the server snapshot; unsupported backends stay unknown. */
export async function fetchReadPreferenceSnapshot(
  dispatch: ChatOutboxDispatch,
  generation: ChatGenerationIdentity,
  repository: Repository,
  timeoutMs = 10_000,
): Promise<'cached' | 'unavailable' | 'retired'> {
  if (dispatch.recovered || !dispatch.isCurrent()) return 'retired';
  const assertActive = () => { if (!dispatch.isCurrent()) throw new Error('chat_read_preference_scope_retired'); };
  try {
    const ticket = await repository.beginReadPreferenceSnapshotFetch(dispatch.ownerUserId, generation, assertActive);
    assertActive();
    if (!ticket) return 'unavailable';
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
    if (response === TIMEOUT) return 'unavailable';
    const { data, error } = response;
    if (error || !data || typeof data !== 'object') return 'unavailable';
    const snapshot = data as { enabled?: unknown; revision?: unknown };
    if (typeof snapshot.enabled !== 'boolean' || typeof snapshot.revision !== 'string') return 'unavailable';
    const saved = await repository.saveReadPreferenceSnapshot(dispatch.ownerUserId, generation, ticket,
      { enabled: snapshot.enabled, revision: snapshot.revision }, assertActive);
    assertActive();
    return saved ? 'cached' : 'unavailable';
  } catch {
    return dispatch.isCurrent() ? 'unavailable' : 'retired';
  }
}
