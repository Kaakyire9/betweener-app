import { ChatRepository } from '@/lib/chat/local/chat-repository';
import type {
  ChatGenerationIdentity,
  ChatHistoricalRecoveryCheckpoint,
  ChatHistoricalRecoveryEntry,
  ChatHistoricalRecoveryStage,
  ChatRecoveredConversation,
  ChatRecoveredFeed,
  ChatRecoveryLiveCheckpoint,
  ChatRecoveryLivePage,
  ChatRecoverySnapshotCheckpoint,
} from '@/lib/chat/local/chat-schema';
import type {
  RecoveredChatConversationChange, RecoveredChatMutationPage,
} from '@/lib/chat/local/chat-recovered-projection';
import type { ChatOwnerProbe } from '@/lib/chat/outbox/chat-outbox-dispatch';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const UINT = /^(0|[1-9][0-9]{0,19})$/;
const PAGE_TIMEOUT_MS = 10_000;
const PAGES_PER_RUN = 4;
const PAGE_SIZE_LIMIT = 16;
const STAGES: readonly ChatHistoricalRecoveryStage[] = ['manifest', 'archive', 'catchup', 'complete'];

const invalidPage = (): never => { throw new Error('chat_historical_recovery_page_invalid'); };
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalidPage();
const asUuid = (value: unknown) => typeof value === 'string' && UUID.test(value) ? value : invalidPage();
const nullableText = (value: unknown, limit: number): string | null => {
  if (value === null) return null;
  return typeof value === 'string' && value.length <= limit ? value : invalidPage();
};
const bool = (value: unknown) => typeof value === 'boolean' ? value : invalidPage();
const timestamp = (value: unknown): string | null => {
  const date = nullableText(value, 64);
  if (date !== null && !Number.isFinite(Date.parse(date))) return invalidPage();
  return date;
};

function parseEntry(value: unknown, ownerUserId: string): ChatHistoricalRecoveryEntry {
  const entry = asRecord(value);
  const messageId = asUuid(entry.messageId);
  if (entry.kind === 'remove' && entry.message === undefined) return { messageId, kind: 'remove', messageJson: null };
  if (entry.kind !== 'upsert') return invalidPage();
  const message = asRecord(entry.message);
  const senderId = asUuid(message.senderId);
  const receiverId = asUuid(message.receiverId);
  if (message.id !== messageId || senderId === receiverId || (senderId !== ownerUserId && receiverId !== ownerUserId)) {
    return invalidPage();
  }
  const body = nullableText(message.body, 65_536);
  const messageType = nullableText(message.messageType, 64);
  const createdAt = timestamp(message.createdAt);
  const mediaRequiresReauthorization = bool(message.mediaRequiresReauthorization);
  if (!messageType || !createdAt || (body !== null && (messageType !== 'text' || mediaRequiresReauthorization)) ||
    !Array.isArray(message.reactions) || message.reactions.length > PAGE_SIZE_LIMIT) return invalidPage();

  const reactions = message.reactions.map((value) => {
    const reaction = asRecord(value);
    const userId = asUuid(reaction.userId);
    const emoji = nullableText(reaction.emoji, 256);
    if ((userId !== senderId && userId !== receiverId) || !emoji) return invalidPage();
    return { userId, emoji };
  });
  // Persist a fixed projection. Keep object keys, signed URLs and encryption
  // material out of this store even if extra RPC fields appear.
  return {
    messageId,
    kind: 'upsert',
    messageJson: JSON.stringify({
      id: messageId, senderId, receiverId, body, messageType, createdAt,
      editedAt: timestamp(message.editedAt),
      deliveredAt: timestamp(message.deliveredAt),
      readAt: timestamp(message.readAt),
      privateSeen: bool(message.privateSeen),
      mediaRequiresReauthorization, reactions,
    }),
  };
}

