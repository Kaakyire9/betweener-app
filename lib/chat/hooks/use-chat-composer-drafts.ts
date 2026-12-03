import { ChatComposerDraftRepository } from '@/lib/chat/local/chat-composer-draft-repository';
import type { ChatComposerDraftRow } from '@/lib/chat/local/chat-schema';
import { useEffect, useState } from 'react';

export const useChatComposerDrafts = (ownerUserId?: string | null) => {
  const [draftsByThread, setDraftsByThread] = useState<Record<string, ChatComposerDraftRow>>({});

  useEffect(() => {
    if (!ownerUserId) {
      setDraftsByThread({});
      return;
    }

    let cancelled = false;
    let revision = 0;
    const load = async () => {
      const activeRevision = ++revision;
      const rows = await ChatComposerDraftRepository.getAll(ownerUserId).catch((error) => {
        console.warn('[chat][draft] list load failed', error);
        return [];
      });
      if (cancelled || activeRevision !== revision) return;
      setDraftsByThread(Object.fromEntries(rows.map((row) => [row.thread_id, row])));
    };
    const unsubscribe = ChatComposerDraftRepository.observe(ownerUserId, () => {
      void load();
    });
    void load();
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [ownerUserId]);

  return draftsByThread;
};
