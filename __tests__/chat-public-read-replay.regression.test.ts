import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicReadReplay, startPublicReadReplay } from '../lib/chat/read-state/public-read-replay.ts';
import { submitGuardedOfflineRead } from '../lib/chat/read-state/guarded-offline-read.ts';
import type { ChatOutboxDispatch } from '../lib/chat/outbox/chat-outbox-dispatch.ts';

const generation = { generationId: 'g', targetId: 't' };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate: () => boolean) {
  for (let i = 0; i < 80 && !predicate(); i++) await sleep(25);
  assert.ok(predicate(), 'timed out waiting for worker');
}
async function untilSlow(predicate: () => boolean) {
  for (let i = 0; i < 160 && !predicate(); i++) await sleep(25);
  assert.ok(predicate(), 'timed out waiting for retry');
}
function fixture(outcomes: string[]) {
  let current = true;
  let active = true;
  let normal = true;
  let preference = true;
  let blocked = false;
  const row = { peerUserId: 'peer', messageId: 'message', attempts: 0, nextAttemptAt: 0 };
  let pending = true;
  const events: string[] = [];
  const deps = {
    owner: 'owner', isActive: () => active,
    begin: () => ({ ownerUserId: 'owner', isCurrent: () => current }),
    generation: async () => ({ phase: normal ? 'NORMAL' : 'GENERATION_MISMATCH', active: generation, observed: generation }),
    next: async () => pending && preference && !blocked ? { ...row } : null,
    submit: async (_dispatch: unknown, _generation: unknown, _peer: string, _message: string) => {
      events.push('send'); return outcomes.shift() ?? 'submitted';
    },
    settle: async (_owner: string, _peer: string, _message: string, _generation: unknown, _attempts: number, outcome: string, next: number, assertActive: () => void) => {
      assertActive();
      events.push(outcome);
      if (outcome === 'retry') { row.attempts++; row.nextAttemptAt = next; }
      else if (outcome === 'blocked') blocked = true;
      else pending = false;
      return true;
    },
    reconsider: async (_owner: string, _generation: unknown, assertActive: () => void) => { assertActive(); blocked = false; events.push('reconsider'); },
  };
  return { deps, events, row, setCurrent: (v: boolean) => { current = v; }, setActive: (v: boolean) => { active = v; },
    setNormal: (v: boolean) => { normal = v; }, setPreference: (v: boolean) => { preference = v; }, isPending: () => pending };
}

test('runtime release gate is disabled and makes no calls', async () => {
  const f = fixture(['submitted']);
  const w = startPublicReadReplay(f.deps as never);
  w.wake(true); await sleep(300); w.stop();
  assert.deepEqual(f.events, []);
});

test('offline work waits for active session; retry remains pending with a future deadline', async () => {
  const f = fixture(['retry']); f.setActive(false);
  const w = createPublicReadReplay(f.deps as never, true);
  w.wake(); await sleep(300); assert.deepEqual(f.events, []);
  f.setActive(true); w.wake(); await until(() => f.events.includes('retry'));
  assert.equal(f.isPending(), true); assert.ok(f.row.nextAttemptAt > Date.now());
  w.stop();
});

test('race-time deferred is delayed and opt-out does not spin', async () => {
  const f = fixture(['deferred']); const w = createPublicReadReplay(f.deps as never, true);
  w.wake(); await until(() => f.events.includes('send')); await sleep(400);
  assert.deepEqual(f.events, ['send', 'retry']); assert.equal(f.isPending(), true);
  f.setPreference(false); w.wake(); await sleep(350);
  assert.deepEqual(f.events, ['send', 'retry']); w.stop();
});

test('an uncertain server outcome remains pending for idempotent retry', async () => {
  const f = fixture(['uncertain']); const w = createPublicReadReplay(f.deps as never, true);
  w.wake(); await until(() => f.events.includes('retry'));
  assert.equal(f.isPending(), true);
  assert.ok(f.row.nextAttemptAt > Date.now());
  w.stop();
});

test('unsupported backend is blocked until an explicit lifecycle reconsideration', async () => {
  const f = fixture(['unavailable', 'submitted']); const w = createPublicReadReplay(f.deps as never, true);
  w.wake(); await until(() => f.events.includes('blocked')); await sleep(300);
  assert.deepEqual(f.events, ['send', 'blocked']);
  w.wake(true); await until(() => f.events.includes('submitted'));
  assert.deepEqual(f.events, ['send', 'blocked', 'reconsider', 'send', 'submitted']); w.stop();
});

test('generation mismatch blocks transmission and an old session cannot settle an in-flight response', async () => {
  const f = fixture([]); f.setNormal(false);
  let release: (() => void) | undefined;
  f.deps.submit = async () => { f.events.push('send'); await new Promise<void>((resolve) => { release = resolve; }); return 'submitted'; };
  const w = createPublicReadReplay(f.deps as never, true);
  w.wake(); await sleep(300); assert.deepEqual(f.events, []);
  f.setNormal(true); w.wake(); await until(() => Boolean(release));
  f.setCurrent(false); release!(); await sleep(300);
  assert.deepEqual(f.events, ['send']); assert.equal(f.isPending(), true); w.stop();
});

