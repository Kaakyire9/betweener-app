import type { ChatGenerationIdentity, ChatMutationGenerationState } from '../local/chat-schema.ts';
import type { ChatOutboxDispatch } from '../outbox/chat-outbox-dispatch.ts';

export type PreferenceSettingsRow = {
  localChangeEpoch: number;
  pending: boolean;
  desired: boolean | null;
  enabled: boolean | null;
  revision: string | null;
};

export type PreferenceSettingsView =
  | { kind: 'unavailable' | 'retired' }
  | { kind: 'ready'; generation: ChatGenerationIdentity; row: PreferenceSettingsRow | null;
      /** A fresh, explicitly displayed server value. Cached values never authorize opt-in. */
      confirmation: { enabled: boolean; revision: string } | null };

type Dependencies = {
  generation: (owner: string) => Promise<ChatMutationGenerationState>;
  read: (owner: string, generation: ChatGenerationIdentity, assertActive: () => void) => Promise<PreferenceSettingsRow | null>;
  refresh: (dispatch: ChatOutboxDispatch, generation: ChatGenerationIdentity) => Promise<'cached' | 'unavailable' | 'retired'>;
  confirm: (dispatch: ChatOutboxDispatch, generation: ChatGenerationIdentity) => Promise<
    { kind: 'ready'; enabled: boolean; revision: string } | { kind: 'unavailable' | 'retired' }>;
};

/** Fetch a display snapshot without clearing any pending intent or submitting a change. */
export async function loadReadPreferenceSettings(dispatch: ChatOutboxDispatch, deps: Dependencies): Promise<PreferenceSettingsView> {
  if (dispatch.recovered || !dispatch.isCurrent()) return { kind: 'retired' };
  const assertActive = () => { if (!dispatch.isCurrent()) throw new Error('chat_preference_settings_scope_retired'); };
  try {
    const state = await deps.generation(dispatch.ownerUserId);
    assertActive();
    if (state.phase !== 'NORMAL' || !state.active || !state.observed ||
      state.active.generationId !== state.observed.generationId || state.active.targetId !== state.observed.targetId) {
      return { kind: 'unavailable' };
    }
    const generation = { ...state.active };
    let row = await deps.read(dispatch.ownerUserId, generation, assertActive);
    assertActive();
    let confirmation: { enabled: boolean; revision: string } | null = null;
    let confirmedEpoch: number | null = null;
    if (row?.pending && row.desired === true) {
      const epoch = row.localChangeEpoch;
      const result = await deps.confirm(dispatch, generation);
      assertActive();
      if (result.kind === 'ready') {
        confirmation = { enabled: result.enabled, revision: result.revision };
        confirmedEpoch = epoch;
      }
    } else if (!row?.pending) {
      const result = await deps.refresh(dispatch, generation);
      assertActive();
      if (result === 'cached') {
        row = await deps.read(dispatch.ownerUserId, generation, assertActive);
        assertActive();
        if (row && !row.pending && row.enabled !== null && row.revision !== null) {
          confirmation = { enabled: row.enabled, revision: row.revision };
          confirmedEpoch = row.localChangeEpoch;
        }
      }
    }
    row = await deps.read(dispatch.ownerUserId, generation, assertActive);
    assertActive();
    // A concurrent local preference edit invalidates this displayed confirmation.
    if (!row || row.localChangeEpoch !== confirmedEpoch || row.enabled !== confirmation?.enabled || row.revision !== confirmation?.revision ||
      (row.pending && row.desired !== true)) confirmation = null;
    return { kind: 'ready', generation, row, confirmation };
  } catch {
    return { kind: dispatch.isCurrent() ? 'unavailable' : 'retired' };
  }
}
