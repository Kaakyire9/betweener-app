// A preparation is an outbox predecessor, but it is never a send attempt.
// Keep the marker in the existing outbox so sequence, recovery quarantine and
// owner erasure apply to it exactly as they apply to other pending messages.
export const CHAT_MEDIA_PREPARING = 'MEDIA_PREPARING';

// Older installed clients may read the same SQLite outbox after an upgrade or
// rollback. Do not create this marker until their behavior is qualified.
export const isMediaReservationEnabled = () => false;

export type ChatMediaReservationScope = {
  ownerUserId: string;
  threadId: string;
  messageId: string;
  generationId: string;
  targetId: string;
  preparationId: string;
  kind: 'media' | 'voice' | 'view_once';
};

// Process-local fences bridge the short interval before the durable SQLite
// transaction commits and suppress recovery prompts for live preparations.
const insertingThreads = new Set<string>();
const activePreparations = new Set<string>();
const threadKey = (owner: string, thread: string) => JSON.stringify([owner, thread]);
const preparationKey = (owner: string, message: string) => JSON.stringify([owner, message]);
function acquireFence(fences: Set<string>, key: string) {
  if (fences.has(key)) return null;
  fences.add(key);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    fences.delete(key);
  };
}
export const isMediaReservationInserting = (owner: string, thread: string) => insertingThreads.has(threadKey(owner, thread));
export function beginMediaReservationInsertion(owner: string, thread: string) {
  return acquireFence(insertingThreads, threadKey(owner, thread));
}
export const isMediaPreparationActive = (scope: ChatMediaReservationScope) => activePreparations.has(preparationKey(scope.ownerUserId, scope.messageId));
export function beginMediaPreparation(owner: string, message: string) {
  return acquireFence(activePreparations, preparationKey(owner, message));
}

export const mediaReservationPayload = (scope: ChatMediaReservationScope) => {
  if (Object.values(scope).some((value) => typeof value !== 'string' || !value.trim()) ||
      !['media', 'voice', 'view_once'].includes(scope.kind)) {
    throw new Error('chat_media_reservation_scope_invalid');
  }
  // Never store a picker URI or plaintext in this marker. A view-once source
  // is encrypted separately before its final payload is accepted.
  return JSON.stringify({
    kind: 'chat_media_preparing', senderId: scope.ownerUserId,
    receiverId: scope.threadId, clientMessageId: scope.messageId,
    generationId: scope.generationId, targetId: scope.targetId,
    preparationId: scope.preparationId, preparationKind: scope.kind,
  });
};

export function parseMediaReservationPayload(payloadJson: string): ChatMediaReservationScope | null {
  try {
    const payload = JSON.parse(payloadJson) as Record<string, unknown>;
    const scope: ChatMediaReservationScope = {
      ownerUserId: payload.senderId as string, threadId: payload.receiverId as string,
      messageId: payload.clientMessageId as string, generationId: payload.generationId as string,
      targetId: payload.targetId as string, preparationId: payload.preparationId as string,
      kind: payload.preparationKind as ChatMediaReservationScope['kind'],
    };
    return payload.kind === 'chat_media_preparing' && mediaReservationPayload(scope) === payloadJson ? scope : null;
  } catch { return null; }
}

// Used within the same SQLite transaction as the local message projection.
// The pending-outbox INSERT trigger gives the reservation its permanent order.
export const INSERT_MEDIA_RESERVATION = `
  insert into chat_pending_outbox (
    id, local_message_id, thread_id, owner_user_id, payload_json, attempt_count,
    max_attempts, next_retry_at, status, error_code, error_message, created_at, updated_at
  ) select ?, ?, ?, ?, ?, 0, ?, null, 'queued', '${CHAT_MEDIA_PREPARING}', null, ?, ?
  where exists (select 1 from chat_mutation_generation g
    where g.owner_user_id = ? and g.phase = 'NORMAL'
      and g.active_generation_id = ? and g.active_target_id = ?)
    and not exists (select 1 from chat_pending_outbox o
      where o.id = ? or (o.owner_user_id = ? and o.local_message_id = ?))
`;

export const mediaReservationInsertParams = (scope: ChatMediaReservationScope, now: string, maxAttempts: number) => [
  scope.messageId, scope.messageId, scope.threadId, scope.ownerUserId,
  mediaReservationPayload(scope), maxAttempts, now, now,
  scope.ownerUserId, scope.generationId, scope.targetId,
  scope.messageId, scope.ownerUserId, scope.messageId,
] as const;

const reservationWhere = `id = ? and local_message_id = ? and owner_user_id = ? and thread_id = ?
  and status = 'queued' and error_code = '${CHAT_MEDIA_PREPARING}' and payload_json = ?
  and not exists (select 1 from chat_outbox_recovery_quarantine q
    where q.outbox_id = chat_pending_outbox.id and q.owner_user_id = chat_pending_outbox.owner_user_id)
  and exists (select 1 from chat_mutation_generation g
    where g.owner_user_id = chat_pending_outbox.owner_user_id and g.phase = 'NORMAL'
      and g.active_generation_id = ? and g.active_target_id = ?)`;

export const PROMOTE_MEDIA_RESERVATION = `update chat_pending_outbox
  set payload_json = ?, error_code = null, error_message = null, updated_at = ?
  where ${reservationWhere}`;
export const CANCEL_MEDIA_RESERVATION = `update chat_pending_outbox
  set status = 'cancelled', error_code = null, error_message = null, updated_at = ?
  where ${reservationWhere}`;
export const RESELECT_MEDIA_RESERVATION = `update chat_pending_outbox
  set payload_json = ?, updated_at = ? where ${reservationWhere}`;

export const mediaReservationWhereParams = (scope: ChatMediaReservationScope) => [
  scope.messageId, scope.messageId, scope.ownerUserId, scope.threadId,
  mediaReservationPayload(scope), scope.generationId, scope.targetId,
] as const;

export function validateMediaReselection(oldScope: ChatMediaReservationScope, nextScope: ChatMediaReservationScope) {
  if (oldScope.ownerUserId !== nextScope.ownerUserId || oldScope.threadId !== nextScope.threadId ||
      oldScope.messageId !== nextScope.messageId || oldScope.generationId !== nextScope.generationId ||
      oldScope.targetId !== nextScope.targetId || oldScope.kind !== nextScope.kind ||
      oldScope.preparationId === nextScope.preparationId) {
    throw new Error('chat_media_reselection_scope_invalid');
  }
  return mediaReservationPayload(nextScope);
}

export function validatePreparedMediaPayload(scope: ChatMediaReservationScope, payloadJson: string) {
  const payload = JSON.parse(payloadJson) as Record<string, unknown>;
  const expectedKind = { media: 'chat_media_send', voice: 'chat_voice_send', view_once: 'chat_view_once_send' }[scope.kind];
  if (!payload || !expectedKind || payload.kind !== expectedKind ||
      payload.senderId !== scope.ownerUserId || payload.receiverId !== scope.threadId ||
      payload.clientMessageId !== scope.messageId || typeof payload.localUri !== 'string' || !payload.localUri) {
    throw new Error('chat_media_reservation_payload_invalid');
  }
  if (payload.kind === 'chat_view_once_send' && (
    payload.encryptedMediaAlg !== 'nacl-secretbox' ||
    ['encryptedKeySender', 'encryptedKeyReceiver', 'encryptedKeyNonce', 'encryptedMediaNonce', 'senderPublicKey']
      .some((key) => typeof payload[key] !== 'string' || !payload[key])
  )) throw new Error('chat_view_once_reservation_encryption_missing');
}

