import { migrateAsyncChatSnapshotsToSQLite, ChatRepository, type ChatThreadRow } from "@/lib/chat/local/chat-db";
import { readOfflineSnapshot } from "@/lib/offline/chat-store";
import { Platform } from "react-native";
import { useEffect, useMemo, useState } from "react";

type UseChatListLocalStateArgs<TConversation> = {
  ownerUserId?: string | null;
  cacheKey?: string | null;
  currentConversations: TConversation[];
  localObservedThreads: ChatThreadRow[];
  hasLoadedLocalThreads: boolean;
  deserializeCache: (raw: unknown) => TConversation[];
  threadToConversation: (row: ChatThreadRow) => TConversation;
  mergeLocalThreads: (current: TConversation[], localThreads: ChatThreadRow[]) => TConversation[];
};

export const useChatListLocalState = <TConversation>({
  ownerUserId,
  cacheKey,
  currentConversations,
  localObservedThreads,
  hasLoadedLocalThreads,
  deserializeCache,
  threadToConversation,
  mergeLocalThreads,
}: UseChatListLocalStateArgs<TConversation>) => {
  const [initialHydration, setInitialHydration] = useState<{ ownerUserId: string; conversations: TConversation[] | null } | null>(null);
  const [lastSyncedAtMs, setLastSyncedAtMs] = useState<number | null>(null);
  const [hasCompletedInitialHydration, setHasCompletedInitialHydration] = useState(false);

  const withTimeoutFallback = async <T,>(
    task: Promise<T>,
    timeoutMs: number,
    fallback: T,
  ): Promise<{ value: T; timedOut: boolean }> => {
    let timedOut = false;
    const timeoutTask = new Promise<T>((resolve) => {
      setTimeout(() => {
        timedOut = true;
        resolve(fallback);
      }, timeoutMs);
    });
    const value = await Promise.race([task, timeoutTask]);
    return { value, timedOut };
  };

  useEffect(() => {
    if (!cacheKey || !ownerUserId) {
      setInitialHydration(null);
      setLastSyncedAtMs(null);
      setHasCompletedInitialHydration(false);
      return;
    }

    let cancelled = false;
    setHasCompletedInitialHydration(false);

    void (async () => {
      const localTimeoutMs = Platform.OS === 'ios' ? 1000 : 2200;
      const localThreadsTask = ChatRepository.getThreads(ownerUserId, {
        includeArchived: true,
        operationPriority: 'normal',
      }).catch(() => [] as ChatThreadRow[]);
      const syncStateTask = ChatRepository.getSyncState(
        ownerUserId,
        'global_threads',
        null,
        { priority: 'normal' },
      ).catch(() => null);

      // Hydration must not wait behind a one-time legacy snapshot import. The
      // foreground reads enter the scheduler first; migration then proceeds as
      // yieldable background maintenance.
      void migrateAsyncChatSnapshotsToSQLite(ownerUserId);

      const [{ value: localThreads, timedOut: localThreadsTimedOut }, { value: syncState, timedOut: syncStateTimedOut }] =
        await Promise.all([
          withTimeoutFallback(
            localThreadsTask,
            localTimeoutMs,
            [] as ChatThreadRow[],
          ),
          withTimeoutFallback(
            syncStateTask,
            localTimeoutMs,
            null,
          ),
        ]);

      if (localThreadsTimedOut) {
        console.log('[chat][list][local] hydrate-threads-timeout', {
          ownerUserId,
          platform: Platform.OS,
          timeoutMs: localTimeoutMs,
        });
      }
      if (syncStateTimedOut) {
        console.log('[chat][list][local] hydrate-sync-timeout', {
          ownerUserId,
          platform: Platform.OS,
          timeoutMs: localTimeoutMs,
        });
      }
      const lastSyncedAt = syncState?.last_synced_at ? new Date(syncState.last_synced_at).getTime() : 0;

      if (cancelled) return;
      if (Number.isFinite(lastSyncedAt) && lastSyncedAt > 0) {
        setLastSyncedAtMs(lastSyncedAt);
      } else {
        setLastSyncedAtMs(null);
      }

      try {
        if (localThreads.length > 0) {
          setInitialHydration({ ownerUserId, conversations: localThreads.map(threadToConversation) });
          return;
        }

        const cached = await readOfflineSnapshot<unknown[]>(cacheKey).catch(() => null);
        if (cancelled) return;
        const hydrated = cached ? deserializeCache(cached) : [];
        setInitialHydration({ ownerUserId, conversations: hydrated.length > 0 ? hydrated : null });
      } finally {
        if (!cancelled) setHasCompletedInitialHydration(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [cacheKey, deserializeCache, ownerUserId, threadToConversation]);

  const mergedLocalConversations = useMemo(() => {
    if (!ownerUserId || !hasLoadedLocalThreads) return null;
    const ownerThreads = localObservedThreads.filter((row) => row.owner_user_id === ownerUserId);
    return ownerThreads.length ? mergeLocalThreads(currentConversations, ownerThreads) : null;
  }, [currentConversations, hasLoadedLocalThreads, localObservedThreads, mergeLocalThreads, ownerUserId]);

  return {
    initialHydratedConversations: initialHydration?.ownerUserId === ownerUserId ? initialHydration?.conversations ?? null : null,
    hasCompletedInitialHydration,
    mergedLocalConversations,
    lastSyncedAtMs,
  };
};
