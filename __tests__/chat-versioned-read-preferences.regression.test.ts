import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchReadPreferenceSnapshot } from '../lib/chat/read-state/fetch-read-preference-snapshot.ts';
import { fetchReadPreferenceConfirmation } from '../lib/chat/read-state/fetch-read-preference-confirmation.ts';
import { submitGuardedOfflineRead } from '../lib/chat/read-state/guarded-offline-read.ts';
import { setReadPreference } from '../lib/chat/read-state/set-read-preference.ts';
import { startReadPreferenceReplay } from '../lib/chat/read-state/read-preference-replay.ts';
import type { ChatOutboxDispatch } from '../lib/chat/outbox/chat-outbox-dispatch.ts';

const generation = { generationId: 'generation', targetId: 'target' };
const ticket = { localChangeEpoch: 3 };

function fixture(result: (name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>) {
  let current = true;
  const calls: { name: string; args: unknown }[] = [];
  const dispatch = {
    ownerUserId: 'owner', isCurrent: () => current,
    client: { rpc: async (name: string, args: unknown) => { calls.push({ name, args }); return result(name, args); } },
  } as unknown as ChatOutboxDispatch;
  return { dispatch, calls, retire: () => { current = false; } };
}

test('snapshot fetch refuses unsupported backends and never invents an enabled preference', async () => {
  const api = fixture(async () => ({ data: null, error: { code: 'PGRST202' } }));
  let writes = 0;
  const repo = {
    beginReadPreferenceSnapshotFetch: async () => ticket,
    saveReadPreferenceSnapshot: async () => { writes++; return true; },
  };
  assert.equal(await fetchReadPreferenceSnapshot(api.dispatch, generation, repo), 'unavailable');
  assert.equal(writes, 0);
  assert.deepEqual(api.calls.map(({ name }) => name), ['rpc_get_chat_read_preference_snapshot']);
});

test('a pending local preference change prevents fetching a snapshot', async () => {
  const api = fixture(async () => ({ data: { enabled: true, revision: '7' }, error: null }));
  const repo = { beginReadPreferenceSnapshotFetch: async () => null, saveReadPreferenceSnapshot: async () => true };
  assert.equal(await fetchReadPreferenceSnapshot(api.dispatch, generation, repo), 'unavailable');
  assert.equal(api.calls.length, 0);
});

test('a response after logout is not cached', async () => {
  let release!: (value: { data: unknown; error: unknown }) => void;
  const pending = new Promise<{ data: unknown; error: unknown }>((resolve) => { release = resolve; });
  const api = fixture(() => pending);
  let writes = 0;
  const repo = { beginReadPreferenceSnapshotFetch: async () => ticket,
    saveReadPreferenceSnapshot: async () => { writes++; return true; } };
  const result = fetchReadPreferenceSnapshot(api.dispatch, generation, repo);
  await new Promise((resolve) => setImmediate(resolve));
  api.retire();
  release({ data: { enabled: true, revision: '7' }, error: null });
  assert.equal(await result, 'retired');
  assert.equal(writes, 0);
});

test('a stalled snapshot releases its request latch and a late response cannot be cached', async () => {
  let release!: (value: { data: unknown; error: unknown }) => void;
  const api = fixture(() => new Promise((resolve) => { release = resolve; }));
  let writes = 0;
  const repo = { beginReadPreferenceSnapshotFetch: async () => ticket,
    saveReadPreferenceSnapshot: async () => { writes++; return true; } };
  assert.equal(await fetchReadPreferenceSnapshot(api.dispatch, generation, repo, 20), 'unavailable');
  release({ data: { enabled: true, revision: '7' }, error: null });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes, 0);
});

