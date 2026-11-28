export type PrivateUnreadResult =
  | { status: 'available'; rows: { peerId: string; unread: number }[] }
  | { status: 'unavailable'; reason: 'timeout' | 'request_error' | 'invalid_response' }
  | { status: 'outdated' | 'not_requested' };

/** A failed or late private count must never be interpreted as zero unread. */
export async function fetchPrivateUnreadCounts({
  peerIds,
  isCurrent,
  fetchRows,
  timeoutMs,
}: {
  peerIds: string[];
  isCurrent: () => boolean;
  fetchRows: () => PromiseLike<{ data: unknown; error: unknown }>;
  timeoutMs: number;
}): Promise<PrivateUnreadResult> {
  if (!isCurrent()) return { status: 'outdated' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = Symbol('timeout');
  try {
    const response = await Promise.race([
      Promise.resolve(fetchRows()),
      new Promise<typeof timeout>((resolve) => { timer = setTimeout(() => resolve(timeout), timeoutMs); }),
    ]);
    if (!isCurrent()) return { status: 'outdated' };
    if (response === timeout) return { status: 'unavailable', reason: 'timeout' };
    if (response.error) return { status: 'unavailable', reason: 'request_error' };
    if (!Array.isArray(response.data)) return { status: 'unavailable', reason: 'invalid_response' };

    const allowedPeers = new Set(peerIds);
    const seenPeers = new Set<string>();
    const rows: { peerId: string; unread: number }[] = [];
    for (const row of response.data) {
      if (!row || typeof row.peer_id !== 'string' || !allowedPeers.has(row.peer_id) || seenPeers.has(row.peer_id)) {
        return { status: 'unavailable', reason: 'invalid_response' };
      }
      const count = row.unread_count;
      if ((typeof count !== 'number' && typeof count !== 'string') ||
          (typeof count === 'string' && !/^\d+$/.test(count)) ||
          !Number.isSafeInteger(Number(count)) || Number(count) < 0) {
        return { status: 'unavailable', reason: 'invalid_response' };
      }
      seenPeers.add(row.peer_id);
      rows.push({ peerId: row.peer_id, unread: Number(count) });
    }
    // The RPC returns one row for every distinct requested peer. Treat a
    // truncated response as unavailable, not a mix of new and legacy counts.
    if (seenPeers.size !== allowedPeers.size) {
      return { status: 'unavailable', reason: 'invalid_response' };
    }
    return { status: 'available', rows };
  } catch {
    return isCurrent() ? { status: 'unavailable', reason: 'request_error' } : { status: 'outdated' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
