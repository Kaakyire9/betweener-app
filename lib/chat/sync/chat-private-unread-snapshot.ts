/** Private unread counts are only comparable within one verified server generation. */
export type PrivateUnreadSnapshot = {
  generationId: string;
  targetId: string;
  revision: string;
  rows: { peerId: string; unread: number }[];
};

const decimalRevision = /^(0|[1-9][0-9]{0,18})$/;
const maxRevision = '9223372036854775807';

/** Compare PostgreSQL bigint revisions without losing precision in JavaScript. */
export function compareUnreadRevisions(left: string, right: string): number {
  if (!isUnreadRevision(left) || !isUnreadRevision(right)) throw new Error('invalid_unread_revision');
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  return left === right ? 0 : left < right ? -1 : 1;
}

export function isUnreadRevision(value: unknown): value is string {
  return typeof value === 'string' && decimalRevision.test(value) &&
    (value.length < maxRevision.length || (value.length === maxRevision.length && value <= maxRevision));
}

/** Reject partial, cross-generation and duplicate responses; zero is a real count. */
export function parsePrivateUnreadSnapshot(
  data: unknown,
  generation: { generationId: string; targetId: string },
  peers: readonly string[],
): PrivateUnreadSnapshot | null {
  if (!data || typeof data !== 'object' || !generation.generationId || !generation.targetId) return null;
  const record = data as Record<string, unknown>;
  if (record.generationId !== generation.generationId || record.targetId !== generation.targetId ||
    !isUnreadRevision(record.revision) || !Array.isArray(record.rows)) return null;
  const expected = new Set(peers);
  if (expected.size !== peers.length || expected.has('') || record.rows.length !== expected.size) return null;
  const received = new Set<string>();
  const rows: PrivateUnreadSnapshot['rows'] = [];
  for (const item of record.rows) {
    if (!item || typeof item !== 'object') return null;
    const row = item as Record<string, unknown>;
    if (typeof row.peerId !== 'string' || !expected.has(row.peerId) || received.has(row.peerId) ||
      typeof row.unread !== 'number' || !Number.isSafeInteger(row.unread) || row.unread < 0) return null;
    received.add(row.peerId);
    rows.push({ peerId: row.peerId, unread: row.unread });
  }
  return { generationId: generation.generationId, targetId: generation.targetId, revision: record.revision, rows };
}
