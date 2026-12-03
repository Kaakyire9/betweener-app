import type { ChatGenerationIdentity, ChatMutationGenerationState } from '../local/chat-schema.ts';

export function isChatPublicReadReplayEnabled(
  publicEnvironment = typeof process === 'undefined' ? undefined : process.env.EXPO_PUBLIC_ENVIRONMENT,
  configuredValue = typeof process === 'undefined' ? undefined : process.env.EXPO_PUBLIC_CHAT_PUBLIC_READ_REPLAY_ENABLED,
  publicBackendUrl = typeof process === 'undefined' ? undefined : process.env.EXPO_PUBLIC_SUPABASE_URL,
): boolean {
  if (configuredValue !== 'true' ||
    (publicEnvironment !== 'development' && publicEnvironment !== 'staging')) return false;

  try {
    const backend = new URL(publicBackendUrl ?? '');
    return backend.protocol === 'https:' && backend.host === 'xsgzxadwuxuziubglvps.supabase.co' &&
      backend.pathname === '/' && !backend.username && !backend.password && !backend.search && !backend.hash;
  } catch {
    return false;
  }
}

// Fail closed unless the explicit pilot switch, a non-production runtime and
// the exact staging backend all agree. This also keeps a manually launched
// staging Metro bundle from silently disabling the durable replay worker.
export const CHAT_PUBLIC_READ_REPLAY_ENABLED = isChatPublicReadReplayEnabled();

if (typeof __DEV__ !== 'undefined' && __DEV__) {
  console.info('[chat][public-read] replay-gate', {
    enabled: CHAT_PUBLIC_READ_REPLAY_ENABLED,
  });
}

type Dispatch = { ownerUserId: string; isCurrent: () => boolean };
type Row = { peerUserId: string; messageId: string; attempts: number; nextAttemptAt: number };
type Outcome = 'submitted' | 'already_confirmed' | 'privacy_suppressed' | 'withheld' | 'ineligible' | 'deferred' | 'unavailable' | 'retry' | 'uncertain' | 'retired';
type Terminal = 'submitted' | 'withheld' | 'ineligible' | 'blocked' | 'retry';
type Deps<D extends Dispatch> = {
  owner: string;
  isActive: () => boolean;
  begin: () => D | null;
  generation: (owner: string) => Promise<ChatMutationGenerationState>;
  next: (owner: string, generation: ChatGenerationIdentity) => Promise<Row | null>;
  submit: (dispatch: D, generation: ChatGenerationIdentity, peer: string, message: string) => Promise<Outcome>;
  settle: (owner: string, peer: string, message: string, generation: ChatGenerationIdentity,
    attempts: number, outcome: Terminal, nextAttemptAt: number, assertActive: () => void) => Promise<boolean>;
  reconsider: (owner: string, generation: ChatGenerationIdentity, assertActive: () => void) => Promise<void>;
};
type Worker = { wake: (reconsiderBlocked?: boolean) => void; suspend: () => void; stop: () => void };
const owners = new Map<string, Worker>();
type GenerationRead = { waiters: Set<() => void> };
// Retired workers cannot cancel native SQLite reads. Replacements wait for the
// old read to settle, then obtain fresh evidence for their own session.
const generationReads = new Map<string, GenerationRead>();
export const wakePublicReadReplay = (owner: string) => owners.get(owner)?.wake();