test('a deferred first row does not starve a second eligible observation', async () => {
  const f = fixture([]);
  const rows = [
    { peerUserId: 'p1', messageId: 'm1', attempts: 0, nextAttemptAt: 0 },
    { peerUserId: 'p2', messageId: 'm2', attempts: 0, nextAttemptAt: 0 },
  ];
  f.deps.next = async () => rows.slice().sort((a, b) => a.nextAttemptAt - b.nextAttemptAt)[0] ?? null;
  f.deps.submit = async (_dispatch: unknown, _generation: unknown, _peer: string, message: string) => {
    f.events.push(message); return message === 'm1' ? 'deferred' : 'submitted';
  };
  f.deps.settle = async (_owner: string, _peer: string, message: string, _generation: unknown,
    _attempts: number, outcome: string, next: number, assertActive: () => void) => {
    assertActive();
    const index = rows.findIndex((item) => item.messageId === message);
    if (outcome === 'retry') { rows[index].attempts++; rows[index].nextAttemptAt = next; }
    else rows.splice(index, 1);
    return true;
  };
  const w = createPublicReadReplay(f.deps as never, true);
  w.wake(); await until(() => f.events.includes('m2')); w.stop();
  assert.deepEqual(f.events, ['m1', 'm2']);
});

test('replacing a worker during a stalled receipt does not settle its late outcome', async () => {
  const f = fixture([]);
  let calls = 0;
  let finishOld!: (value: { data: unknown; error: unknown }) => void;
  const first = new Promise<{ data: unknown; error: unknown }>((resolve) => { finishOld = resolve; });
  const dispatch = { ownerUserId: 'owner', isCurrent: () => true,
    client: { rpc: () => ++calls === 1 ? first : Promise.resolve({ data: { kind: 'already_confirmed', changed: 0 }, error: null }) },
  } as unknown as ChatOutboxDispatch;
  f.deps.begin = () => dispatch;
  f.deps.submit = async () => submitGuardedOfflineRead(dispatch, generation, 'peer', 'message', {
    getGuardedReadObservationRevision: async () => '7',
  }, 30);
  const old = createPublicReadReplay(f.deps as never, true);
  old.wake(); await until(() => calls === 1);
  const replacement = createPublicReadReplay(f.deps as never, true);
  replacement.wake(); await until(() => f.events.includes('submitted'));
  finishOld({ data: { kind: 'submitted', changed: 1 }, error: null });
  await sleep(100); replacement.stop();
  assert.equal(calls, 2);
  assert.deepEqual(f.events, ['submitted']);
});

test('temporarily unavailable dispatch retries without a lifecycle wake', async () => {
  const f = fixture(['submitted']);
  const begin = f.deps.begin;
  let attempts = 0;
  f.deps.begin = (() => ++attempts === 1 ? null : begin()) as typeof begin;
  const worker = createPublicReadReplay(f.deps as never, true);
  try { worker.wake(); await untilSlow(() => f.events.includes('submitted')); assert.equal(attempts, 2); }
  finally { worker.stop(); }
});

test('unverified generation retries until normal without submitting early', async () => {
  const f = fixture(['submitted']);
  let reads = 0;
  f.deps.generation = async () => {
    reads++;
    return { phase: reads === 1 ? 'GENERATION_MISMATCH' : 'NORMAL', active: generation, observed: generation };
  };
  const worker = createPublicReadReplay(f.deps as never, true);
  try {
    worker.wake(); await untilSlow(() => f.events.includes('submitted'));
    assert.equal(reads, 2); assert.deepEqual(f.events, ['send', 'submitted']);
  } finally { worker.stop(); }
});

test('a retired dispatch is reacquired after asynchronous generation discovery', async () => {
  const f = fixture(['submitted']);
  let valid = true;
  let begins = 0;
  f.deps.begin = () => ({ ownerUserId: 'owner', isCurrent: ++begins === 1 ? () => valid : () => true });
  let release!: (value: Awaited<ReturnType<typeof f.deps.generation>>) => void;
  let reads = 0;
  f.deps.generation = async () => {
    if (++reads === 1) return await new Promise((resolve) => { release = resolve; });
    return { phase: 'NORMAL', active: generation, observed: generation };
  };
  const worker = createPublicReadReplay(f.deps as never, true);
  try {
    worker.wake(); await until(() => reads === 1); valid = false;
    release({ phase: 'NORMAL', active: generation, observed: generation });
    await untilSlow(() => f.events.includes('submitted'));
    assert.equal(begins, 2); assert.equal(reads, 2);
  } finally { worker.stop(); }
});