function validateEvents(value: unknown, stage: ChatHistoricalRecoveryStage | 'live') {
  if (!Array.isArray(value) || value.length > PAGE_SIZE_LIMIT || (stage === 'manifest' && value.length)) invalidPage();
  const keys: string[] = [];
  const messageIds = new Set<string>();
  for (const item of value as unknown[]) {
    const row = asRecord(item);
    messageIds.add(asUuid(row.messageId));
    if (row.kind === 'invalidate') asUuid(row.peerId);
    else if (row.kind !== 'remove' || row.peerId !== null) invalidPage();
    const key = [row.segment, row.txid, row.eventId].map((part) =>
      typeof part === 'string' && UINT.test(part) && part !== '0' ? part : invalidPage()).join(':');
    const previous = keys.at(-1);
    if (previous && compareLiveEventKeys(previous, key) >= 0) invalidPage();
    keys.push(key);
  }
  return { keys, messageIds };
}

export function parseChatHistoricalRecoveryPage(
  value: unknown,
  ownerUserId: string,
  identity: ChatGenerationIdentity,
  previous: ChatHistoricalRecoveryCheckpoint | null,
  replacePending = false,
): { checkpoint: ChatHistoricalRecoveryCheckpoint; entries: ChatHistoricalRecoveryEntry[] } {
  const page = asRecord(value);
  const recoveryId = asUuid(page.recoveryId);
  const { stage, pageIndex } = page;
  if (page.generationId !== identity.generationId || page.targetId !== identity.targetId ||
    (previous && previous.recoveryId !== recoveryId) ||
    (replacePending && (!previous || previous.stage === 'complete' || previous.stage !== stage)) ||
    !Number.isSafeInteger(pageIndex) || pageIndex !== (previous ? previous.pageIndex + (replacePending ? 0 : 1) : 0)) {
    return invalidPage();
  }
  const phase = STAGES.indexOf(stage as ChatHistoricalRecoveryStage);
  const previousPhase = previous ? STAGES.indexOf(previous.stage) : -1;
  if (phase < 0 || (!previous && phase !== 0) ||
    (previous && (previous.stage === 'complete' || phase < previousPhase || phase > previousPhase + 1))) return invalidPage();

  const checkpoint = { ...identity, recoveryId, pageIndex: pageIndex as number };
  if (stage === 'complete') {
    const resumeCursor = nullableText(page.resumeCursor, 4096);
    if (previous?.stage !== 'catchup' || !resumeCursor || page.entries !== undefined ||
      page.events !== undefined || page.pageAck !== undefined) return invalidPage();
    return { checkpoint: { ...checkpoint, stage, pageAck: null, proof: asUuid(page.proof), resumeCursor }, entries: [] };
  }
  if (!Array.isArray(page.entries) || page.entries.length > PAGE_SIZE_LIMIT ||
    page.proof !== undefined || page.resumeCursor !== undefined) return invalidPage();
  const pageAck = asUuid(page.pageAck);
  if (!replacePending && pageAck === previous?.pageAck) return invalidPage();
  validateEvents(page.events, stage as ChatHistoricalRecoveryStage);
  const entries = page.entries.map((entry) => parseEntry(entry, ownerUserId));
  if (new Set(entries.map(({ messageId }) => messageId)).size !== entries.length) return invalidPage();
  return { checkpoint: { ...checkpoint, stage: stage as ChatHistoricalRecoveryStage, pageAck, proof: null, resumeCursor: null }, entries };
}

const pendingPageNeedsRefresh = (error: { code: string; message: string } | null) =>
  (error?.code === '40001' && error.message === 'CHAT_RECOVERY_PAGE_CHANGED') ||
  (error?.code === '22023' && error.message === 'CHAT_RECOVERY_INVALID_ACK');

