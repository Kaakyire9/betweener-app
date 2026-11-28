import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { ChatRepository } from '@/lib/chat/local/chat-db';
import { filterPrivateUnreadReadyPeers } from '@/lib/chat/local/chat-private-unread-store';
import { beginChatOutboxDispatch } from '@/lib/chat/outbox/chat-outbox-dispatch';
import { subscribeChatGenerationAdmission } from '@/lib/chat/sync/chat-generation-admission';
import { subscribeChatMutationProjection } from '@/lib/chat/sync/chat-owner-mutation-sync';
import { fetchVersionedPrivateUnread } from '@/lib/chat/sync/chat-private-unread-versioned-fetch';
import { ChatPrivateUnreadViewStore } from '@/lib/chat/sync/chat-private-unread-view-store';
import { subscribeToNetworkRestored } from '@/lib/network-recovery';

/** Versioned evidence is an overlay: legacy cache and summary writers are not badge authority. */
export function useVersionedPrivateUnreadList(
  owner: string | null | undefined, peers: readonly string[], enabled: boolean, membershipToken = '',
) {
  const peerKey = Array.from(new Set(peers.filter(Boolean))).sort().join(':');
  const store = useMemo(() => new ChatPrivateUnreadViewStore(), [membershipToken, owner, peerKey]);
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  useEffect(() => {
    if (!enabled || !owner || !peerKey) { store.invalidate(); return; }
    const peerIds = peerKey.split(':');
    let alive = true;
    let appIsActive = AppState.currentState === 'active';
    let sequence = 0;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (delay: number) => {
      if (!alive || !appIsActive) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = undefined; void refresh(); }, delay);
    };
    const invalidate = () => {
      sequence += 1;
      store.invalidate();
      schedule(80);
    };
    const refresh = async () => {
      if (!alive || !appIsActive || running) { if (alive && appIsActive) schedule(500); return; }
      running = true;
      const request = sequence;
      let retry = false;
      try {
        const dispatch = beginChatOutboxDispatch(owner);
        if (!dispatch || dispatch.recovered || !dispatch.isCurrent()) { retry = true; return; }
        const generation = await ChatRepository.getMutationGenerationState(owner);
        if (!alive || request !== sequence || !dispatch.isCurrent()) return;
        if (generation.phase !== 'NORMAL' || !generation.active || !generation.observed ||
          generation.active.generationId !== generation.observed.generationId ||
          generation.active.targetId !== generation.observed.targetId) { retry = true; return; }
        const isCurrent = () => alive && appIsActive && request === sequence && dispatch.isCurrent();
        // Smaller independent pages keep unrelated peers usable when a private
        // seen write is pending. A later owner revision invalidates old pages.
        for (let offset = 0; offset < peerIds.length && isCurrent(); offset += 50) {
          const requested = peerIds.slice(offset, offset + 50);
          const ready = await filterPrivateUnreadReadyPeers(owner, generation.active, requested, () => {
            if (!isCurrent()) throw new Error('chat_unread_scope_retired');
          });
          if (!isCurrent()) return;
          if (!ready) { retry = true; continue; }
          if (ready.length < requested.length) retry = true;
          if (!ready.length) continue;
          const result = await fetchVersionedPrivateUnread(dispatch, generation.active, ready);
          if (!isCurrent()) return;
          if (result.kind === 'available') {
            if (!store.publish(result.snapshot, isCurrent)) retry = true;
          } else retry = true;
        }
        if (isCurrent() && store.getSnapshot().counts.size < peerIds.length) retry = true;
      } catch {
        retry = true;
      } finally {
        running = false;
        // Poll only in the foreground as a fallback for missed wakeups.
        if (alive) schedule(request !== sequence ? 80 : retry ? 5_000 : 30_000);
      }
    };
    const unobserve = ChatRepository.observeThreads(owner, invalidate);
    const unsubGeneration = subscribeChatGenerationAdmission(invalidate);
    // A durable owner-feed page can be meaningful even when it does not alter
    // a visible thread row (for example another device's private seen).
    const unsubProjection = subscribeChatMutationProjection(owner, invalidate);
    const unsubNetwork = subscribeToNetworkRestored(invalidate);
    const appState = AppState.addEventListener('change', (state) => {
      appIsActive = state === 'active';
      if (appIsActive) invalidate();
      else {
        sequence += 1;
        store.invalidate();
        if (timer) { clearTimeout(timer); timer = undefined; }
      }
    });
    invalidate();
    return () => {
      alive = false;
      sequence += 1;
      if (timer) clearTimeout(timer);
      unobserve();
      unsubGeneration();
      unsubProjection();
      unsubNetwork();
      appState.remove();
      store.invalidate();
    };
  }, [enabled, owner, peerKey, store]);

  return view.counts;
}