test('confirmation refresh is read-only and rejects a response after scope retirement', async () => {
  let release!: (value: { data: unknown; error: unknown }) => void;
  const api = fixture(() => new Promise((resolve) => { release = resolve; }));
  let saves = 0;
  const repo = { beginReadPreferenceConfirmationFetch: async () => ticket,
    saveReadPreferenceConfirmationSnapshot: async () => { saves++; return true; } };
  const refresh = fetchReadPreferenceConfirmation(api.dispatch, generation, repo);
  await new Promise((resolve) => setImmediate(resolve));
  api.retire(); release({ data: { enabled: false, revision: '7' }, error: null });
  assert.deepEqual(await refresh, { kind: 'retired' });
  assert.equal(saves, 0);
  assert.deepEqual(api.calls.map(({ name }) => name), ['rpc_get_chat_read_preference_snapshot']);
});

test('a timed-out confirmation refresh cannot save a late response', async () => {
  let release!: (value: { data: unknown; error: unknown }) => void;
  const api = fixture(() => new Promise((resolve) => { release = resolve; }));
  let saves = 0;
  const repo = { beginReadPreferenceConfirmationFetch: async () => ticket,
    saveReadPreferenceConfirmationSnapshot: async () => { saves++; return true; } };
  assert.deepEqual(await fetchReadPreferenceConfirmation(api.dispatch, generation, repo, 20), { kind: 'unavailable' });
  release({ data: { enabled: false, revision: '7' }, error: null });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(saves, 0);
});

test('an older zero-count guarded response is uncertain and does not infer public Read', async () => {
  const api = fixture(async () => ({ data: { kind: 'submitted', changed: 0 }, error: null }));
  const result = await submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', {
    getGuardedReadObservationRevision: async () => '7',
  });
  assert.equal(result, 'uncertain');
  assert.deepEqual(api.calls, [{ name: 'rpc_ack_chat_read_if_preference_unchanged', args: {
    p_peer_user_id: 'peer', p_message_ids: ['message'], p_expected_revision: '7',
    p_expected_generation: 'generation', p_expected_target: 'target',
  } }]);
});

test('unknown or legacy outcomes never fall back to the older read RPC', async () => {
  const api = fixture(async () => ({ data: null, error: { code: 'PGRST202' } }));
  assert.equal(await submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', {
    getGuardedReadObservationRevision: async () => null,
  }), 'deferred');
  assert.equal(api.calls.length, 0);
  assert.equal(await submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', {
    getGuardedReadObservationRevision: async () => '7',
  }), 'unavailable');
  assert.deepEqual(api.calls.map(({ name }) => name), ['rpc_ack_chat_read_if_preference_unchanged']);
});

test('explicit already-confirmed, suppressed, ineligible and uncertain outcomes stay distinct', async () => {
  for (const [payload, expected] of [
    [{ kind: 'already_confirmed', changed: 0 }, 'already_confirmed'],
    [{ kind: 'privacy_suppressed' }, 'privacy_suppressed'],
    [{ kind: 'withheld' }, 'withheld'],
    [{ kind: 'ineligible' }, 'ineligible'],
    [{ kind: 'uncertain' }, 'uncertain'],
    [{ kind: 'submitted', changed: 1 }, 'submitted'],
    [{ kind: 'already_confirmed', changed: 1 }, 'unavailable'],
  ] as const) {
    const api = fixture(async () => ({ data: payload, error: null }));
    assert.equal(await submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', {
      getGuardedReadObservationRevision: async () => '7',
    }), expected);
  }
});

test('a server generation mismatch stays withheld without fallback or read evidence', async () => {
  const api = fixture(async () => ({ data: { kind: 'withheld' }, error: null }));
  const result = await submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', {
    getGuardedReadObservationRevision: async () => '7',
  });
  assert.equal(result, 'withheld');
  assert.equal(api.calls.length, 1);
  assert.deepEqual(api.calls[0].args, {
    p_peer_user_id: 'peer', p_message_ids: ['message'], p_expected_revision: '7',
    p_expected_generation: 'generation', p_expected_target: 'target',
  });
});

