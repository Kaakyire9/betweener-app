import { getApplicationChatSession } from '@/lib/auth/application-chat-owner';
import { ChatRepository } from '@/lib/chat/local/chat-db';
import type {
  ChatGenerationIdentity,
  ChatMutationGenerationPhase,
} from '@/lib/chat/local/chat-schema';
import type { ChatOwnerProbe } from '@/lib/chat/outbox/chat-outbox-dispatch';

import {
  drainRecoveredChatFeed, promoteStagedChatRecovery, stageChatHistoricalRecovery, stageChatRecoveryLive,
} from './chat-historical-recovery';

export type ChatRecoveryPhase = ChatMutationGenerationPhase | 'LIVE_CATCHUP' | 'PROMOTION_READY';
type Admission = Readonly<{ phase: ChatRecoveryPhase; permitted: boolean }>;
type Scope = {
  ownerUserId: string;
  sessionGeneration: string;
  revision: number;
  admission: Admission;
  lease: object;
  identity: ChatGenerationIdentity | null;
  recovered: Readonly<ChatGenerationIdentity & { permit: string }> | null;
};
type Discovery =
  | { state: 'normal' | 'recovery_required'; identity: ChatGenerationIdentity }
  | { state: 'hold' };

const BLOCKED: Admission = { phase: 'RECOVERY_BLOCKED', permitted: false };
const NORMAL: Admission = { phase: 'NORMAL', permitted: true };
const MISMATCH: Admission = { phase: 'GENERATION_MISMATCH', permitted: false };
const RECONCILING: Admission = { phase: 'RECONCILING', permitted: false };
const LIVE_CATCHUP: Admission = { phase: 'LIVE_CATCHUP', permitted: false };
const PROMOTION_READY: Admission = { phase: 'PROMOTION_READY', permitted: false };
const RECOVERED: Admission = { phase: 'RECOVERED', permitted: true };
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DISCOVERY_TIMEOUT_MS = 10_000;
const listeners = new Set<() => void>();
let current: Scope | undefined;

const owner = () => getApplicationChatSession().owner;
const notify = () => listeners.forEach((listener) => listener());

export const sameChatGeneration = (left: ChatGenerationIdentity | null, right: ChatGenerationIdentity | null) =>
  left === right || Boolean(left && right && left.generationId === right.generationId && left.targetId === right.targetId);

export function getChatGenerationAdmission(ownerUserId: string | null | undefined): Admission {
  const session = owner().snapshot();
  if (!current || !session || current.ownerUserId !== ownerUserId || session.userId !== ownerUserId ||
    session.generation !== current.sessionGeneration) return BLOCKED;
  return current.admission;
}

export function getRecoveredChatGeneration(ownerUserId: string) {
  return getChatGenerationAdmission(ownerUserId).phase === 'RECOVERED' ? current?.recovered ?? null : null;
}

export function subscribeChatGenerationAdmission(listener: () => void) {
  listeners.add(listener);
  const unsubscribeOwner = owner().subscribe(listener);
  return () => {
    listeners.delete(listener);
    unsubscribeOwner();
  };
}

function publish(scope: Scope, admission: Admission) {
  if (scope.admission.phase === admission.phase && scope.admission.permitted === admission.permitted) return;
  scope.admission = { ...admission };
  scope.lease = {};
  notify();
}

// Reacquiring permission never revalidates callbacks from a retired lease.
export function captureChatGenerationPermission(ownerUserId: string, sessionGeneration: string) {
  const scope = current;
  if (!scope || scope.ownerUserId !== ownerUserId || scope.sessionGeneration !== sessionGeneration ||
    !getChatGenerationAdmission(ownerUserId).permitted) return null;
  const revision = scope.revision;
  const lease = scope.lease;
  return () => current === scope && scope.revision === revision && scope.lease === lease &&
    getChatGenerationAdmission(ownerUserId).permitted;
}

export function suspendChatGenerationAdmission(ownerUserId: string) {
  if (!current || current.ownerUserId !== ownerUserId) return;
  current.revision += 1;
  publish(current, BLOCKED);
}

