import assert from 'node:assert/strict';
import test from 'node:test';
import { loadReadPreferenceSettings, type PreferenceSettingsRow } from '../lib/chat/read-state/read-preference-settings.ts';
import type { ChatOutboxDispatch } from '../lib/chat/outbox/chat-outbox-dispatch.ts';

const generation = { generationId: 'g', targetId: 't' };
function fixture(initial: PreferenceSettingsRow | null) {
  let row = initial;
  let active = true;
  const calls: string[] = [];
  const dispatch = { ownerUserId: 'owner', isCurrent: () => active } as ChatOutboxDispatch;
  const deps = {
    generation: async () => ({ phase: 'NORMAL', active: generation, observed: generation } as never),
    read: async (_owner: string, _generation: typeof generation, assertActive: () => void) => {
      assertActive(); return row;
    },
    refresh: async () => { calls.push('refresh'); return 'cached' as const; },
    confirm: async () => { calls.push('confirm'); return { kind: 'ready' as const, enabled: false, revision: '9' }; },
  };
  return { dispatch, deps, calls, update: (next: PreferenceSettingsRow | null) => { row = next; },
    retire: () => { active = false; } };
}

test('a fresh snapshot is presented for explicit opt-in without making a change', async () => {
  const f = fixture({ localChangeEpoch: 2, pending: false, desired: null, enabled: false, revision: '7' });
  assert.deepEqual((await loadReadPreferenceSettings(f.dispatch, f.deps)), {
    kind: 'ready', generation, row: { localChangeEpoch: 2, pending: false, desired: null, enabled: false, revision: '7' },
    confirmation: { enabled: false, revision: '7' },
  });
  assert.deepEqual(f.calls, ['refresh']);
});

test('offline cached state cannot authorize opt-in', async () => {
  const f = fixture({ localChangeEpoch: 2, pending: false, desired: null, enabled: true, revision: '7' });
  f.deps.refresh = async () => 'unavailable' as never;
  const result = await loadReadPreferenceSettings(f.dispatch, f.deps);
  assert.equal(result.kind, 'ready');
  if (result.kind === 'ready') assert.equal(result.confirmation, null);
});

test('pending opt-out is never overwritten by a confirmation fetch', async () => {
  const f = fixture({ localChangeEpoch: 2, pending: true, desired: false, enabled: null, revision: null });
  const result = await loadReadPreferenceSettings(f.dispatch, f.deps);
  assert.equal(result.kind, 'ready');
  if (result.kind === 'ready') assert.equal(result.confirmation, null);
  assert.deepEqual(f.calls, []);
});

test('pending opt-in requires a fresh read and a separate explicit confirmation', async () => {
  const f = fixture({ localChangeEpoch: 2, pending: true, desired: true, enabled: false, revision: '9' });
  const result = await loadReadPreferenceSettings(f.dispatch, f.deps);
  assert.equal(result.kind, 'ready');
  if (result.kind === 'ready') assert.deepEqual(result.confirmation, { enabled: false, revision: '9' });
  assert.deepEqual(f.calls, ['confirm']);
});

test('a concurrently changed local intent invalidates the displayed server snapshot', async () => {
  const f = fixture({ localChangeEpoch: 2, pending: true, desired: true, enabled: false, revision: '9' });
  f.deps.confirm = async () => {
    f.update({ localChangeEpoch: 3, pending: true, desired: false, enabled: null, revision: null });
    return { kind: 'ready', enabled: false, revision: '9' };
  };
  const result = await loadReadPreferenceSettings(f.dispatch, f.deps);
  assert.equal(result.kind, 'ready');
  if (result.kind === 'ready') assert.equal(result.confirmation, null);
});

test('scope retirement during the fetch does not return settings', async () => {
  const f = fixture({ localChangeEpoch: 2, pending: false, desired: null, enabled: true, revision: '7' });
  f.deps.refresh = async () => { f.retire(); return 'cached'; };
  assert.deepEqual(await loadReadPreferenceSettings(f.dispatch, f.deps), { kind: 'retired' });
});