test('preference change is durably fenced before RPC and holds the shared owner lock', async () => {
  let release!: (value: { data: unknown; error: unknown }) => void;
  const pending = new Promise<{ data: unknown; error: unknown }>((resolve) => { release = resolve; });
  const api = fixture((name) => name === 'rpc_get_chat_read_preference_snapshot'
    ? Promise.resolve({ data: { enabled: true, revision: '7' }, error: null }) : pending);
  let fence = false;
  const setting = setReadPreference(api.dispatch, generation, false, {
    beginLocalReadPreferenceChange: async () => { fence = true; return ticket; },
    getPendingLocalReadPreferenceChange: async () => ({ ...ticket, enabled: false, optInBaseRevision: null }),
    finishLocalReadPreferenceChange: async () => true,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fence, true);
  let inspected = false;
  const send = submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', {
    getGuardedReadObservationRevision: async () => { inspected = true; return fence ? null : '7'; },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(inspected, false, 'guarded send waits behind the pending preference change');
  release({ data: { kind: 'applied', enabled: false, revision: '8' }, error: null });
  assert.equal(await setting, 'updated');
  assert.equal(await send, 'deferred');
  assert.deepEqual(api.calls.map(({ name }) => name), ['rpc_get_chat_read_preference_snapshot', 'rpc_set_chat_read_preference_if_revision']);
});

test('ambiguous preference change keeps its persistent fence pending', async () => {
  const api = fixture(async () => ({ data: null, error: { code: '08006' } }));
  let finished = false;
  assert.equal(await setReadPreference(api.dispatch, generation, false, {
    beginLocalReadPreferenceChange: async () => ticket,
    getPendingLocalReadPreferenceChange: async () => ({ ...ticket, enabled: false, optInBaseRevision: null }),
    finishLocalReadPreferenceChange: async () => { finished = true; return true; },
  }), 'pending');
  assert.equal(finished, false);
});

test('a failed local fence does not claim a preference change is pending', async () => {
  const api = fixture(async () => ({ data: null, error: null }));
  const result = await setReadPreference(api.dispatch, generation, false, {
    beginLocalReadPreferenceChange: async () => { throw new Error('sqlite unavailable'); },
    getPendingLocalReadPreferenceChange: async () => null,
    finishLocalReadPreferenceChange: async () => false,
  });
  assert.equal(result, 'unavailable');
  assert.equal(api.calls.length, 0);
});

test('opt-in CAS conflict is blocked without retrying against a newer revision', async () => {
  const api = fixture(async (name) => name === 'rpc_get_chat_read_preference_snapshot'
    ? { data: { enabled: false, revision: '7' }, error: null }
    : { data: { kind: 'conflict' }, error: null });
  let cleared = false;
  const result = await setReadPreference(api.dispatch, generation, true, {
    beginLocalReadPreferenceChange: async () => ticket,
    getPendingLocalReadPreferenceChange: async () => ({ ...ticket, enabled: true, optInBaseRevision: '7' }),
    finishLocalReadPreferenceChange: async () => { cleared = true; return true; },
  }, 20, '7');
  assert.equal(result, 'blocked');
  assert.equal(cleared, false);
  assert.deepEqual(api.calls.map(({ name }) => name), ['rpc_get_chat_read_preference_snapshot', 'rpc_set_chat_read_preference_if_revision']);
});

test('a late timed-out setter cannot overwrite a newer successful change', async () => {
  let revision = 7;
  let enabled = true;
  let pendingFence = false;
  let epoch = 0;
  let desired = false;
  let delayed!: () => void;
  let writes = 0;
  const api = fixture((name, args) => {
    if (name === 'rpc_get_chat_read_preference_snapshot') return Promise.resolve({ data: { enabled, revision: String(revision) }, error: null });
    const request = args as { p_enabled: boolean; p_expected_revision: string };
    const apply = () => {
      if (request.p_expected_revision !== String(revision)) return { data: { kind: 'conflict' }, error: null };
      enabled = request.p_enabled; revision++;
      return { data: { kind: 'applied', enabled, revision: String(revision) }, error: null };
    };
    if (++writes === 1) return new Promise((resolve) => { delayed = () => resolve(apply()); });
    return Promise.resolve(apply());
  });
  const repository = {
    beginLocalReadPreferenceChange: async (_owner: string, _generation: unknown, _active: unknown, value: boolean) => { pendingFence = true; desired = value; return { localChangeEpoch: ++epoch }; },
    getPendingLocalReadPreferenceChange: async () => pendingFence ? { localChangeEpoch: epoch, enabled: desired, optInBaseRevision: desired ? '7' : null } : null,
    finishLocalReadPreferenceChange: async (_owner: string, _generation: unknown, value: { localChangeEpoch: number }) => {
      if (value.localChangeEpoch !== epoch) return false;
      pendingFence = false; return true;
    },
  };
  assert.equal(await setReadPreference(api.dispatch, generation, false, repository, 20), 'pending');
  assert.equal(pendingFence, true, 'timeout retains the durable fence');
  // A new owner session can supply the same repository state after restart.
  assert.equal(await setReadPreference(api.dispatch, generation, true, repository, 20), 'updated');
  assert.equal(pendingFence, false);
  delayed(); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(enabled, true);
  assert.equal(revision, 8);
});

test('definitive server rejection retains the fence and a later CAS can resolve it', async () => {
  let reject = true;
  let pendingFence = false;
  const api = fixture(async (name) => name === 'rpc_get_chat_read_preference_snapshot'
    ? { data: { enabled: true, revision: '7' }, error: null }
    : reject ? { data: null, error: { code: '42501' } }
      : { data: { kind: 'applied', enabled: false, revision: '8' }, error: null });
  const repository = {
    beginLocalReadPreferenceChange: async () => { pendingFence = true; return ticket; },
    getPendingLocalReadPreferenceChange: async () => pendingFence ? { ...ticket, enabled: false, optInBaseRevision: null } : null,
    finishLocalReadPreferenceChange: async () => { pendingFence = false; return true; },
  };
  assert.equal(await setReadPreference(api.dispatch, generation, false, repository, 20), 'blocked');
  assert.equal(pendingFence, true);
  reject = false;
  assert.equal(await setReadPreference(api.dispatch, generation, false, repository, 20), 'updated');
  assert.equal(pendingFence, false);
});

test('a setter committed before a lost response is reconciled by a later CAS', async () => {
  let revision = 7;
  let enabled = true;
  let calls = 0;
  let pendingFence = false;
  let desired = false;
  const api = fixture((name, args) => {
    if (name === 'rpc_get_chat_read_preference_snapshot') return Promise.resolve({ data: { enabled, revision: String(revision) }, error: null });
    const request = args as { p_enabled: boolean; p_expected_revision: string };
    assert.equal(request.p_expected_revision, String(revision));
    enabled = request.p_enabled; revision++;
    if (++calls === 1) return new Promise(() => {}); // server committed; reply was lost
    return Promise.resolve({ data: { kind: 'applied', enabled, revision: String(revision) }, error: null });
  });
  const repository = {
    beginLocalReadPreferenceChange: async (_owner: string, _generation: unknown, _active: unknown, value: boolean) => { pendingFence = true; desired = value; return ticket; },
    getPendingLocalReadPreferenceChange: async () => pendingFence ? { ...ticket, enabled: desired, optInBaseRevision: desired ? '8' : null } : null,
    finishLocalReadPreferenceChange: async () => { pendingFence = false; return true; },
  };
  assert.equal(await setReadPreference(api.dispatch, generation, false, repository, 20), 'pending');
  assert.equal(enabled, false);
  assert.equal(pendingFence, true);
  assert.equal(await setReadPreference(api.dispatch, generation, true, repository, 20), 'updated');
  assert.equal(enabled, true);
  assert.equal(revision, 9);
  assert.equal(pendingFence, false);
});

test('a stalled preference request releases the lock but leaves public work fenced', async () => {
  let fenced = false;
  const api = fixture(() => new Promise(() => {}));
  const setting = setReadPreference(api.dispatch, generation, false, {
    beginLocalReadPreferenceChange: async () => { fenced = true; return ticket; },
    getPendingLocalReadPreferenceChange: async () => fenced ? { ...ticket, enabled: false, optInBaseRevision: null } : null,
    finishLocalReadPreferenceChange: async () => { fenced = false; return true; },
  }, 20);
  await new Promise((resolve) => setImmediate(resolve));
  const read = submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', {
    getGuardedReadObservationRevision: async () => fenced ? null : '7',
  }, 20);
  assert.equal(await setting, 'pending');
  assert.equal(await read, 'deferred');
  assert.equal(api.calls.length, 1, 'the pending fence prevented a public-read request');
});

