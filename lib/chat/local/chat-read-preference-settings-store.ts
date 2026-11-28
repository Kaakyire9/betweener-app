import type { ChatGenerationIdentity } from '@/lib/chat/local/chat-schema';
import type { PreferenceSettingsRow } from '@/lib/chat/read-state/read-preference-settings';
import { withSerializedChatDbTransaction } from '@/lib/storage/sqlite';

/** Read the view and its generation in one local database transaction. */
export async function readPreferenceSettingsRow(
  owner: string, generation: ChatGenerationIdentity, assertActive: () => void,
): Promise<PreferenceSettingsRow | null> {
  let result: PreferenceSettingsRow | null = null;
  await withSerializedChatDbTransaction(async (db) => {
    assertActive();
    const row = await db.getFirstAsync<{ epoch: number; pending: number; desired: number | null; enabled: number | null; revision: string | null }>(
      `select s.local_change_epoch as epoch, s.local_change_pending as pending, s.desired_enabled as desired, s.enabled, s.revision
       from chat_read_preference_snapshots s join chat_mutation_generation g on g.owner_user_id = s.owner_user_id
       where s.owner_user_id = ? and s.generation_id = ? and s.target_id = ? and g.phase = 'NORMAL'
         and g.active_generation_id = s.generation_id and g.observed_generation_id = s.generation_id
         and g.active_target_id = s.target_id and g.observed_target_id = s.target_id`,
      owner, generation.generationId, generation.targetId,
    );
    assertActive();
    if (row && Number.isSafeInteger(row.epoch) && row.epoch >= 0 && (row.pending === 0 || row.pending === 1) &&
      (row.desired === null || row.desired === 0 || row.desired === 1) &&
      (row.enabled === null || row.enabled === 0 || row.enabled === 1) &&
      (row.revision === null || /^(0|[1-9][0-9]{0,18})$/.test(row.revision))) {
      result = { localChangeEpoch: row.epoch, pending: row.pending === 1, desired: row.desired === null ? null : row.desired === 1,
        enabled: row.enabled === null ? null : row.enabled === 1, revision: row.revision };
    }
  }, { priority: 'user-blocking', label: 'read-preference-settings-row' });
  return result;
}
