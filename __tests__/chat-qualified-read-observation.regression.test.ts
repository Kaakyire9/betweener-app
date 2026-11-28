import assert from 'node:assert/strict';
import test from 'node:test';
import { captureReadPreferenceBeforeDwell, persistQualifiedReadObservation } from '../lib/chat/read-state/persist-qualified-read-observation.ts';

const generation = { generationId: 'generation', targetId: 'target' };
const state = { phase: 'NORMAL' as const, active: generation, observed: generation, cursor: '0:0', persisted: true };

test('qualified observations use exact owner, peer, message and current generation', async () => {
  const calls: unknown[][] = [];
  const repo = {
    getMutationGenerationState: async () => state,
    getReadPreferenceObservationToken: async () => null,
    getQualifiedReadObservationProvenance: async () => null,
    recordQualifiedReadObservation: async (...args: unknown[]) => {
      calls.push(args);
      (args[4] as () => void)();
      return true;
    },
  };
  assert.equal(await persistQualifiedReadObservation(repo, 'owner', 'peer', 'message', () => true, true, null), 'recorded');
  assert.deepEqual(calls[0].slice(0, 4), ['owner', 'peer', 'message', generation]);
});

test('ambiguous duplicates and non-normal generations do not claim persistence', async () => {
  let writes = 0;
  const repo = {
    getMutationGenerationState: async () => state,
    getReadPreferenceObservationToken: async () => null,
    getQualifiedReadObservationProvenance: async () => null,
    recordQualifiedReadObservation: async () => { writes++; return false; },
  };
  assert.equal(await persistQualifiedReadObservation(repo, 'owner', 'peer', 'message', () => true, false, null), 'unconfirmed');
  const recovered = { ...repo, getMutationGenerationState: async () => ({ ...state, phase: 'RECOVERED' as const }) };
  assert.equal(await persistQualifiedReadObservation(recovered, 'owner', 'peer', 'message', () => true, false, null), 'unconfirmed');
  assert.equal(writes, 1);
  const existing = { ...repo, getQualifiedReadObservationProvenance: async () => ({ observedOnline: false }) };
  assert.equal(await persistQualifiedReadObservation(existing, 'owner', 'peer', 'message', () => true, false, null), 'recorded',
    'an existing owner-scoped durable observation is safe to use');
});

test('a retired session during a write is fenced instead of reporting persistence', async () => {
  let current = true;
  const repo = {
    getMutationGenerationState: async () => state,
    getReadPreferenceObservationToken: async () => null,
    getQualifiedReadObservationProvenance: async () => null,
    recordQualifiedReadObservation: async (_o: string, _p: string, _m: string, _g: unknown, assertActive: () => void) => {
      current = false;
      assertActive();
      return true;
    },
  };
  assert.equal(await persistQualifiedReadObservation(repo, 'owner', 'peer', 'message', () => current, false, null), 'retired');
});

test('a local store failure remains retryable', async () => {
  const repo = {
    getMutationGenerationState: async () => { throw Error('database unavailable'); },
    getReadPreferenceObservationToken: async () => null,
    getQualifiedReadObservationProvenance: async () => null,
    recordQualifiedReadObservation: async () => true,
  };
  assert.equal(await persistQualifiedReadObservation(repo, 'owner', 'peer', 'message', () => true, false, null), 'retry');
});

test('pre-dwell snapshot capture refuses non-normal and retired sessions', async () => {
  const token = { ...generation, revision: '5', localChangeEpoch: 0 };
  const repo = { getMutationGenerationState: async () => state,
    getReadPreferenceObservationToken: async () => token, getQualifiedReadObservationProvenance: async () => null,
    recordQualifiedReadObservation: async () => true };
  assert.deepEqual(await captureReadPreferenceBeforeDwell(repo, 'owner', () => true), token);
  assert.equal(await captureReadPreferenceBeforeDwell(repo, 'owner', () => false), null);
  const recovered = { ...repo, getMutationGenerationState: async () => ({ ...state, phase: 'RECOVERED' as const }) };
  assert.equal(await captureReadPreferenceBeforeDwell(recovered, 'owner', () => true), null);
});
