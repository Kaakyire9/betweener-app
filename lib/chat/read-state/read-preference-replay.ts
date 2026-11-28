import type { ChatGenerationIdentity, ChatMutationGenerationState } from '../local/chat-schema.ts';
import type { ChatOutboxDispatch } from '../outbox/chat-outbox-dispatch.ts';
import { subscribePendingReadPreference } from './set-read-preference.ts';

type Outcome = 'updated' | 'pending' | 'blocked' | 'retired' | 'idle';
type Deps = {
  owner: string;
  isActive: () => boolean;
  begin: () => ChatOutboxDispatch | null;
  generation: (owner: string) => Promise<ChatMutationGenerationState>;
  reconcile: (dispatch: ChatOutboxDispatch, generation: ChatGenerationIdentity) => Promise<Outcome>;
  onUpdated: () => void;
};
type Worker = { wake: () => void; suspend: () => void; stop: () => void };
const owners = new Map<string, Worker>();
type GenerationRead = { waiters: Set<() => void> };
// A stopped worker cannot cancel an in-flight SQLite operation. Keep its slot
// until it settles so replacements do not enqueue an unbounded series of reads.
const generationReads = new Map<string, GenerationRead>();

/** Replays the durable latest intent, never inventing one for old pending rows. */
export function startReadPreferenceReplay(deps: Deps): Worker {
  let stopped = false;
  let running = false;
  let epoch = 0;
  let wakeRequested = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waitingGeneration: GenerationRead | undefined;
  const schedule = (delay: number) => {
    if (stopped || !deps.isActive() || running || timer) return;
    timer = setTimeout(() => { timer = undefined; void run(); }, delay);
  };
  const wake = () => {
    if (stopped) return;
    if (running) { wakeRequested = true; return; }
    if (timer) clearTimeout(timer);
    timer = undefined;
    schedule(200);
  };
  const clearGenerationWaiter = () => {
    waitingGeneration?.waiters.delete(onGenerationSettled);
    waitingGeneration = undefined;
  };
  const onGenerationSettled = () => {
    waitingGeneration = undefined;
    wake();
  };
  async function run() {
    if (stopped || running || !deps.isActive()) return;
    const startEpoch = epoch;
    const workerCurrent = () => !stopped && epoch === startEpoch && deps.isActive();
    running = true;
    let retry = false;
    try {
      const dispatch = deps.begin();
      if (!dispatch || dispatch.ownerUserId !== deps.owner || !dispatch.isCurrent() || dispatch.recovered) {
        retry = true;
        return;
      }
      const current = () => workerCurrent() && dispatch.isCurrent();
      const scoped = Object.create(dispatch) as ChatOutboxDispatch;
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
      try {
        state = await deps.generation(deps.owner);
      } finally {
        if (generationReads.get(deps.owner) === read) generationReads.delete(deps.owner);
        for (const notify of read.waiters) notify();
        read.waiters.clear();
      }
      if (!current()) return;
      if (state.phase !== 'NORMAL' || !state.active || !state.observed ||
        state.active.generationId !== state.observed.generationId || state.active.targetId !== state.observed.targetId) {
        retry = true;
        return;
      }
      const result = await deps.reconcile(scoped, state.active);
      if (!current()) return;
      if (result === 'updated') { failures = 0; deps.onUpdated(); }
      else if (result === 'pending') retry = true;
      else failures = 0;
    } catch { if (workerCurrent()) retry = true; }
    finally {
      running = false;
      // A foreground/reconnect wake can arrive while a retired request is
      // still unwinding. Start a fresh epoch once that request releases.
      if (wakeRequested && !stopped && deps.isActive()) { wakeRequested = false; schedule(200); }
      else if (retry && workerCurrent()) {
        failures = Math.min(failures + 1, 8);
        schedule(Math.min(300_000, 1000 * 2 ** failures));
      }
    }
  }
  const unsubscribe = subscribePendingReadPreference(deps.owner, wake);
  const worker: Worker = {
    wake,
    suspend() { epoch++; wakeRequested = false; clearGenerationWaiter(); if (timer) clearTimeout(timer); timer = undefined; },
    stop() {
      stopped = true; epoch++; clearGenerationWaiter(); if (timer) clearTimeout(timer); timer = undefined; unsubscribe();
      if (owners.get(deps.owner) === worker) owners.delete(deps.owner);
    },
  };
  owners.get(deps.owner)?.stop();
  owners.set(deps.owner, worker);
  return worker;
}
