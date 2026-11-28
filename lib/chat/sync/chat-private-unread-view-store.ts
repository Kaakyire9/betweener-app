import { compareUnreadRevisions, type PrivateUnreadSnapshot } from './chat-private-unread-snapshot.ts';

type View = Readonly<{ generationId: string | null; targetId: string | null; revision: string | null; counts: ReadonlyMap<string, number> }>;
const UNKNOWN: View = Object.freeze({ generationId: null, targetId: null, revision: null, counts: new Map<string, number>() });

/** An external-store snapshot lets React recheck the lease at the final commit. */
export class ChatPrivateUnreadViewStore {
  private value: View = UNKNOWN;
  private isCurrent: (() => boolean) | null = null;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = (): View => this.isCurrent && this.isCurrent() ? this.value : UNKNOWN;

  invalidate = () => {
    this.value = UNKNOWN;
    this.isCurrent = null;
    this.listeners.forEach((listener) => listener());
  };

  publish(snapshot: PrivateUnreadSnapshot, isCurrent: () => boolean) {
    if (!isCurrent()) return false;
    const previous = this.getSnapshot();
    // Revisions are only comparable within the same verified generation. A
    // missed invalidation must not merge counts from two generation lineages.
    if (previous.revision !== null && (previous.generationId !== snapshot.generationId || previous.targetId !== snapshot.targetId)) {
      this.invalidate();
      return false;
    }
    const order = previous.revision === null ? 1 : compareUnreadRevisions(snapshot.revision, previous.revision);
    if (order < 0) return false;
    if (order === 0 && snapshot.rows.some((row) => previous.counts.has(row.peerId) && previous.counts.get(row.peerId) !== row.unread)) {
      // Contradictory values at the same serialized revision cannot both be
      // authoritative; remove the badge until a fresh snapshot is available.
      this.invalidate();
      return false;
    }
    const counts = order > 0 ? new Map<string, number>() : new Map(previous.counts);
    for (const row of snapshot.rows) counts.set(row.peerId, row.unread);
    this.isCurrent = isCurrent;
    this.value = Object.freeze({ generationId: snapshot.generationId, targetId: snapshot.targetId, revision: snapshot.revision, counts });
    this.listeners.forEach((listener) => listener());
    return true;
  }
}