/** The opaque ACK is sent only after its projection and checkpoint commit. */
export async function stageChatHistoricalRecovery(
  dispatch: ChatOwnerProbe,
  identity: ChatGenerationIdentity,
  assertActive: () => void,
  onReconciling: () => void,
) {
  const ownerUserId = dispatch.ownerUserId;
  let previous = await ChatRepository.getHistoricalRecoveryCheckpoint(ownerUserId, identity);
  assertActive();
  if (previous?.stage !== 'complete') onReconciling();
  for (let index = 0; index < PAGES_PER_RUN && previous?.stage !== 'complete'; index += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PAGE_TIMEOUT_MS);
    try {
      const requestPage = (ack: string | null) => {
        assertActive();
        return dispatch.client.rpc('rpc_chat_recovery_step' as never, {
          p_generation_id: identity.generationId,
          p_target_id: identity.targetId,
          p_recovery_id: previous?.recoveryId ?? null,
          p_ack: ack,
        } as never).abortSignal(controller.signal);
      };
      let result = await requestPage(previous?.pageAck ?? null);
      assertActive();
      const replacePending = Boolean(previous?.pageAck && pendingPageNeedsRefresh(result.error));
      if (replacePending) result = await requestPage(null);
      assertActive();
      if (result.error) throw new Error('chat_historical_recovery_request_failed');
      const { checkpoint, entries } = parseChatHistoricalRecoveryPage(result.data, ownerUserId, identity, previous, replacePending);
      if (!await ChatRepository.stageHistoricalRecoveryPage(
        ownerUserId, previous, checkpoint, entries, assertActive, replacePending,
      )) {
        throw new Error('chat_historical_recovery_scope_changed');
      }
      assertActive();
      previous = checkpoint;
    } finally {
      clearTimeout(timer);
    }
  }
  return previous?.stage === 'complete';
}

type CompletedHistory = ChatHistoricalRecoveryCheckpoint & { proof: string; resumeCursor: string };

type LiveResponse =
  | { stage: 'live'; checkpoint: ChatRecoveryLivePage; entries: ChatHistoricalRecoveryEntry[] }
  | { stage: 'live_idle'; cursor: string };

function compareLiveEventKeys(left: string, right: string) {
  const leftParts = left.split(':').map(BigInt);
  const rightParts = right.split(':').map(BigInt);
  const different = leftParts.findIndex((value, index) => value !== rightParts[index]);
  if (different < 0) return 0;
  return leftParts[different] < rightParts[different] ? -1 : 1;
}

function parseLiveResponse(
  value: unknown,
  ownerUserId: string,
  history: CompletedHistory,
  previous: ChatRecoveryLiveCheckpoint | null,
  replacePending: boolean,
): LiveResponse {
  const response = asRecord(value);
  const { stage, pageIndex } = response;
  const { generationId, targetId, recoveryId, proof } = history;
  const lastPage = previous?.pageIndex ?? history.pageIndex;
  if (response.generationId !== generationId || response.targetId !== targetId ||
    response.recoveryId !== recoveryId || response.proof !== proof ||
    typeof pageIndex !== 'number' || !Number.isSafeInteger(pageIndex) ||
    pageIndex !== lastPage + (replacePending ? 0 : 1)) return invalidPage();

  if (stage === 'live_idle') {
    const cursor = nullableText(response.checkpointCursor, 4096);
    const expectedIdleCursor = previous?.idleCursor ?? (previous?.pageAck ? null : history.resumeCursor);
    if (replacePending || !cursor || (expectedIdleCursor && cursor !== expectedIdleCursor) ||
      response.pageAck !== undefined || response.entries !== undefined || response.events !== undefined) {
      return invalidPage();
    }
    return { stage, cursor };
  }

  if (stage !== 'live' || response.checkpointCursor !== undefined ||
    !Array.isArray(response.entries) || response.entries.length > PAGE_SIZE_LIMIT) return invalidPage();
  const { keys, messageIds } = validateEvents(response.events, stage);
  if (!keys.length || keys.some((key) => key.split(':')[0] !== keys[0].split(':')[0])) return invalidPage();
  const eventKeys = keys.join(',');
  const priorKey = previous?.eventKeys?.split(',').at(-1);
  if (replacePending) {
    if (!previous?.pageAck || previous.idleCursor || eventKeys !== previous.eventKeys) return invalidPage();
  } else if (priorKey && (keys[0].split(':')[0] !== priorKey.split(':')[0] ||
    compareLiveEventKeys(priorKey, keys[0]) >= 0)) return invalidPage();

  const pageAck = asUuid(response.pageAck);
  if (!replacePending && pageAck === previous?.pageAck) return invalidPage();
  const entries = response.entries.map((entry) => parseEntry(entry, ownerUserId));
  const entryIds = new Set(entries.map(({ messageId }) => messageId));
  if (entryIds.size !== entries.length || entryIds.size !== messageIds.size ||
    [...messageIds].some((id) => !entryIds.has(id))) return invalidPage();

  return { stage, entries, checkpoint: { generationId, targetId, recoveryId, proof, pageIndex, pageAck, eventKeys } };
}