test('a newer local preference intent supersedes an older in-flight snapshot', async () => {
  let release!: (value: { data: unknown; error: unknown }) => void;
  const firstSnapshot = new Promise<{ data: unknown; error: unknown }>((resolve) => { release = resolve; });
  let fetches = 0;
  let epoch = 0;
  let desired = false;
  const api = fixture((name, args) => {
    if (name === 'rpc_get_chat_read_preference_snapshot') return ++fetches === 1 ? firstSnapshot
      : Promise.resolve({ data: { enabled: true, revision: '7' }, error: null });
    assert.equal((args as { p_enabled: boolean }).p_enabled, true);
    return Promise.resolve({ data: { kind: 'applied', enabled: true, revision: '8' }, error: null });
  });
  const repository = {
    beginLocalReadPreferenceChange: async (_owner: string, _generation: unknown, _active: unknown, value: boolean) => {
      desired = value; return { localChangeEpoch: ++epoch };
    },
    getPendingLocalReadPreferenceChange: async () => ({ localChangeEpoch: epoch, enabled: desired, optInBaseRevision: desired ? '7' : null }),
    finishLocalReadPreferenceChange: async (_owner: string, _generation: unknown, value: { localChangeEpoch: number }) => value.localChangeEpoch === epoch,
  };
  const old = setReadPreference(api.dispatch, generation, false, repository, 2000);
  await new Promise((resolve) => setImmediate(resolve));
  const latest = setReadPreference(api.dispatch, generation, true, repository, 2000);
  await new Promise((resolve) => setImmediate(resolve));
  release({ data: { enabled: true, revision: '7' }, error: null });
  assert.equal(await old, 'pending');
  assert.equal(await latest, 'updated');
  assert.equal(api.calls.filter(({ name }) => name === 'rpc_set_chat_read_preference_if_revision').length, 1);
});

