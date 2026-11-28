import type { ChatGenerationIdentity, ChatMutationGenerationState } from '../local/chat-schema.ts';

type Row = { peerUserId: string; messageId: string; qualifiedAt: string };
type Dispatch = { ownerUserId: string; isCurrent: () => boolean };
type Dependencies<D extends Dispatch> = {
  owner: string;
  isActive: () => boolean;
  begin: () => D | null;
  generation: (owner: string) => Promise<ChatMutationGenerationState>;
  list: (owner: string, generation: ChatGenerationIdentity, after?: Row, limit?: number) => Promise<Row[]>;
  recordPrivateSeen: (dispatch: D, peer: string, message: string) => Promise<boolean>;
  confirm: (owner: string, peer: string, message: string, generation: ChatGenerationIdentity, assertActive: () => void) => Promise<boolean>;
  classify: (error: unknown) => 'retry' | 'rejected' | 'blocked';
  onConfirmed?: () => void;
};

type Worker = { wake: () => void; suspend: () => void; stop: () => void };
const activeWorkers = new Map<string, Worker>();
export const wakePrivateSeenReplay = (owner: string) => activeWorkers.get(owner)?.wake();

/** Replays only private seen; public read sharing remains a separate policy gate. */
export function startPrivateSeenReplay<D extends Dispatch>(deps: Dependencies<D>) {
  let stopped = false;
  let epoch = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let wakeRequested = false;
  let cursor: Row | undefined;
  let cursorGeneration: ChatGenerationIdentity | undefined;
  let transient = false;
  let failures = 0;
  let unknownInScan = false;
  let unknownRetries = 0;
  const retryDelay = () => Math.min(300_000,
    Math.round(1000 * 2 ** Math.min(failures, 8) * (1 + Math.random() * 0.2)));

  const enqueue = (delay: number) => {
    if (stopped || !deps.isActive() || timer || inFlight) return;
    timer = setTimeout(() => { timer = null; void step(); }, delay);
  };
  const wake = () => {
    if (stopped) return;
    unknownRetries = 0;
    if (inFlight) { wakeRequested = true; return; }
    if (timer) clearTimeout(timer);
    timer = null;
    cursor = undefined;
    enqueue(200);
  };
  async function step() {
    if (stopped || inFlight || !deps.isActive()) return;
    const dispatch = deps.begin();
    if (!dispatch || dispatch.ownerUserId !== deps.owner || !dispatch.isCurrent()) return;
    const startEpoch = epoch;
    const isCurrent = () => !stopped && startEpoch === epoch && deps.isActive() && dispatch.isCurrent();
    const assertActive = () => { if (!isCurrent()) throw new Error('chat_private_replay_scope_retired'); };
    inFlight = true;
    let nextDelay: number | null = null;
    try {
      const state = await deps.generation(deps.owner);
      assertActive();
      const generation = state.active;
      if (state.phase !== 'NORMAL' || !generation || !state.observed ||
        generation.generationId !== state.observed.generationId || generation.targetId !== state.observed.targetId) return;
      if (!cursorGeneration || cursorGeneration.generationId !== generation.generationId ||
        cursorGeneration.targetId !== generation.targetId) {
        cursor = undefined;
        cursorGeneration = generation;
      }
      const rows = await deps.list(deps.owner, generation, cursor, 1);
      assertActive();
      if (!rows.length) {
        cursor = undefined;
        if (wakeRequested) { wakeRequested = false; nextDelay = 200; }
        else if (transient) {
          transient = false;
          nextDelay = retryDelay();
        } else if (unknownInScan && unknownRetries < 2) {
          unknownInScan = false;
          unknownRetries += 1;
          nextDelay = 1000 * 2 ** unknownRetries;
        } else {
          unknownInScan = false;
          failures = 0;
        }
        return;
      }
      const row = rows[0];
      cursor = row;
      try {
        const confirmed = await deps.recordPrivateSeen(dispatch, row.peerUserId, row.messageId);
        assertActive();
        if (!confirmed) unknownInScan = true;
        if (confirmed && await deps.confirm(deps.owner, row.peerUserId, row.messageId, generation, assertActive)) {
          assertActive();
          deps.onConfirmed?.();
        }
        assertActive();
      } catch (error) {
        if (!isCurrent()) return;
        if (deps.classify(error) === 'retry') { transient = true; failures = Math.min(failures + 1, 8); }
      }
      nextDelay = 1000;
    } catch {
      if (isCurrent()) { transient = true; failures = Math.min(failures + 1, 8); cursor = undefined; nextDelay = retryDelay(); }
    } finally {
      inFlight = false;
      if (!stopped && wakeRequested && deps.isActive()) {
        wakeRequested = false;
        cursor = undefined;
        enqueue(200);
      } else if (nextDelay !== null && isCurrent()) enqueue(nextDelay);
    }
  }
  const worker: Worker = {
    wake,
    suspend() {
      epoch += 1;
      cursor = undefined;
      wakeRequested = false;
      unknownInScan = false;
      unknownRetries = 0;
      transient = false;
      failures = 0;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    stop() {
      stopped = true;
      epoch += 1;
      if (timer) clearTimeout(timer);
      timer = null;
      if (activeWorkers.get(deps.owner) === worker) activeWorkers.delete(deps.owner);
    },
  };
  activeWorkers.get(deps.owner)?.stop();
  activeWorkers.set(deps.owner, worker);
  return worker;
}