/** Keep the live projection quarantined and send each ACK after its SQLite commit. */
export async function stageChatRecoveryLive(
  dispatch: ChatOwnerProbe,
  identity: ChatGenerationIdentity,
  assertActive: () => void,
) {
  const ownerUserId = dispatch.ownerUserId;
  const saved = await ChatRepository.getHistoricalRecoveryCheckpoint(ownerUserId, identity);
  assertActive();
  if (!saved || saved.stage !== 'complete' || !saved.proof || !saved.resumeCursor) {
    throw new Error('chat_recovery_live_proof_missing');
  }
  const history: CompletedHistory = { ...saved, proof: saved.proof, resumeCursor: saved.resumeCursor };
  let previous = await ChatRepository.getChatRecoveryLiveCheckpoint(ownerUserId, history);
  assertActive();
  for (let index = 0; index < PAGES_PER_RUN; index += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PAGE_TIMEOUT_MS);
    try {
      const requestPage = (ack: string | null) => {
        assertActive();
        return dispatch.client.rpc('rpc_chat_recovery_live_step' as never, {
          p_generation_id: identity.generationId,
          p_target_id: identity.targetId,
          p_recovery_id: history.recoveryId,
          p_proof: history.proof,
          p_ack: ack,
        } as never).abortSignal(controller.signal);
      };

      let result = await requestPage(previous?.pageAck ?? null);
      assertActive();
      const replacePending = Boolean(previous?.pageAck && !previous.idleCursor && pendingPageNeedsRefresh(result.error));
      if (replacePending) result = await requestPage(null);
      assertActive();
      if (result.error) throw new Error('chat_recovery_live_request_failed');
      const page = parseLiveResponse(result.data, ownerUserId, history, previous, replacePending);
      if (page.stage === 'live_idle') {
        if (!await ChatRepository.recordChatRecoveryLiveIdle(ownerUserId, history, previous, page.cursor, assertActive)) {
          throw new Error('chat_recovery_live_scope_changed');
        }
        assertActive();
        return true;
      }

      if (!await ChatRepository.stageChatRecoveryLivePage(
        ownerUserId, history, previous, page.checkpoint, page.entries, assertActive, replacePending,
      )) throw new Error('chat_recovery_live_scope_changed');
      assertActive();
      previous = { ...page.checkpoint, idleCursor: null };
    } finally {
      clearTimeout(timer);
    }
  }
  return false;
}

const cursorToken = (value: unknown) => {
  const cursor = nullableText(value, 4096);
  return cursor && /^[!-~]+$/.test(cursor) ? cursor : invalidPage();
};

function parseRecoveredConversation(value: unknown, ownerUserId: string): ChatRecoveredConversation {
  const row = asRecord(value);
  const peerId = asUuid(row.peerId);
  if (peerId === ownerUserId || Object.hasOwn(row, 'removed') ||
    typeof row.unreadCount !== 'number' || !Number.isSafeInteger(row.unreadCount) || row.unreadCount < 0) {
    return invalidPage();
  }
  return {
    peerId,
    latestMessageId: row.latestMessageId === null ? null : asUuid(row.latestMessageId),
    latestAt: timestamp(row.latestAt),
    unreadCount: row.unreadCount,
    peerName: nullableText(row.peerName, 512),
    canSend: bool(row.canSend),
    muted: bool(row.muted),
    pinned: bool(row.pinned),
    archived: bool(row.archived),
    blockedByMe: bool(row.blockedByMe),
    blockedMe: bool(row.blockedMe),
  };
}

