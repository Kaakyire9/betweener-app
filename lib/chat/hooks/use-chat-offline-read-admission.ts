import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { getApplicationChatSession } from '@/lib/auth/application-chat-owner';
import { ChatRepository } from '@/lib/chat/local/chat-db';
import {
  doesChatOfflineReadLeaseMatchState,
  getChatOfflineOwnerBinding,
  getVerifiedOfflineChatIdentity,
  type ChatOfflineReadLease,
} from '@/lib/chat/offline/chat-offline-read-admission';

type Admission = Readonly<{ permitted: boolean; phase?: string }>;
const LEASE_RECHECK_MS = 10_000;

export function useChatOfflineReadAdmission(
  ownerUserId: string | null | undefined,
  admission: Admission,
) {
  const owner = getApplicationChatSession().owner;
  const readOwnerBinding = useCallback(
    () => ownerUserId ? getChatOfflineOwnerBinding(ownerUserId) : null,
    [ownerUserId],
  );
  const ownerBinding = useSyncExternalStore(owner.subscribe, readOwnerBinding, readOwnerBinding);
  const [lease, setLease] = useState<ChatOfflineReadLease | null>(null);

  useEffect(() => {
    let active = true;
    setLease(null);
    if (admission.permitted || !ownerUserId || !ownerBinding) return () => { active = false; };

    const validate = async (publish: boolean) => {
      const state = await ChatRepository.getMutationGenerationState(ownerUserId);
      if (!active) return;
      if (getChatOfflineOwnerBinding(ownerUserId) !== ownerBinding) {
        setLease(null);
        return;
      }
      const verified = getVerifiedOfflineChatIdentity(state);
      if (!verified) {
        setLease(null);
        return;
      }
      if (publish) {
        setLease(Object.freeze({
          ownerUserId,
          ownerBinding,
          identity: Object.freeze({ ...verified.identity }),
          phase: verified.phase,
        }));
      } else {
        setLease((currentLease) => currentLease && doesChatOfflineReadLeaseMatchState(currentLease, state)
          ? currentLease
          : null);
      }
    };
    void validate(true).catch(() => setLease(null));
    const timer = setInterval(() => {
      void validate(false).catch(() => setLease(null));
    }, LEASE_RECHECK_MS);

    return () => { active = false; clearInterval(timer); };
  }, [admission.permitted, admission.phase, ownerBinding, ownerUserId]);

  return { lease } as const;
}
