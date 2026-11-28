import { useCallback, useSyncExternalStore } from 'react';

import {
  getChatGenerationAdmission,
  subscribeChatGenerationAdmission,
} from '@/lib/chat/sync/chat-generation-admission';

export function useChatRecoveryAdmission(ownerUserId: string | null | undefined) {
  const snapshot = useCallback(() => getChatGenerationAdmission(ownerUserId), [ownerUserId]);
  return useSyncExternalStore(subscribeChatGenerationAdmission, snapshot, snapshot);
}