export const blockChatGenerationAdmission = suspendChatGenerationAdmission;

export function parseChatGenerationDiscovery(value: unknown): Discovery {
  if (!value || typeof value !== 'object') throw new Error('chat_generation_response_invalid');
  const { state, recoveryRequired, generationId, targetId } = value as Record<string, unknown>;
  if (state === 'hold' && recoveryRequired === true && generationId === undefined && targetId === undefined) {
    return { state };
  }
  if ((state !== 'normal' && state !== 'recovery_required') || recoveryRequired !== (state === 'recovery_required') ||
    typeof generationId !== 'string' || !UUID.test(generationId) || typeof targetId !== 'string' || !UUID.test(targetId)) {
    throw new Error('chat_generation_response_invalid');
  }
  return { state, identity: { generationId: generationId.toLowerCase(), targetId: targetId.toLowerCase() } };
}

async function discover(dispatch: ChatOwnerProbe): Promise<Discovery> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
  try {
    const { data, error } = await dispatch.client.rpc('rpc_chat_recovery_generation' as never).abortSignal(controller.signal);
    if (error) return { state: 'hold' };
    return parseChatGenerationDiscovery(data);
  } catch {
    return { state: 'hold' };
  } finally {
    clearTimeout(timer);
  }
}

async function requestRecoveredRenewal(
  dispatch: ChatOwnerProbe,
  identity: ChatGenerationIdentity,
  previousPermit: string,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
  try {
    const { data, error } = await dispatch.client.rpc('rpc_chat_recovery_renew' as never, {
      p_generation_id: identity.generationId,
      p_target_id: identity.targetId,
      p_previous_permit: previousPermit,
    } as never).abortSignal(controller.signal);
    if (error || !data || typeof data !== 'object') return null;
    const { state, generationId, targetId } = data as Record<string, unknown>;
    if (generationId !== identity.generationId || targetId !== identity.targetId ||
      (state !== 'continue' && state !== 'reconcile' && state !== 'reattestation_required')) return null;
    return state;
  } finally {
    clearTimeout(timer);
  }
}

function verifyScope(dispatch: ChatOwnerProbe, assertActive: () => void) {
  assertActive();
  if (!dispatch.isCurrent()) throw new Error('chat_generation_scope_retired');
  if (current?.ownerUserId !== dispatch.ownerUserId || current.sessionGeneration !== dispatch.sessionGeneration) {
    current = {
      ownerUserId: dispatch.ownerUserId,
      sessionGeneration: dispatch.sessionGeneration,
      revision: 0,
      admission: BLOCKED,
      lease: {},
      identity: null,
      recovered: null,
    };
  }
  const scope = current;
  const revision = scope.revision;
  return {
    scope,
    assertCurrent() {
      if (current !== scope || scope.revision !== revision || !dispatch.isCurrent()) {
        throw new Error('chat_generation_scope_retired');
      }
      assertActive();
    },
  };
}