// The server issues the resumable v2 cursor only after it receives the last
// durable snapshot ACK and independently rechecks the promotion boundary.
export async function promoteStagedChatRecovery(
  dispatch: ChatOwnerProbe,
  identity: ChatGenerationIdentity,
  assertActive: () => void,
  onPromotionReady: () => void,
): Promise<boolean> {
  const owner = dispatch.ownerUserId;
  const history = await ChatRepository.getHistoricalRecoveryCheckpoint(owner, identity);
  assertActive();
  if (!history || history.stage !== 'complete' || !history.proof) return invalidPage();
  const live = await ChatRepository.getChatRecoveryLiveCheckpoint(owner, history);
  assertActive();
  if (!live?.idleCursor) return invalidPage();
  const common = { ...identity, recoveryId: history.recoveryId, proof: history.proof, checkpointCursor: live.idleCursor };
  let previous = await ChatRepository.getChatRecoverySnapshotCheckpoint(owner);
  assertActive();
  const scopeMatches = (value: ChatRecoverySnapshotCheckpoint | null) => Boolean(value &&
    value.generationId === common.generationId && value.targetId === common.targetId && value.recoveryId === common.recoveryId &&
    value.proof === common.proof && value.checkpointCursor === common.checkpointCursor);

  for (let index = 0; index < PAGES_PER_RUN; index += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PAGE_TIMEOUT_MS);
    try {
      const requestPage = (ack: string | null) => {
        assertActive();
        return dispatch.client.rpc('rpc_chat_recovery_snapshot_page' as never, {
          p_generation_id: common.generationId, p_target_id: common.targetId,
          p_recovery_id: common.recoveryId, p_proof: common.proof, p_ack: ack,
        } as never).abortSignal(controller.signal);
      };
      let mode: 'restart' | 'replace' | 'advance' = scopeMatches(previous) ? 'advance' : 'restart';
      let result = await requestPage(mode === 'advance' ? previous?.pageAck ?? null : null);
      assertActive();
      if (result.error?.code === '40001' && result.error.message === 'CHAT_RECOVERY_LIVE_CATCHUP_REQUIRED') return false;
      if (mode === 'advance' && (pendingPageNeedsRefresh(result.error) ||
        (result.error?.code === '40001' && result.error.message === 'CHAT_RECOVERY_SNAPSHOT_RESTART'))) {
        mode = result.error?.message === 'CHAT_RECOVERY_SNAPSHOT_RESTART' ? 'restart' : 'replace';
        result = await requestPage(null);
        assertActive();
      }
      if (result.error) throw new Error('chat_recovery_snapshot_request_failed');
      const page = asRecord(result.data);
      const pageIndex = mode === 'restart' ? 0 : (previous?.pageIndex ?? -1) + (mode === 'advance' ? 1 : 0);
      if (Object.entries(common).some(([key, value]) => page[key] !== value) || page.pageIndex !== pageIndex) {
        return invalidPage();
      }
      if (page.stage === 'promotion_ready') {
        if (mode !== 'advance' || !previous || page.conversations !== undefined || page.pageAck !== undefined) {
          return invalidPage();
        }
        const permit = asUuid(page.permit);
        const cursor = cursorToken(page.cursor);
        const shareReadReceipts = bool(page.shareReadReceipts);
        // Validate the ordinary route and session before touching the retiring
        // projection. After commit, admission still drains the live handoff.
        await fetchRecoveredChatPage(dispatch, { ...identity, permit, cursor, shareReadReceipts }, assertActive);
        onPromotionReady();
        assertActive();
        if (!await ChatRepository.promoteChatRecoverySnapshot(
          owner, previous, { ...common, pageIndex, permit, cursor, shareReadReceipts }, assertActive,
        )) throw new Error('chat_recovery_promotion_scope_changed');
        assertActive();
        return true;
      }
      if (page.stage !== 'snapshot' || !Array.isArray(page.conversations) || page.conversations.length > PAGE_SIZE_LIMIT ||
        page.permit !== undefined || page.cursor !== undefined) return invalidPage();
      const conversations = page.conversations.map((entry) => parseRecoveredConversation(entry, owner));
      if (new Set(conversations.map(({ peerId }) => peerId)).size !== conversations.length) return invalidPage();
      const pageAck = asUuid(page.pageAck);
      if (mode === 'advance' && pageAck === previous?.pageAck) return invalidPage();
      const checkpoint = { ...common, pageIndex, pageAck };
      if (!await ChatRepository.stageChatRecoverySnapshot(owner, previous, checkpoint, conversations, mode, assertActive)) {
        throw new Error('chat_recovery_snapshot_scope_changed');
      }
      assertActive();
      previous = checkpoint;
    } finally {
      clearTimeout(timer);
    }
  }
  return false;
}

