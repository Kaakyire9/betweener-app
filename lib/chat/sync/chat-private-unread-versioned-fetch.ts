import { beginPrivateUnreadSnapshot, commitPrivateUnreadSnapshot } from '@/lib/chat/local/chat-private-unread-store';
import type { ChatGenerationIdentity } from '@/lib/chat/local/chat-schema';
import type { ChatOutboxDispatch } from '@/lib/chat/outbox/chat-outbox-dispatch';
import { parsePrivateUnreadSnapshot, type PrivateUnreadSnapshot } from './chat-private-unread-snapshot';

export type VersionedUnreadResult =
  | { kind: 'available'; snapshot: PrivateUnreadSnapshot }
  | { kind: 'unavailable' | 'stale' | 'retired' };

// PostgreSQL can abort a transaction during overlapping owner writes. These
// specific errors are safe to retry for this read-only snapshot RPC.
const retryableContention = (error: unknown) => {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
  return code === '40P01' || code === '40001' || code === '55P03';
};

/** A timed-out, late or local-racing reply cannot mutate unread state. */
export async function fetchVersionedPrivateUnread(
  dispatch: ChatOutboxDispatch,
  generation: ChatGenerationIdentity,
  peers: readonly string[],
  timeoutMs = 2500,
): Promise<VersionedUnreadResult> {
  if (dispatch.recovered || !dispatch.isCurrent()) return { kind: 'retired' };
  if (!peers.length || peers.length > 200 || new Set(peers).size !== peers.length ||
    !Number.isFinite(timeoutMs) || timeoutMs <= 0) return { kind: 'unavailable' };
  const assertActive = () => { if (!dispatch.isCurrent()) throw new Error('chat_unread_scope_retired'); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = Symbol('private-unread-timeout');
  let expired = false;
  try {
    const ticket = await beginPrivateUnreadSnapshot(dispatch.ownerUserId, generation, peers, assertActive);
    if (!ticket) return { kind: dispatch.isCurrent() ? 'unavailable' : 'retired' };
    const request = async () => {
      for (let attempt = 0; ; attempt += 1) {
        assertActive();
        if (expired) return timedOut;
        let response: { data: unknown; error: unknown };
        try {
          response = await dispatch.client.rpc('rpc_chat_private_unread_snapshot' as never, {
            p_peer_user_ids: [...ticket.peers], p_expected_generation: ticket.generation.generationId,
            p_expected_target: ticket.generation.targetId,
          } as never);
        } catch (error) {
          response = { data: null, error };
        }
        if (expired) return timedOut;
        assertActive();
        if (!response.error || !retryableContention(response.error) || attempt >= 2) return response;
        await new Promise<void>((resolve) => { setTimeout(resolve, attempt === 0 ? 40 : 120); });
      }
    };
    const response = await Promise.race([
      request(),
      new Promise<typeof timedOut>((resolve) => { timer = setTimeout(() => { expired = true; resolve(timedOut); }, timeoutMs); }),
    ]);
    assertActive();
    if (response === timedOut || response.error) return { kind: 'unavailable' };
    const snapshot = parsePrivateUnreadSnapshot(response.data, ticket.generation, ticket.peers);
    if (!snapshot) return { kind: 'unavailable' };
    const result = await commitPrivateUnreadSnapshot(ticket, snapshot, assertActive);
    assertActive();
    return result === 'accepted' ? { kind: 'available', snapshot } : { kind: 'stale' };
  } catch {
    return { kind: dispatch.isCurrent() ? 'unavailable' : 'retired' };
  } finally {
    expired = true;
    if (timer) clearTimeout(timer);
  }
}