/** Exported only as a test seam; runtime entrypoint always uses the fixed gate. */
export function createPublicReadReplay<D extends Dispatch>(deps: Deps<D>, enabled: boolean): Worker {
  if (!enabled) return { wake() {}, suspend() {}, stop() {} };
  let stopped = false;
  let epoch = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let wakeRequested = false;
  let reconsiderRequested = false;
  let storageFailures = 0;
  let waitingGeneration: GenerationRead | undefined;
  const schedule = (delay: number) => {
    if (stopped || !deps.isActive() || timer || running) return;
    timer = setTimeout(() => { timer = null; void step(); }, Math.max(0, Math.min(delay, 300_000)));
  };
  const wake = (reconsiderBlocked = false) => {
    if (stopped) return;
    reconsiderRequested ||= reconsiderBlocked;
    if (running) { wakeRequested = true; return; }
    if (timer) clearTimeout(timer);
    timer = null;
    schedule(200);
  };
  const clearGenerationWaiter = () => {
    waitingGeneration?.waiters.delete(onGenerationSettled);
    waitingGeneration = undefined;
  };
  const onGenerationSettled = () => { waitingGeneration = undefined; wake(); };
  async function step() {
    if (stopped || running || !deps.isActive()) return;
    const startEpoch = epoch;
    const workerCurrent = () => !stopped && epoch === startEpoch && deps.isActive();
    running = true;
    let delay: number | null = null;
    let current = workerCurrent;
    try {
      const dispatch = deps.begin();
      if (!dispatch || dispatch.ownerUserId !== deps.owner || !dispatch.isCurrent()) {
        storageFailures = Math.min(storageFailures + 1, 8);
        delay = Math.min(300_000, 1000 * 2 ** storageFailures);
        return;
      }
      current = () => workerCurrent() && dispatch.isCurrent();
      const assertActive = () => { if (!current()) throw new Error('chat_public_replay_scope_retired'); };
      const scoped = Object.create(dispatch) as D;
      scoped.isCurrent = current;
      const previousRead = generationReads.get(deps.owner);
      if (previousRead) {
        clearGenerationWaiter();
        waitingGeneration = previousRead;
        previousRead.waiters.add(onGenerationSettled);
        return;
      }
      const read: GenerationRead = { waiters: new Set() };
      generationReads.set(deps.owner, read);
      let state: ChatMutationGenerationState;
      try { state = await deps.generation(deps.owner); }
      finally {
        if (generationReads.get(deps.owner) === read) generationReads.delete(deps.owner);
        for (const notify of read.waiters) notify();
        read.waiters.clear();
      }
      assertActive();
      const generation = state.active;
      if (state.phase !== 'NORMAL' || !generation || !state.observed ||
        generation.generationId !== state.observed.generationId || generation.targetId !== state.observed.targetId) {
        storageFailures = Math.min(storageFailures + 1, 8);
        delay = Math.min(300_000, 1000 * 2 ** storageFailures);
        return;
      }
      if (reconsiderRequested) {
        reconsiderRequested = false;
        try { await deps.reconsider(deps.owner, generation, assertActive); }
        catch (error) { if (current()) reconsiderRequested = true; throw error; }
        assertActive();
      }
      const row = await deps.next(deps.owner, generation);
      assertActive();
      if (!row) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.info('[chat][public-read] replay-state', { state: 'no-eligible-observation' });
        }
        return;
      }
      if (row.nextAttemptAt > Date.now()) { delay = row.nextAttemptAt - Date.now(); return; }
      const outcome = await deps.submit(scoped, generation, row.peerUserId, row.messageId);
      assertActive();
      // Defer the affected row to let other eligible observations progress.
      // The guarded helper rechecks preference and envelope before every send.
      if (outcome === 'retired') return;
      const stateOutcome: Terminal = outcome === 'unavailable' ? 'blocked'
        : outcome === 'deferred' || outcome === 'uncertain' ? 'retry'
        : outcome === 'privacy_suppressed' ? 'withheld'
        : outcome === 'already_confirmed' ? 'submitted' : outcome;
      const retryAt = stateOutcome === 'retry'
        ? Date.now() + Math.min(300_000, Math.round(1000 * 2 ** Math.min(row.attempts, 8) * (1 + Math.random() * 0.2))) : 0;
      await deps.settle(deps.owner, row.peerUserId, row.messageId, generation, row.attempts, stateOutcome, retryAt, assertActive);
      assertActive();
      storageFailures = 0;
      delay = 200;
    } catch {
      if (workerCurrent()) {
        storageFailures = Math.min(storageFailures + 1, 8);
        delay = Math.min(300_000, 1000 * 2 ** storageFailures);
      }
    } finally {
      running = false;
      if (wakeRequested && !stopped && deps.isActive()) { wakeRequested = false; schedule(200); }
      // A dispatch can retire while its worker remains active. Retry with a
      // new dispatch rather than letting the retired one suppress all progress.
      else if (delay !== null && workerCurrent()) schedule(delay);
    }
  }
  const worker: Worker = {
    wake,
    suspend() {
      epoch += 1;
      wakeRequested = false;
      reconsiderRequested = false;
      clearGenerationWaiter();
      if (timer) clearTimeout(timer);
      timer = null;
    },
    stop() {
      stopped = true;
      epoch += 1;
      clearGenerationWaiter();
      if (timer) clearTimeout(timer);
      timer = null;
      if (owners.get(deps.owner) === worker) owners.delete(deps.owner);
    },
  };
  owners.get(deps.owner)?.stop();
  owners.set(deps.owner, worker);
  return worker;
}

export const startPublicReadReplay = <D extends Dispatch>(deps: Deps<D>) =>
  createPublicReadReplay(deps, CHAT_PUBLIC_READ_REPLAY_ENABLED);
