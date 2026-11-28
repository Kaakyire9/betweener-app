import type { ChatGenerationIdentity, ChatMutationGenerationState } from '../local/chat-schema.ts';
import type { ChatReadPreferenceObservation } from '../local/chat-repository.ts';

type Repository = {
  getMutationGenerationState: (owner: string) => Promise<ChatMutationGenerationState>;
  getReadPreferenceObservationToken: (owner: string, generation: ChatGenerationIdentity,
    assertActive: () => void) => Promise<ChatReadPreferenceObservation | null>;
  recordQualifiedReadObservation: (
    owner: string, peer: string, message: string, generation: ChatGenerationIdentity, assertActive: () => void,
    observedOnline: boolean | null,
    preferenceAtDwellStart: ChatReadPreferenceObservation | null,
  ) => Promise<boolean>;
  getQualifiedReadObservationProvenance: (owner: string, peer: string, message: string,
    generation: ChatGenerationIdentity) => Promise<{ observedOnline: boolean | null } | null>;
};

/** Snapshot evidence must be captured before the visibility dwell starts. */
export async function captureReadPreferenceBeforeDwell(
  repository: Repository, owner: string, isSessionCurrent: () => boolean,
): Promise<ChatReadPreferenceObservation | null> {
  const assertActive = () => { if (!isSessionCurrent()) throw new Error('chat_read_observation_scope_retired'); };
  try {
    assertActive();
    const state = await repository.getMutationGenerationState(owner);
    assertActive();
    if (state.phase !== 'NORMAL' || !state.active || !state.observed ||
      state.active.generationId !== state.observed.generationId || state.active.targetId !== state.observed.targetId) return null;
    const token = await repository.getReadPreferenceObservationToken(owner, state.active, assertActive);
    assertActive();
    return token;
  } catch {
    return null;
  }
}

/** Called only after visibility dwell. This records an observation, not Read proof. */
export async function persistQualifiedReadObservation(
  repository: Repository,
  owner: string,
  peer: string,
  message: string,
  isSessionCurrent: () => boolean,
  observedOnline: boolean | null,
  preferenceAtDwellStart: ChatReadPreferenceObservation | null,
  onGeneration?: (generation: ChatGenerationIdentity) => void,
): Promise<'recorded' | 'unconfirmed' | 'retry' | 'retired'> {
  const assertActive = () => {
    if (!isSessionCurrent()) throw new Error('chat_read_observation_scope_retired');
  };
  try {
    assertActive();
    const state = await repository.getMutationGenerationState(owner);
    assertActive();
    if (state.phase !== 'NORMAL' || !state.active || !state.observed ||
      state.active.generationId !== state.observed.generationId || state.active.targetId !== state.observed.targetId) {
      return 'unconfirmed';
    }
    onGeneration?.(state.active);
    const inserted = await repository.recordQualifiedReadObservation(owner, peer, message, state.active,
      assertActive, observedOnline, preferenceAtDwellStart);
    assertActive();
    // A duplicate is usable only if the owner/generation-scoped observation
    // actually exists. Local storage failure must never become a network read.
    if (inserted) return 'recorded';
    const existing = await repository.getQualifiedReadObservationProvenance(owner, peer, message, state.active);
    assertActive();
    return existing ? 'recorded' : 'unconfirmed';
  } catch {
    return isSessionCurrent() ? 'retry' : 'retired';
  }
}
