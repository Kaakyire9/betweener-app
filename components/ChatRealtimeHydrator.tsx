import { useEffect, useRef } from "react";
import { AppState, type AppStateStatus } from "react-native";
import { addEventListener } from "@react-native-community/netinfo";

import { useAuth } from "@/lib/auth-context";
import { getApplicationChatSession } from "@/lib/auth/application-chat-owner";
import { isActiveChatThread } from "@/lib/chat/active-thread";
import { emitForegroundChatMessage } from "@/lib/chat/chat-foreground-events";
import { acknowledgeChatReceipts, classifyChatReceiptError, isCanonicalReceiptMessageId, syncIncomingChatDelivery } from "@/lib/chat/delivery-receipts";
import { ChatRepository } from '@/lib/chat/local/chat-db';
import { startPrivateSeenReplay } from '@/lib/chat/read-state/private-seen-replay';
import { startPublicReadReplay, wakePublicReadReplay } from '@/lib/chat/read-state/public-read-replay';
import { submitGuardedOfflineRead } from '@/lib/chat/read-state/guarded-offline-read';
import { fetchReadPreferenceSnapshot } from '@/lib/chat/read-state/fetch-read-preference-snapshot';
import { reconcilePendingReadPreference } from '@/lib/chat/read-state/set-read-preference';
import { startReadPreferenceReplay } from '@/lib/chat/read-state/read-preference-replay';
import { beginChatOutboxDispatch, bindChatOutboxDispatchToScope } from "@/lib/chat/outbox/chat-outbox-dispatch";
import {
  getChatGenerationAdmission,
  subscribeChatGenerationAdmission,
} from "@/lib/chat/sync/chat-generation-admission";
import { recordPrivateChatSeen, startOwnerChatMutationSync, subscribeChatMutationProjection } from "@/lib/chat/sync/chat-owner-mutation-sync";
import { captureOrdinaryChatRealtimeScope } from "@/lib/chat/sync/chat-realtime-admission";
import { isNetworkConnectionAvailable } from "@/lib/network-state";
import { subscribeUserChatBroadcast } from "@/lib/realtime/user-chat-broadcast";

type RealtimeMessageRow = {
  id: string;
  text: string;
  sender_id: string;
  receiver_id: string;
  message_type?: string | null;
  is_view_once?: boolean | null;
};