/** Only a current v2 permit and a committed projection reopen recovered reads. */
export async function verifyOwnerChatGeneration(
  dispatch: ChatOwnerProbe,
  assertActive: () => void,
  beforeAdmission?: () => Promise<void>,
) {
  const { scope, assertCurrent } = verifyScope(dispatch, assertActive);
  const ownerUserId = scope.ownerUserId;
  try {
    const reported = await discover(dispatch);
    assertCurrent();
    if (reported.state === 'hold') {
      // No authoritative replacement identity is available. Retry discovery
      // without latching an outage as an irreversible restore.
      publish(scope, BLOCKED);
      return null;
    }
    const reportedDifferent = scope.identity && !sameChatGeneration(scope.identity, reported.identity);
    const alreadyRecovered = scope.admission.phase === 'RECOVERED' && sameChatGeneration(scope.recovered, reported.identity);
    if ((reported.state === 'recovery_required' && !alreadyRecovered) || reportedDifferent) publish(scope, MISMATCH);
    let saved = await ChatRepository.getMutationGenerationState(ownerUserId);
    assertCurrent();
    const permitRecovered = async (): Promise<ChatGenerationIdentity | null> => {
      const { feed, hasMore } = await drainRecoveredChatFeed(dispatch, reported.identity, assertCurrent);
      assertCurrent();
      if (hasMore) {
        publish(scope, BLOCKED);
        return null;
      }
      scope.identity = reported.identity;
      scope.recovered = Object.freeze({ ...reported.identity, permit: feed.permit });
      publish(scope, RECOVERED);
      return reported.identity;
    };

    if (reported.state === 'recovery_required' && saved.phase === 'RECOVERED' &&
      sameChatGeneration(saved.active, reported.identity) && sameChatGeneration(saved.observed, reported.identity)) {
      if (alreadyRecovered) return reported.identity;
      const feed = await ChatRepository.getRecoveredFeed(ownerUserId);
      assertCurrent();
      if (!feed || !sameChatGeneration(feed, reported.identity)) {
        publish(scope, BLOCKED);
        return null;
      }
      const renewal = await requestRecoveredRenewal(dispatch, reported.identity, feed.permit);
      assertCurrent();
      if (renewal === 'continue') return await permitRecovered();
      if (renewal !== 'reconcile' || !await ChatRepository.beginRecoveredFeedRenewal(ownerUserId, feed, assertCurrent)) {
        publish(scope, BLOCKED);
        return null;
      }
      assertCurrent();
      saved = await ChatRepository.getMutationGenerationState(ownerUserId);
      assertCurrent();
    }
    const savedDifferent = saved.active && !sameChatGeneration(saved.active, reported.identity);
    const recoveryRequired = reported.state === 'recovery_required' || savedDifferent;
    const latched = saved.persisted && saved.phase !== 'NORMAL';
    const allowNormal = !recoveryRequired && !latched;
    if (!allowNormal) publish(scope, MISMATCH);
    const observed = recoveryRequired || allowNormal ? reported.identity : saved.observed;
    const active = allowNormal ? reported.identity : saved.active;
    const continuing = reported.state === 'recovery_required' && saved.phase === 'RECONCILING' &&
      sameChatGeneration(saved.observed, reported.identity);
    const phase = allowNormal ? 'NORMAL' : continuing ? 'RECONCILING' : 'RECOVERY_BLOCKED';
    if (!saved.persisted || saved.phase !== phase || !sameChatGeneration(saved.active, active) ||
      !sameChatGeneration(saved.observed, observed)) {
      const committed = await ChatRepository.recordMutationGenerationState(
        ownerUserId, saved, { active, observed, phase }, assertCurrent,
      );
      assertCurrent();
      if (!committed) {
        blockChatGenerationAdmission(ownerUserId);
        return null;
      }
    }
    if (allowNormal) {
      await beforeAdmission?.();
      assertCurrent();
      scope.identity = active;
    }
    if (reported.state === 'recovery_required') {
      try {
        const completed = await stageChatHistoricalRecovery(dispatch, reported.identity, assertCurrent, () => {
          publish(scope, RECONCILING);
        });
        assertCurrent();
        if (completed) {
          publish(scope, LIVE_CATCHUP);
          const stagedThroughIdle = await stageChatRecoveryLive(dispatch, reported.identity, assertCurrent);
          assertCurrent();
          if (stagedThroughIdle && await promoteStagedChatRecovery(dispatch, reported.identity, assertCurrent, () => {
            publish(scope, PROMOTION_READY);
          })) return await permitRecovered();
        }
      } catch {
        assertCurrent();
        publish(scope, BLOCKED);
      }
      // Quarantined sends and generation-unaware read paths do not take part
      // in releasing the recovered projection.
      if (scope.admission.phase === 'PROMOTION_READY') publish(scope, BLOCKED);
      return null;
    }
    publish(scope, allowNormal ? NORMAL : BLOCKED);
    return allowNormal ? active : null;
  } catch (error) {
    try { assertCurrent(); } catch { throw error; }
    blockChatGenerationAdmission(ownerUserId);
    throw error;
  }
}