test('failed reconsideration is retried rather than losing the lifecycle wake', async () => {
  const f = fixture(['unavailable', 'submitted']);
  let reconsiderations = 0;
  const reconsider = f.deps.reconsider;
  f.deps.reconsider = async (...args) => {
    if (++reconsiderations === 1) throw new Error('temporary storage failure');
    return reconsider(...args);
  };
  const worker = createPublicReadReplay(f.deps as never, true);
  try {
    worker.wake(); await until(() => f.events.includes('blocked'));
    worker.wake(true); await untilSlow(() => f.events.includes('submitted'));
    assert.equal(reconsiderations, 2);
    assert.deepEqual(f.events, ['send', 'blocked', 'reconsider', 'send', 'submitted']);
  } finally { worker.stop(); }
});

test('suspension retires the dispatch even if the original owner stays current', async () => {
  const f = fixture([]);
  let release!: () => void;
  let waiting = false;
  f.deps.submit = async (dispatch: unknown) => {
    waiting = true; await new Promise<void>((resolve) => { release = resolve; });
    if (!(dispatch as { isCurrent: () => boolean }).isCurrent()) return 'retired';
    f.events.push('send'); return 'submitted';
  };
  const worker = createPublicReadReplay(f.deps as never, true);
  try {
    worker.wake(); await until(() => waiting); worker.suspend(); release(); await sleep(300);
    assert.deepEqual(f.events, []); assert.equal(f.isPending(), true);
  } finally { worker.stop(); }
});

test('suspending during guarded observation lookup prevents a later RPC', async () => {
  const f = fixture([]);
  let release!: (revision: string) => void;
  let lookupStarted = false;
  let calls = 0;
  const dispatch = { ownerUserId: 'owner', isCurrent: () => true,
    client: { rpc: () => { calls++; return Promise.resolve({ data: null, error: null }); } },
  } as unknown as ChatOutboxDispatch;
  f.deps.begin = () => dispatch;
  f.deps.submit = async (scoped) => submitGuardedOfflineRead(scoped as ChatOutboxDispatch, generation, 'peer', 'message', {
    getGuardedReadObservationRevision: async () => {
      lookupStarted = true;
      return await new Promise<string>((resolve) => { release = resolve; });
    },
  }, 30);
  const worker = createPublicReadReplay(f.deps as never, true);
  try {
    worker.wake(); await until(() => lookupStarted); worker.suspend(); release('7'); await sleep(300);
    assert.equal(calls, 0); assert.equal(f.isPending(), true);
  } finally { worker.stop(); }
});

test('replacement waits for an older generation read and fetches fresh evidence', async () => {
  const f = fixture(['submitted']);
  let release!: (value: Awaited<ReturnType<typeof f.deps.generation>>) => void;
  let reads = 0;
  f.deps.generation = async () => {
    reads++;
    if (reads === 1) return await new Promise((resolve) => { release = resolve; });
    return { phase: 'NORMAL', active: generation, observed: generation };
  };
  const old = createPublicReadReplay(f.deps as never, true);
  let replacement: ReturnType<typeof createPublicReadReplay> | undefined;
  try {
    old.wake(); await until(() => reads === 1);
    replacement = createPublicReadReplay(f.deps as never, true);
    replacement.wake(); await sleep(300); assert.equal(reads, 1);
    release({ phase: 'NORMAL', active: generation, observed: generation });
    await until(() => f.events.includes('submitted')); assert.equal(reads, 2);
  } finally { old.stop(); replacement?.stop(); }
});

test('blocked reconsideration survives suspension and a foreground wake', async () => {
  const f = fixture(['unavailable', 'submitted']);
  let release!: () => void;
  let calls = 0;
  const reconsider = f.deps.reconsider;
  f.deps.reconsider = async (...args) => {
    if (++calls === 1) await new Promise<void>((resolve) => { release = resolve; });
    return reconsider(...args);
  };
  const worker = createPublicReadReplay(f.deps as never, true);
  try {
    worker.wake(); await until(() => f.events.includes('blocked'));
    worker.wake(true); await until(() => calls === 1);
    worker.suspend(); worker.wake(true); release();
    await until(() => f.events.includes('submitted'));
    assert.equal(calls, 2);
    assert.deepEqual(f.events, ['send', 'blocked', 'reconsider', 'send', 'submitted']);
  } finally { worker.stop(); }
});

test('a replacement discards a rejected retired generation read and refetches', async () => {
  const f = fixture(['submitted']);
  let reject!: (error: Error) => void;
  let reads = 0;
  f.deps.generation = async () => {
    if (++reads === 1) return await new Promise((_resolve, rejectRead) => { reject = rejectRead; });
    return { phase: 'NORMAL', active: generation, observed: generation };
  };
  const old = createPublicReadReplay(f.deps as never, true);
  let replacement: ReturnType<typeof createPublicReadReplay> | undefined;
  try {
    old.wake(); await until(() => reads === 1);
    replacement = createPublicReadReplay(f.deps as never, true);
    replacement.wake(); await sleep(300); assert.equal(reads, 1);
    reject(new Error('retired read failed'));
    await until(() => f.events.includes('submitted')); assert.equal(reads, 2);
  } finally { old.stop(); replacement?.stop(); }
});