export default function ChatRealtimeHydrator() {
  const { user, isAuthenticated, canPerformAuthenticatedWrites } = useAuth();
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);

  useEffect(() => {
    const userId =
      isAuthenticated && canPerformAuthenticatedWrites
        ? user?.id ?? null
        : null;
    if (!userId) return;

    let disposed = false;
    let receiptSyncInFlight: object | undefined;
    let fullReceiptSyncPending = false;
    let online = true;
    let retryCount = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribeRealtime: (() => void) | undefined;
    let realtimeAdmission: ReturnType<typeof getChatGenerationAdmission> | undefined;
    let realtimeEpoch = 0;
    let preferenceRequest: object | undefined;
    const pendingReceiptIds = new Set<string>();
    const pendingRecoveredReceipts = new Map<string, string>();
    const owner = getApplicationChatSession().owner;
    const isActive = () => !disposed && online && appStateRef.current === "active";
    const isAdmitted = () => isActive() && owner.snapshot()?.userId === userId &&
      getChatGenerationAdmission(userId).permitted;
    const mutations = startOwnerChatMutationSync(userId, isActive);
    const privateReplay = startPrivateSeenReplay({
      owner: userId,
      isActive: isAdmitted,
      begin: () => beginChatOutboxDispatch(userId),
      generation: (ownerUserId) => ChatRepository.getMutationGenerationState(ownerUserId),
      list: (ownerUserId, generation, after, limit) =>
        ChatRepository.getQualifiedReadObservations(ownerUserId, generation, after, limit),
      recordPrivateSeen: recordPrivateChatSeen,
      confirm: (ownerUserId, peerUserId, messageId, generation, assertActive) =>
        ChatRepository.confirmQualifiedReadPrivateSeen(ownerUserId, peerUserId, messageId, generation, assertActive),
      classify: classifyChatReceiptError,
      onConfirmed: () => { mutations.wake(); wakePublicReadReplay(userId); },
    });
    const publicReplay = startPublicReadReplay({
      owner: userId,
      isActive: isAdmitted,
      begin: () => beginChatOutboxDispatch(userId),
      generation: (ownerUserId) => ChatRepository.getMutationGenerationState(ownerUserId),
      next: (ownerUserId, generation) => ChatRepository.getNextPublicReadObservation(ownerUserId, generation),
      submit: (dispatch, generation, peer, message) =>
        submitGuardedOfflineRead(bindChatOutboxDispatchToScope(dispatch), generation, peer, message, ChatRepository),
      settle: (ownerUserId, peer, message, generation, attempts, outcome, nextAttemptAt, assertActive) =>
        ChatRepository.settlePublicReadObservation(ownerUserId, peer, message, generation, attempts, outcome, nextAttemptAt, assertActive),
      reconsider: (ownerUserId, generation, assertActive) =>
        ChatRepository.reconsiderBlockedPublicReadObservations(ownerUserId, generation, assertActive),
    });
    const refreshReadPreferenceSnapshot = async () => {
      if (!isAdmitted() || preferenceRequest) return;
      const dispatch = beginChatOutboxDispatch(userId);
      if (!dispatch || dispatch.recovered) return;
      const request = {};
      preferenceRequest = request;
      try {
        const state = await ChatRepository.getMutationGenerationState(userId);
        if (!isAdmitted() || !dispatch.isCurrent() || state.phase !== 'NORMAL' || !state.active || !state.observed ||
          state.active.generationId !== state.observed.generationId || state.active.targetId !== state.observed.targetId) return;
        if (await fetchReadPreferenceSnapshot(dispatch, state.active, ChatRepository) === 'cached') publicReplay.wake(true);
      } catch {
        // Missing/unsupported snapshots stay unknown; no public fallback.
      } finally {
        if (preferenceRequest === request) preferenceRequest = undefined;
      }
    };
    const preferenceReplay = startReadPreferenceReplay({
      owner: userId,
      isActive: isAdmitted,
      begin: () => beginChatOutboxDispatch(userId),
      generation: (ownerUserId) => ChatRepository.getMutationGenerationState(ownerUserId),
      reconcile: (dispatch, generation) => reconcilePendingReadPreference(dispatch, generation, ChatRepository),
      onUpdated: () => { void refreshReadPreferenceSnapshot(); publicReplay.wake(true); },
    });
    const drainReceiptSync = async () => {
      if (!isAdmitted() || receiptSyncInFlight || retryTimer) return;
      const dispatch = beginChatOutboxDispatch(userId);
      if (!dispatch) return;
      const admission = getChatGenerationAdmission(userId);
      const epoch = realtimeEpoch;
      const isCurrent = () => isAdmitted() && dispatch.isCurrent() &&
        getChatGenerationAdmission(userId) === admission && realtimeEpoch === epoch;
      const request = {};
      receiptSyncInFlight = request;
      try {
        const recovered = admission.phase === 'RECOVERED';
        while (isCurrent() && (fullReceiptSyncPending || pendingReceiptIds.size > 0 || pendingRecoveredReceipts.size > 0)) {
          const peer = recovered ? pendingRecoveredReceipts.values().next().value : undefined;
          const ids = peer
            ? [...pendingRecoveredReceipts].filter(([, senderId]) => senderId === peer).slice(0, 100).map(([id]) => id)
            : fullReceiptSyncPending ? undefined : [...pendingReceiptIds].slice(0, 100);
          if (recovered && (!peer || !ids?.length)) return;
          fullReceiptSyncPending = false;
          const synced = peer && ids
            ? await acknowledgeChatReceipts(dispatch, peer, ids)
            : await syncIncomingChatDelivery(dispatch, isCurrent, ids);
          if (!isCurrent()) break;
          if (!synced) {
            if (!ids) fullReceiptSyncPending = true;
            if (retryCount < 3) {
              const retryDelay = 1000 * 2 ** retryCount;
              retryCount += 1;
              const timer = setTimeout(() => {
                if (retryTimer !== timer) return;
                retryTimer = undefined;
                if (isCurrent()) void drainReceiptSync();
              }, retryDelay);
              retryTimer = timer;
            }
            break;
          }
          if (ids) ids.forEach((id) => {
            if (peer) pendingRecoveredReceipts.delete(id);
            else pendingReceiptIds.delete(id);
          });
          else pendingReceiptIds.clear();
          retryCount = 0;
        }
      } finally {
        if (receiptSyncInFlight === request) {
          receiptSyncInFlight = undefined;
          if (!isCurrent() && (fullReceiptSyncPending || pendingReceiptIds.size > 0 || pendingRecoveredReceipts.size > 0)) {
            void drainReceiptSync();
          }
        }
      }
    };
    const catchUpDelivered = () => {
      if (!isAdmitted() || getChatGenerationAdmission(userId).phase === 'RECOVERED') return;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      retryCount = 0;
      fullReceiptSyncPending = true;
      void drainReceiptSync();
    };

    const stopRealtime = () => {
      realtimeEpoch += 1;
      const unsubscribe = unsubscribeRealtime;
      unsubscribeRealtime = undefined;
      realtimeAdmission = undefined;
      unsubscribe?.();
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      retryCount = 0;
      receiptSyncInFlight = undefined;
      fullReceiptSyncPending = false;
      pendingReceiptIds.clear();
      pendingRecoveredReceipts.clear();
    };

    const refreshRealtime = () => {
      const admission = getChatGenerationAdmission(userId);
      if (!isAdmitted()) {
        stopRealtime();
        return;
      }
      if (realtimeAdmission === admission) return;
      stopRealtime();
      // Recovered Chat only pulls signed pages. An unverifiable legacy event is
      // neither a payload nor a wake-up for the restored projection.
      if (admission.phase === 'RECOVERED') {
        realtimeAdmission = admission;
        return;
      }

      const isCurrentScope = captureOrdinaryChatRealtimeScope(userId);
      if (!isCurrentScope) return;
      realtimeAdmission = admission;
      const epoch = realtimeEpoch;
      const isCurrent = () => isAdmitted() && realtimeAdmission === admission &&
        realtimeEpoch === epoch && isCurrentScope();
      unsubscribeRealtime = subscribeUserChatBroadcast(
        userId,
        (change) => {
          if (!isCurrent()) return;
          if (change.table !== 'messages') return;
          mutations.wake();
          if (change.eventType !== 'INSERT') return;
          const row = change.new as RealtimeMessageRow;
          if (!row?.id || row.receiver_id !== userId) return;
          if (isCanonicalReceiptMessageId(row.id)) {
            if (retryCount >= 3 && !retryTimer) retryCount = 0;
            pendingReceiptIds.add(row.id);
            void drainReceiptSync();
          }
          if (row.sender_id && row.sender_id !== userId && !isActiveChatThread(userId, row.sender_id)) {
            emitForegroundChatMessage({
              id: row.id,
              sender_id: row.sender_id,
              receiver_id: row.receiver_id,
              text: row.text ?? null,
              message_type: row.message_type ?? null,
              is_view_once: row.is_view_once ?? null,
            });
          }
        },
        (status) => {
          if (status === 'SUBSCRIBED' && isCurrent()) {
            catchUpDelivered();
            mutations.resume();
          }
        },
      );
      catchUpDelivered();
    };

    const unsubscribeProjection = subscribeChatMutationProjection(userId, ({ upserts, removals }) => {
      if (!isAdmitted()) return;
      if (getChatGenerationAdmission(userId).phase === 'NORMAL' && upserts.some((row) =>
        row.receiver_user_id === userId && row.sender_user_id !== userId &&
        !row.deleted_at && row.status !== 'deleted' && isCanonicalReceiptMessageId(row.id))) {
        // A durable read may have been waiting for this local projection to
        // return; the worker rechecks eligibility and never sends public Read.
        privateReplay.wake();
        publicReplay.wake();
      }
      if (getChatGenerationAdmission(userId).phase !== 'RECOVERED') return;
      for (const row of upserts) {
        if (row.deleted_at || row.status === 'deleted' || row.recipient_delivered_at) {
          pendingRecoveredReceipts.delete(row.id);
        } else if (row.receiver_user_id === userId && row.sender_user_id !== userId && isCanonicalReceiptMessageId(row.id)) {
          pendingRecoveredReceipts.set(row.id, row.sender_user_id);
        }
      }
      removals.forEach(({ messageId }) => pendingRecoveredReceipts.delete(messageId));
      if (retryCount >= 3 && !retryTimer) retryCount = 0;
      void drainReceiptSync();
    });
    const unsubscribeAdmission = subscribeChatGenerationAdmission(() => {
      refreshRealtime();
      privateReplay.wake();
      preferenceReplay.wake();
      publicReplay.wake(true);
      void refreshReadPreferenceSnapshot();
    });
    const appStateSubscription = AppState.addEventListener("change", (nextState) => {
      appStateRef.current = nextState;
      if (nextState === "active") { mutations.resume(); privateReplay.wake(); preferenceReplay.wake(); publicReplay.wake(true); void refreshReadPreferenceSnapshot(); }
      else { privateReplay.suspend(); preferenceReplay.suspend(); publicReplay.suspend(); if (nextState === "background") mutations.suspend(); }
      refreshRealtime();
    });
    const unsubscribeNetwork = addEventListener((state) => {
      const wasOnline = online;
      online = isNetworkConnectionAvailable(state);
      if (online === wasOnline) return;
      if (online) {
        mutations.suspend();
        mutations.resume();
        privateReplay.wake();
        preferenceReplay.wake();
        publicReplay.wake(true);
        void refreshReadPreferenceSnapshot();
      } else { privateReplay.suspend(); preferenceReplay.suspend(); publicReplay.suspend(); }
      refreshRealtime();
    });
    const unsubscribeSession = owner.subscribe(() => {
      preferenceRequest = undefined;
      privateReplay.suspend();
      preferenceReplay.suspend();
      publicReplay.suspend();
      mutations.suspend();
      refreshRealtime();
      mutations.resume();
      privateReplay.wake();
      preferenceReplay.wake();
      publicReplay.wake(true);
      void refreshReadPreferenceSnapshot();
    });

    refreshRealtime();
    mutations.resume();
    privateReplay.wake();
    preferenceReplay.wake();
    publicReplay.wake(true);
    void refreshReadPreferenceSnapshot();

    return () => {
      disposed = true;
      unsubscribeAdmission();
      unsubscribeProjection();
      mutations.stop();
      privateReplay.stop();
      preferenceReplay.stop();
      publicReplay.stop();
      stopRealtime();
      appStateSubscription.remove();
      unsubscribeNetwork();
      unsubscribeSession();
    };
  }, [canPerformAuthenticatedWrites, isAuthenticated, user?.id]);

  return null;
}