export function parseRecoveredMutationPage(
  value: unknown, ownerUserId: string, feed: ChatRecoveredFeed,
): RecoveredChatMutationPage {
  const page = asRecord(value);
  if (page.generationId !== feed.generationId || page.targetId !== feed.targetId ||
    !Array.isArray(page.entries) || page.entries.length > PAGE_SIZE_LIMIT ||
    !Array.isArray(page.conversations) || page.conversations.length > PAGE_SIZE_LIMIT) return invalidPage();
  const { messageIds, keys } = validateEvents(page.events, 'live');
  const entries = page.entries.map((entry) => parseEntry(entry, ownerUserId));
  const ids = new Set(entries.map(({ messageId }) => messageId));
  const nextCursor = cursorToken(page.nextCursor);
  const hasMore = bool(page.hasMore);
  if (ids.size !== entries.length || ids.size !== messageIds.size || [...messageIds].some((id) => !ids.has(id)) ||
    (keys.length ? nextCursor === feed.cursor : hasMore || nextCursor !== feed.cursor) ||
    keys.some((key) => key.split(':')[0] !== keys[0].split(':')[0])) return invalidPage();

  const conversations = page.conversations.map<RecoveredChatConversationChange>((value) => {
    const entry = asRecord(value);
    if (entry.removed !== true) return parseRecoveredConversation(entry, ownerUserId);
    const peerId = asUuid(entry.peerId);
    if (peerId === ownerUserId || Object.keys(entry).length !== 2) return invalidPage();
    return { peerId, removed: true };
  });
  if (new Set(conversations.map(({ peerId }) => peerId)).size !== conversations.length) return invalidPage();
  return { entries, conversations, nextCursor, hasMore };
}

async function fetchRecoveredChatPage(
  dispatch: ChatOwnerProbe, feed: ChatRecoveredFeed, assertActive: () => void,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PAGE_TIMEOUT_MS);
  try {
    assertActive();
    const { data, error } = await dispatch.client.rpc('rpc_chat_mutation_page_v2' as never, {
      p_generation_id: feed.generationId, p_target_id: feed.targetId, p_permit: feed.permit,
      p_cursor: feed.cursor, p_limit: PAGE_SIZE_LIMIT,
    } as never).abortSignal(controller.signal);
    assertActive();
    if (error) throw new Error('chat_recovered_feed_request_failed');
    return parseRecoveredMutationPage(data, dispatch.ownerUserId, feed);
  } finally {
    clearTimeout(timer);
  }
}

/** Apply the scoped ordinary feed and its signed cursor in one transaction. */
export async function drainRecoveredChatFeed(
  dispatch: ChatOwnerProbe, identity: ChatGenerationIdentity, assertActive: () => void,
  onApplied?: (page: RecoveredChatMutationPage) => void,
) {
  const owner = dispatch.ownerUserId;
  let feed = await ChatRepository.getRecoveredFeed(owner);
  assertActive();
  if (!feed || feed.generationId !== identity.generationId || feed.targetId !== identity.targetId) {
    throw new Error('chat_recovered_feed_scope_changed');
  }
  for (let index = 0; index < PAGES_PER_RUN; index += 1) {
    const page = await fetchRecoveredChatPage(dispatch, feed, assertActive);
    if (page.entries.length || page.conversations.length) {
      if (!await ChatRepository.applyRecoveredMutationPage(owner, feed, page, assertActive)) {
        throw new Error('chat_recovered_feed_scope_changed');
      }
      assertActive();
      feed = { ...feed, cursor: page.nextCursor };
      onApplied?.(page);
    }
    if (!page.hasMore) return { feed, hasMore: false };
  }
  return { feed, hasMore: true };
}