test('a reconnect wake during retirement starts a new preference replay epoch', async () => {
  let release!: () => void;
  let calls = 0;
  let updated = false;
  const api = fixture(async () => ({ data: null, error: null }));
  const worker = startReadPreferenceReplay({ owner: 'owner', isActive: () => true, begin: () => api.dispatch,
    generation: async () => ({ phase: 'NORMAL', active: generation, observed: generation } as never),
    reconcile: async () => {
      if (++calls === 1) { await new Promise<void>((resolve) => { release = resolve; }); return 'retired'; }
      return 'updated';
    }, onUpdated: () => { updated = true; },
  });
  worker.wake();
  for (let i = 0; i < 60 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(release);
  worker.suspend(); worker.wake(); release();
  for (let i = 0; i < 60 && !updated; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  worker.stop();
  assert.equal(updated, true);
  assert.equal(calls, 2);
});

test('preference replay retries a temporarily unavailable dispatch and generation without submitting early', async () => {
  let begins = 0;
  let generations = 0;
  let reconciles = 0;
  let updated = false;
  const api = fixture(async () => ({ data: null, error: null }));
  const worker = startReadPreferenceReplay({ owner: 'owner', isActive: () => true,
    begin: () => ++begins === 1 ? null : api.dispatch,
    generation: async () => ++generations === 1
      ? ({ phase: 'NORMAL', active: generation, observed: null } as never)
      : ({ phase: 'NORMAL', active: generation, observed: generation } as never),
    reconcile: async () => { reconciles++; return 'updated'; },
    onUpdated: () => { updated = true; },
  });
  try {
    worker.wake();
    for (let i = 0; i < 450 && !updated; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(updated, true);
    assert.equal(begins, 3);
    assert.equal(generations, 2);
    assert.equal(reconciles, 1, 'only a verified generation can reconcile');
  } finally { worker.stop(); }
});

test('replacement preference workers wait for the old generation read and fetch fresh evidence', async () => {
  let release!: (state: never) => void;
  let reads = 0;
  let oldReconciles = 0;
  let newReconciles = 0;
  const api = fixture(async () => ({ data: null, error: null }));
  const readGeneration = async () => {
    reads++;
    if (reads === 1) return await new Promise<never>((resolve) => { release = resolve; });
    return { phase: 'NORMAL', active: generation, observed: generation } as never;
  };
  const create = (old: boolean) => startReadPreferenceReplay({ owner: 'owner', isActive: () => true,
    begin: () => api.dispatch, generation: readGeneration,
    reconcile: async () => { if (old) oldReconciles++; else newReconciles++; return 'updated'; }, onUpdated: () => {},
  });
  const first = create(true);
  first.wake();
  for (let i = 0; i < 60 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(release);
  let latest = create(false);
  try {
    latest.wake();
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal(reads, 1);
    for (let i = 0; i < 3; i++) {
      latest = create(false);
      latest.wake();
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(reads, 1, 'replacements must not enqueue more SQLite reads');
    release({ phase: 'NORMAL', active: generation, observed: generation } as never);
    for (let i = 0; i < 100 && !newReconciles; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(oldReconciles, 0, 'retired results cannot authorize old work');
    assert.equal(reads, 2, 'the replacement performs its own fresh generation read');
    assert.equal(newReconciles, 1);
  } finally { first.stop(); latest.stop(); }
});

test('A to B to A session changes wait for a rejected old read and then obtain fresh evidence', async () => {
  let rejectOld!: (reason: Error) => void;
  let aReads = 0;
  let bReads = 0;
  let oldSubmissions = 0;
  let newSubmissions = 0;
  const oldA = fixture(async () => ({ data: null, error: null }));
  const newA = fixture(async () => ({ data: null, error: null }));
  const b = fixture(async () => ({ data: null, error: null }));
  const bDispatch = { ...b.dispatch, ownerUserId: 'other-owner' } as ChatOutboxDispatch;
  const validState = { phase: 'NORMAL', active: generation, observed: generation } as never;
  const initial = startReadPreferenceReplay({ owner: 'owner', isActive: () => true, begin: () => oldA.dispatch,
    generation: async () => { aReads++; return await new Promise<never>((_resolve, reject) => { rejectOld = reject; }); },
    reconcile: async () => { oldSubmissions++; return 'updated'; }, onUpdated: () => {},
  });
  initial.wake();
  for (let i = 0; i < 60 && !rejectOld; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(rejectOld);
  oldA.retire(); initial.stop();
  const other = startReadPreferenceReplay({ owner: 'other-owner', isActive: () => true, begin: () => bDispatch,
    generation: async () => { bReads++; return validState; }, reconcile: async () => 'idle', onUpdated: () => {},
  });
  other.wake();
  for (let i = 0; i < 60 && !bReads; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  other.stop(); b.retire();
  const replacement = startReadPreferenceReplay({ owner: 'owner', isActive: () => true, begin: () => newA.dispatch,
    generation: async () => { aReads++; return validState; },
    reconcile: async () => { newSubmissions++; return 'updated'; }, onUpdated: () => {},
  });
  try {
    replacement.wake();
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal(aReads, 1);
    assert.equal(bReads, 1);
    rejectOld(new Error('sqlite unavailable'));
    for (let i = 0; i < 100 && !newSubmissions; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(aReads, 2);
    assert.equal(oldSubmissions, 0);
    assert.equal(newSubmissions, 1);
  } finally { initial.stop(); other.stop(); replacement.stop(); }
});

test('A to B to A does not reuse a successful old session generation result', async () => {
  let release!: (state: never) => void;
  let reads = 0;
  const submitted: string[] = [];
  const a1 = fixture(async () => ({ data: null, error: null }));
  const a2 = fixture(async () => ({ data: null, error: null }));
  const b = fixture(async () => ({ data: null, error: null }));
  const bDispatch = { ...b.dispatch, ownerUserId: 'other-owner' } as ChatOutboxDispatch;
  const oldGeneration = { generationId: 'old-generation', targetId: 'old-target' };
  const first = startReadPreferenceReplay({ owner: 'owner', isActive: () => true, begin: () => a1.dispatch,
    generation: async () => { reads++; return await new Promise<never>((resolve) => { release = resolve; }); },
    reconcile: async (_dispatch, identity) => { submitted.push(identity.generationId); return 'updated'; }, onUpdated: () => {},
  });
  first.wake();
  for (let i = 0; i < 60 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(release);
  a1.retire(); first.stop();
  let bReads = 0;
  const other = startReadPreferenceReplay({ owner: 'other-owner', isActive: () => true, begin: () => bDispatch,
    generation: async () => { bReads++; return { phase: 'NORMAL', active: generation, observed: generation } as never; },
    reconcile: async () => 'idle', onUpdated: () => {},
  });
  other.wake();
  for (let i = 0; i < 60 && !bReads; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  other.stop(); b.retire();
  const replacement = startReadPreferenceReplay({ owner: 'owner', isActive: () => true, begin: () => a2.dispatch,
    generation: async () => { reads++; return { phase: 'NORMAL', active: generation, observed: generation } as never; },
    reconcile: async (_dispatch, identity) => { submitted.push(identity.generationId); return 'updated'; }, onUpdated: () => {},
  });
  try {
    replacement.wake();
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal(reads, 1);
    assert.equal(bReads, 1);
    release({ phase: 'NORMAL', active: oldGeneration, observed: oldGeneration } as never);
    for (let i = 0; i < 100 && !submitted.length; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(reads, 2);
    assert.deepEqual(submitted, [generation.generationId]);
  } finally { first.stop(); other.stop(); replacement.stop(); }
});

test('a suspended generation waiter wakes after foreground even if the old read settled in the background', async () => {
  let release!: (state: never) => void;
  let active = true;
  let reads = 0;
  let submitted = 0;
  const old = fixture(async () => ({ data: null, error: null }));
  const current = fixture(async () => ({ data: null, error: null }));
  const valid = { phase: 'NORMAL', active: generation, observed: generation } as never;
  const first = startReadPreferenceReplay({ owner: 'owner', isActive: () => active, begin: () => old.dispatch,
    generation: async () => { reads++; return await new Promise<never>((resolve) => { release = resolve; }); },
    reconcile: async () => { throw new Error('retired worker reconciled'); }, onUpdated: () => {},
  });
  first.wake();
  for (let i = 0; i < 60 && !release; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(release);
  old.retire();
  const replacement = startReadPreferenceReplay({ owner: 'owner', isActive: () => active, begin: () => current.dispatch,
    generation: async () => { reads++; return valid; },
    reconcile: async () => { submitted++; return 'updated'; }, onUpdated: () => {},
  });
  try {
    replacement.wake();
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal(reads, 1);
    active = false; replacement.suspend(); release(valid);
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal(reads, 1, 'settlement does not restart a suspended worker');
    assert.equal(submitted, 0);
    active = true; replacement.wake();
    for (let i = 0; i < 100 && !submitted; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(reads, 2);
    assert.equal(submitted, 1);
  } finally { first.stop(); replacement.stop(); }
});

test('a definitive preference rejection waits for a lifecycle wake instead of timer retries', async () => {
  let calls = 0;
  const api = fixture(async () => ({ data: null, error: null }));
  const worker = startReadPreferenceReplay({ owner: 'owner', isActive: () => true, begin: () => api.dispatch,
    generation: async () => ({ phase: 'NORMAL', active: generation, observed: generation } as never),
    reconcile: async () => { calls++; return 'blocked'; }, onUpdated: () => {},
  });
  worker.wake();
  for (let i = 0; i < 60 && calls < 1; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(calls, 1);
  worker.wake();
  for (let i = 0; i < 60 && calls < 2; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  worker.stop();
  assert.equal(calls, 2);
});

test('a hung receipt releases the owner lock; a late completion cannot settle the observation', async () => {
  let complete!: (value: { data: unknown; error: unknown }) => void;
  const hung = new Promise<{ data: unknown; error: unknown }>((resolve) => { complete = resolve; });
  let rpcCalls = 0;
  const api = fixture((name) => {
    rpcCalls++;
    if (name === 'rpc_ack_chat_read_if_preference_unchanged') return hung;
    if (name === 'rpc_get_chat_read_preference_snapshot') return Promise.resolve({ data: { enabled: true, revision: '7' }, error: null });
    return Promise.resolve({ data: { kind: 'applied', enabled: false, revision: '8' }, error: null });
  });
  let localFence = false;
  const repo = { getGuardedReadObservationRevision: async () => localFence ? null : '7' };
  const send = submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', repo, 20);
  await new Promise((resolve) => setImmediate(resolve));
  const setting = setReadPreference(api.dispatch, generation, false, {
    beginLocalReadPreferenceChange: async () => { localFence = true; return ticket; },
    getPendingLocalReadPreferenceChange: async () => localFence ? { ...ticket, enabled: false, optInBaseRevision: null } : null,
    finishLocalReadPreferenceChange: async () => true,
  });
  assert.equal(await send, 'uncertain'); // not a read confirmation
  assert.equal(await setting, 'updated');
  complete({ data: { kind: 'submitted', changed: 1 }, error: null });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(localFence, true);
  assert.equal(await submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', repo, 20), 'deferred');
  assert.equal(rpcCalls, 3);
});

test('a response is fenced if the generation or captured preference changed while it was in flight', async () => {
  let complete!: (value: { data: unknown; error: unknown }) => void;
  const api = fixture(() => new Promise((resolve) => { complete = resolve; }));
  let currentRevision: string | null = '7';
  const send = submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', {
    getGuardedReadObservationRevision: async () => currentRevision,
  }, 2000);
  await new Promise((resolve) => setImmediate(resolve));
  currentRevision = null;
  complete({ data: { kind: 'submitted', changed: 1 }, error: null });
  assert.equal(await send, 'deferred');
});

test('a retired session cannot accept a response even if the server already committed', async () => {
  let complete!: (value: { data: unknown; error: unknown }) => void;
  const api = fixture(() => new Promise((resolve) => { complete = resolve; }));
  const send = submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', {
    getGuardedReadObservationRevision: async () => '7',
  }, 2000);
  await new Promise((resolve) => setImmediate(resolve));
  api.retire();
  complete({ data: { kind: 'submitted', changed: 1 }, error: null });
  assert.equal(await send, 'retired');
});

test('a committed receipt with lost response is reconciled idempotently under the same revision', async () => {
  let attempts = 0;
  const api = fixture(() => {
    attempts++;
    return attempts === 1 ? new Promise(() => {})
      : Promise.resolve({ data: { kind: 'already_confirmed', changed: 0 }, error: null });
  });
  const repo = { getGuardedReadObservationRevision: async () => '7' };
  assert.equal(await submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', repo, 20), 'uncertain');
  assert.equal(await submitGuardedOfflineRead(api.dispatch, generation, 'peer', 'message', repo, 20), 'already_confirmed');
  assert.deepEqual(api.calls[0].args, api.calls[1].args, 'same identity and revision are retained on retry');
});

test('a transport abort is treated as uncertain rather than proof the server did not commit', async () => {
  let aborted = false;
  const dispatch = {
    ownerUserId: 'owner', recovered: null, isCurrent: () => true,
    client: { rpc: () => ({ abortSignal: (signal: AbortSignal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { aborted = true; reject(new Error('transport aborted')); });
    }) }) },
  } as unknown as ChatOutboxDispatch;
  assert.equal(await submitGuardedOfflineRead(dispatch, generation, 'peer', 'message', {
    getGuardedReadObservationRevision: async () => '7',
  }, 20), 'uncertain');
  assert.equal(aborted, true);
  await new Promise((resolve) => setImmediate(resolve));
});
