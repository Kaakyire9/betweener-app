import { getApplicationChatSession } from '@/lib/auth/application-chat-owner';
import type {
  ChatGenerationIdentity,
  ChatMutationGenerationState,
} from '@/lib/chat/local/chat-schema';
import { createPrivateMediaReadOwner } from '@/lib/offline/private-media-cache';

export type ChatOfflineReadLease = Readonly<{
  ownerUserId: string;
  ownerBinding: string;
  identity: ChatGenerationIdentity;
  phase: 'NORMAL' | 'RECOVERED';
}>;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const isValidIdentity = (identity: ChatGenerationIdentity | null): identity is ChatGenerationIdentity =>
  Boolean(identity && UUID.test(identity.generationId) && UUID.test(identity.targetId));

const sameIdentity = (left: ChatGenerationIdentity | null, right: ChatGenerationIdentity | null) =>
  Boolean(left && right && left.generationId === right.generationId && left.targetId === right.targetId);

export function getVerifiedOfflineChatIdentity(
  state: ChatMutationGenerationState,
): Pick<ChatOfflineReadLease, 'identity' | 'phase'> | null {
  if (!state.persisted || (state.phase !== 'NORMAL' && state.phase !== 'RECOVERED')) return null;
  if (!isValidIdentity(state.active) || !sameIdentity(state.active, state.observed)) return null;
  return { identity: state.active, phase: state.phase };
}

export function isChatOfflineReadLeaseSessionCurrent(lease: ChatOfflineReadLease) {
  return getChatOfflineOwnerBinding(lease.ownerUserId) === lease.ownerBinding;
}

export function captureChatOfflinePrivateMediaReadOwner(lease: ChatOfflineReadLease) {
  return createPrivateMediaReadOwner(
    lease.ownerUserId,
    `${lease.ownerBinding}:${lease.identity.generationId}:${lease.identity.targetId}`,
    () => isChatOfflineReadLeaseSessionCurrent(lease),
  );
}

export function getChatOfflineOwnerBinding(ownerUserId: string) {
  const owner = getApplicationChatSession().owner;
  const session = owner.snapshot();
  if (session) {
    return session.userId === ownerUserId ? `active:${session.generation}` : null;
  }
  return owner.lifecycle?.() === 'suspended' && owner.offlineOwnerId?.() === ownerUserId
    ? `suspended:${ownerUserId}`
    : null;
}

export function doesChatOfflineReadLeaseMatchState(
  lease: ChatOfflineReadLease,
  state: ChatMutationGenerationState,
) {
  const verified = getVerifiedOfflineChatIdentity(state);
  return Boolean(verified && verified.phase === lease.phase && sameIdentity(verified.identity, lease.identity));
}
