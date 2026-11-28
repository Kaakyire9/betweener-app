/* global __dirname */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { compileFunction } = require('node:vm');
const ts = require('typescript');

const ownerId = 'fixture-owner';
const otherOwnerId = 'fixture-other-owner';
const peerId = 'fixture-peer';
const localId = 'temp-text-fixture';
const clientMessageId = localId;
const threadId = 'fixture-thread';
const messageText = 'A pending message that survives reconnect.';
const maintenanceCode = 'CHAT_MAINTENANCE_HELD';

function compileModule(relativePath) {
  const filename = path.resolve(__dirname, '..', relativePath);
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  return compileFunction(outputText, ['require', 'exports', '__DEV__', 'setTimeout', 'clearTimeout', 'Date'], { filename });
}

function evaluateModule(load, imports, now = Date) {
  const exports = {};
  load((name) => imports[name] ?? Object.freeze({}), exports, false, () => 1, () => {}, now);
  return exports;
}

const loadService = compileModule('lib/chat/outbox/chat-outbox-service.ts');
const canonicalReceipts = evaluateModule(compileModule('lib/chat/canonical-receipts.ts'), {});
const gifProvider = evaluateModule(compileModule('lib/chat/expressions/chat-gif-provider.ts'), {});
const outboxModel = evaluateModule(compileModule('lib/chat/outbox/chat-outbox-model.ts'), {
  '@/lib/chat/canonical-receipts': canonicalReceipts,
  '@/lib/chat/expressions/chat-gif-provider': gifProvider,
});
const flushGate = evaluateModule(compileModule('lib/chat/outbox/chat-outbox-flush-gate.ts'), {});
const guardedStatus = evaluateModule(compileModule('lib/chat/outbox/chat-guarded-status.ts'), {});
const attachmentErrors = evaluateModule(compileModule('lib/chat/attachments/chat-attachment-error.ts'), {});
const guardPresentation = evaluateModule(compileModule('lib/chat/moderation/chat-guard-error-presentation.ts'), {});

class FunctionsFetchError extends Error {}
class FunctionsHttpError extends Error {}
class FunctionsRelayError extends Error {}
class ChatAttachmentFunctionError extends Error {}

function createFixture(overrides, {
  signedIn = true, online = true, staging = false, afterRead, initialState = 'never_claimed',
  messageType = 'text', providerMedia = null,
} = {}) {
  let now = Date.parse('2026-11-23T00:00:00.000Z');
  let row = {
    id: localId,
    local_message_id: localId,
    thread_id: threadId,
    owner_user_id: ownerId,
    status: 'queued',
    attempt_count: 0,
    max_attempts: 3,
    error_code: null,
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
    payload_json: JSON.stringify({
      kind: 'chat_text_send', senderId: ownerId, receiverId: peerId, clientMessageId, text: messageText,
      messageType, providerMedia,
      guardedDeliveryState: initialState,
    }),
    ...overrides,
  };
  let projection = null;
  let hasDraft = true;
  let activeOwner = signedIn ? ownerId : null;
  let session = 0;
  let loseNextAcknowledgement = false;
  let loseNextBeforeCommit = false;
  let rejectNextBeforeCommit;
  let failCanonicalLookup = false;
  let retireSessionAfterNextCommit = false;
  let holdAfterNextCommit = false;
  let maintenanceHeld = false;
  const requests = [];
  const lookups = [];
  const accepted = new Map();
  const writes = [];
  let lastOwnerFence;
  const active = (owner, generation) => owner === activeOwner && generation === session;
  const inScope = (owner, id) => owner === row.owner_user_id && id === row.local_message_id;
  const matchesSnapshot = (snapshot) => [
    'id', 'local_message_id', 'thread_id', 'owner_user_id', 'status', 'attempt_count', 'max_attempts',
    'error_code', 'error_message', 'next_retry_at', 'payload_json',
  ].every((field) => snapshot[field] === row[field]) && !row.recovery_quarantined;
  const changeGuardState = (payload, state) =>
    JSON.stringify({ ...JSON.parse(payload), guardedDeliveryState: state });
  const accept = () => {
    if (!accepted.has(clientMessageId)) {
      accepted.set(clientMessageId, {
        id: 'fixture-canonical-id', sender_id: ownerId, receiver_id: peerId, client_message_id: clientMessageId,
        text: messageText, created_at: new Date(now).toISOString(),
      });
    }
  };
  const messages = {
    select() {
      const filters = {};
      const query = {
        eq(column, value) { filters[column] = value; return query; },
        maybeSingle() { return query; },
        async overrideTypes() {
          lookups.push(filters);
          assert.deepEqual(filters, { sender_id: ownerId, receiver_id: peerId, client_message_id: clientMessageId });
          if (failCanonicalLookup) return { data: null, error: new Error('canonical read unavailable') };
          return { data: accepted.get(clientMessageId) ?? null, error: null };
        },
      };
      return query;
    },
  };
  const client = {
    from(table) { assert.equal(table, 'messages'); return messages; },
    functions: {
      async invoke(route, { body }) {
        assert.equal(route, 'private-message-guard-send');
        assert.equal(activeOwner, ownerId);
        assert.equal(row.status, 'sending');
        assert.equal(body.clientMessageId, clientMessageId);
        assert.equal(body.text, messageText);
        assert.equal(body.receiverId, peerId);
        assert.equal(body.messageType, messageType);
        assert.deepEqual(body.providerMedia, providerMedia);
        requests.push(body);
        if (loseNextBeforeCommit) {
          loseNextBeforeCommit = false;
          return { data: null, error: new FunctionsFetchError('transport failed before commit') };
        }
        if (rejectNextBeforeCommit) {
          const code = rejectNextBeforeCommit;
          rejectNextBeforeCommit = undefined;
          return { data: { ok: false, code }, error: null };
        }
        accept();
        if (retireSessionAfterNextCommit) {
          retireSessionAfterNextCommit = false;
          activeOwner = otherOwnerId;
          session++;
        }
        if (loseNextAcknowledgement) {
          loseNextAcknowledgement = false;
          return { data: null, error: new FunctionsFetchError('response lost after commit') };
        }
        if (holdAfterNextCommit) {
          holdAfterNextCommit = false;
          throw Object.assign(new Error(maintenanceCode), { code: maintenanceCode });
        }
        return { data: { ok: true, message: accepted.get(body.clientMessageId) }, error: null };
      },
    },
  };
  const ChatRepository = {
    async getOutboxItem(requestOwnerId, requestLocalId) {
      if (!inScope(requestOwnerId, requestLocalId)) return null;
      const snapshot = row;
      if (afterRead) {
        row = { ...snapshot, ...afterRead(snapshot) };
        afterRead = undefined;
      }
      return snapshot;
    },
    async markOutboxItemStatus(requestOwnerId, requestLocalId, status, error, options, ownerFence) {
      writes.push({ requestOwnerId, requestLocalId, status, error, expectedItem: options?.expectedItem, ownerFence });
      ownerFence?.();
      if (!inScope(requestOwnerId, requestLocalId) || ['sent', 'cancelled'].includes(row.status)) return false;
      if (options?.expectedItem && !matchesSnapshot(options.expectedItem)) return false;
      row = {
        ...row,
        status,
        error_code: error?.code ?? null,
        error_message: error?.message ?? null,
        next_retry_at: options?.nextRetryAt ?? null,
        attempt_count: row.attempt_count - Number(Boolean(options?.returnClaimedAttempt)),
        payload_json: options?.guardedDeliveryState
          ? changeGuardState(row.payload_json, options.guardedDeliveryState)
          : row.payload_json,
      };
      return true;
    },
    async markOutboxItemAttempting(item, ownerFence) {
      ownerFence();
      if (!matchesSnapshot(item) || row.status !== 'queued' || row.attempt_count >= row.max_attempts) return false;
      row = {
        ...row, status: 'sending', attempt_count: row.attempt_count + 1,
        payload_json: changeGuardState(row.payload_json, 'uncertain'),
        error_code: null, error_message: null, next_retry_at: null,
      };
      return true;
    },
    async settleOutboxMessage(owner, thread, id, message, ownerFence, expectedItem) {
      ownerFence();
      assert.equal(thread, threadId);
      assert.equal(inScope(owner, id), true);
      if (expectedItem && !matchesSnapshot(expectedItem)) return false;
      row = { ...row, status: 'sent', error_code: null, next_retry_at: null };
      projection = message;
      hasDraft = false;
      return true;
    },
    async getPendingOutboxItems(owner, { recoverInterrupted = false, eligibleAt } = {}) {
      if (owner !== row.owner_user_id || (row.next_retry_at && Date.parse(eligibleAt ?? new Date(now)) < Date.parse(row.next_retry_at))) return [];
      return row.status === 'queued' || (recoverInterrupted && row.status === 'sending') ? [row] : [];
    },
    async getFailedOutboxItems() { return []; },
    async purgeTerminalOutboxItems() {},
    async getNextQueuedOutboxRetryAt() { return row.next_retry_at ?? null; },
    async requeueOutboxItem() {
      assert.fail('Guarded retry must not use the legacy counter-resetting operation');
    },
    async requeueGuardedOutboxItem(expectedItem, ownerFence) {
      ownerFence?.();
      if (!matchesSnapshot(expectedItem) || !['queued', 'failed'].includes(row.status) ||
          (JSON.parse(row.payload_json).guardedDeliveryState === 'rejected' &&
            row.attempt_count >= row.max_attempts)) return false;
      row = { ...row, status: 'queued', next_retry_at: null };
      return true;
    },
    async cancelGuardedOutboxItem(expectedItem, discardFailedLocally, ownerFence) {
      writes.push({ expectedItem, ownerFence });
      ownerFence?.();
      if (!matchesSnapshot(expectedItem)) return false;
      const state = JSON.parse(row.payload_json).guardedDeliveryState;
      const neverClaimed = state === 'never_claimed' && row.attempt_count === 0 && row.error_code === null;
      const rejected = state === 'rejected';
      if (!(row.status === 'queued' && neverClaimed) &&
          !(row.status === 'failed' && rejected && discardFailedLocally) &&
          !(row.status === 'cancelled' && (neverClaimed || rejected))) return false;
      row = { ...row, status: 'cancelled' };
      hasDraft = false;
      return true;
    },
  };
  const imports = {
    '@/lib/chat/local/chat-db': { ChatRepository },
    '@/lib/chat/outbox/chat-outbox-dispatch': {
      beginChatOutboxDispatch: (owner) => {
        const generation = session;
        if (!active(owner, generation)) return null;
        const isCurrent = () => active(owner, generation);
        const assertActive = () => { if (!isCurrent()) throw Error('stale fixture session'); };
        lastOwnerFence = assertActive;
        return { ownerUserId: owner, client, isCurrent, assertActive };
      },
    },
    '@/lib/chat/outbox/chat-outbox-flush-gate': flushGate,
    '@/lib/chat/outbox/chat-guarded-status': guardedStatus,
    '@/lib/chat/outbox/chat-outbox-model': outboxModel,
    '@/lib/chat/canonical-receipts': canonicalReceipts,
    '@/lib/chat/attachment-lifecycle': { ChatAttachmentFunctionError },
    '@/lib/chat/attachments/chat-attachment-error': attachmentErrors,
    '@/lib/chat/expressions/chat-gif-provider': gifProvider,
    '@/lib/chat/moderation/chat-guard-error-presentation': guardPresentation,
    '@/lib/chat/chat-maintenance': {
      CHAT_MAINTENANCE_HELD: maintenanceCode,
      CHAT_MAINTENANCE_RETRY_MS: 30_000,
      hasStagingChatMaintenance: () => staging,
      isStagingChatWriteHeld: async () => maintenanceHeld,
      skipStagingTextMaintenancePreflight: () => false,
      isChatMaintenanceError: (error) => error?.code === maintenanceCode,
    },
    '@/lib/telemetry/sentry': { captureException(error) { throw error; }, captureMessage() {} },
    '@supabase/supabase-js': { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError },
    '@react-native-community/netinfo': { fetch: async () => ({ isConnected: online }) },
  };
  class FixtureDate extends Date {
    constructor(value = now) { super(value); }
    static now() { return now; }
  }
  const instantiate = () => evaluateModule(loadService, imports, FixtureDate).ChatOutboxService;
  let service = instantiate();
  return {
    cancel: (options, owner = ownerId) => service.cancelMessage(owner, localId, options),
    flush: (owner = ownerId) => service.flushPending(owner),
    retry: (owner = ownerId) => service.retryMessage(owner, localId, { flush: false }),
    restart() { row = structuredClone(row); service = instantiate(); },
    switchOwner(owner) { activeOwner = owner; session++; },
    loseAcknowledgement() { loseNextAcknowledgement = true; },
    loseBeforeCommit() { loseNextBeforeCommit = true; },
    rejectBeforeCommit(code) { rejectNextBeforeCommit = code; },
    approveModeratedMessage: accept,
    hideCanonicalDuringLookup() { failCanonicalLookup = true; },
    restoreCanonicalLookup() { failCanonicalLookup = false; },
    retireAfterCommit() { retireSessionAfterNextCommit = true; },
    holdAfterCommit() { holdAfterNextCommit = true; },
    setMaintenanceHeld(value) { maintenanceHeld = value; },
    advance(milliseconds) { now += milliseconds; },
    read: () => row,
    hasDraft: () => hasDraft,
    projection: () => projection,
    accepted,
    requests,
    lookups,
    writes,
    get assertActive() { return lastOwnerFence; },
  };
}

test('an unattempted queued text can be cancelled even when offline', async () => {
  const fixture = createFixture({}, { online: false });
  const queued = fixture.read();
  assert.equal(await fixture.cancel(), true);
  assert.equal(fixture.read().status, 'cancelled');
  assert.equal(fixture.writes[0].expectedItem, queued);
  assert.equal(fixture.hasDraft(), false);
  fixture.restart();
  assert.equal(fixture.hasDraft(), false);
});

test('without the current owner session, neither cancel nor retry changes a queued draft', async () => {
  const fixture = createFixture({}, { signedIn: false });
  const pending = fixture.read();
  assert.equal(await fixture.cancel(), false);
  assert.equal((await fixture.retry()).requeued, false);
  fixture.switchOwner(otherOwnerId);
  assert.equal(await fixture.cancel(), false);
  assert.equal((await fixture.retry()).requeued, false);
  assert.equal(await fixture.cancel(undefined, otherOwnerId), false);
  assert.equal((await fixture.retry(otherOwnerId)).requeued, false);
  assert.deepEqual(fixture.read(), pending);
  assert.equal(fixture.hasDraft(), true);
});

test('claiming the text after the cancellation read leaves the active request intact', async () => {
  const fixture = createFixture({}, { afterRead: () => ({ status: 'sending', attempt_count: 1 }) });
  assert.equal(await fixture.cancel(), false);
  assert.equal(fixture.read().status, 'sending');
  assert.equal(fixture.writes[0].expectedItem.status, 'queued');
  assert.equal(fixture.writes[0].ownerFence, fixture.assertActive);
  assert.equal(fixture.hasDraft(), true);
});

test('a same-timestamp claim then hold invalidates the snapshot and leaves the draft visible', async () => {
  const fixture = createFixture({}, {
    afterRead: (snapshot) => ({
      status: 'queued',
      attempt_count: 1,
      error_code: maintenanceCode,
      payload_json: JSON.stringify({ ...JSON.parse(snapshot.payload_json), guardedDeliveryState: 'uncertain' }),
    }),
  });
  const stamp = fixture.read().updated_at;
  assert.equal(await fixture.cancel(), false);
  assert.equal(fixture.read().updated_at, stamp);
  assert.equal(fixture.read().error_code, maintenanceCode);
  assert.equal(fixture.hasDraft(), true);
});

test('legacy rows cannot prove they were never claimed from a zero count alone', async () => {
  const fixture = createFixture(undefined, { initialState: null });
  assert.equal(await fixture.cancel(), false);
  assert.equal(fixture.read().status, 'queued');
  assert.equal(fixture.hasDraft(), true);
});

test('active, previously attempted and ambiguous maintenance sends cannot report a successful cancellation', async () => {
  for (const state of [
    { status: 'sending', attempt_count: 1 },
    { status: 'queued', attempt_count: 1 },
    { status: 'queued', attempt_count: 0, error_code: 'CHAT_MAINTENANCE_HELD' },
  ]) {
    const fixture = createFixture(state, { initialState: 'uncertain' });
    assert.equal(await fixture.cancel(), false);
    assert.equal(fixture.read().status, state.status);
    assert.equal(fixture.hasDraft(), true);
  }
});

test('a proven rejection is removable locally only with explicit discard intent', async () => {
  const fixture = createFixture(
    { status: 'failed', attempt_count: 1, error_code: 'MESSAGING_BLOCKED' },
    { initialState: 'rejected' },
  );
  const failed = fixture.read();
  assert.equal(await fixture.cancel(), false);
  assert.equal(await fixture.cancel({ discardFailedLocally: true }), true);
  assert.equal(fixture.read().status, 'cancelled');
  assert.equal(fixture.writes.at(-1).expectedItem, failed);
  assert.equal(fixture.read().payload_json, failed.payload_json);
  assert.equal(fixture.hasDraft(), false);
});

test('explicit retry of a proven rejection preserves both the rejection evidence and the budget', async () => {
  const fixture = createFixture(
    { status: 'failed', attempt_count: 2, error_code: 'MESSAGING_BLOCKED' },
    { initialState: 'rejected' },
  );
  assert.equal((await fixture.retry()).requeued, true);
  assert.equal(fixture.read().attempt_count, 2);
  assert.equal(fixture.read().max_attempts, 3);
  assert.equal(JSON.parse(fixture.read().payload_json).guardedDeliveryState, 'rejected');
  assert.equal(await fixture.cancel({ discardFailedLocally: true }), false);
  assert.equal((await fixture.flush()).sentCount, 1);
  assert.equal(fixture.lookups.length, 1);
  assert.equal(fixture.requests[0].clientMessageId, clientMessageId);
  assert.equal(fixture.read().attempt_count, 3);
});

test('authoritative first-send rejection can retire text, mood sticker and provider GIF drafts', async () => {
  for (const [messageType, providerMedia] of [
    ['text', null],
    ['mood_sticker', null],
    ['provider_expression', {
      schemaVersion: 1, provider: 'giphy', providerMediaId: 'fixture_gif',
      title: 'Fixture GIF', width: 64, height: 64, kind: 'giphy_gif',
    }],
  ]) {
    const fixture = createFixture(undefined, { messageType, providerMedia });
    fixture.rejectBeforeCommit('MESSAGING_TEMPORARILY_RESTRICTED');
    assert.equal((await fixture.flush()).sentCount, 0);
    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.read().status, 'failed');
    assert.equal(JSON.parse(fixture.read().payload_json).guardedDeliveryState, 'rejected');
    fixture.restart();
    assert.equal(await fixture.cancel({ discardFailedLocally: true }), true);
    assert.equal(fixture.hasDraft(), false);
  }
});

test('a safety review remains visible without replay until exact canonical approval is found', async () => {
  const fixture = createFixture();
  fixture.rejectBeforeCommit('MESSAGE_REVIEW_REQUIRED');
  assert.equal((await fixture.flush()).sentCount, 0);
  assert.equal(fixture.read().status, 'queued');
  assert.equal(fixture.read().error_code, guardedStatus.CHAT_GUARDED_RECONCILE_ONLY);
  assert.equal(await fixture.cancel({ discardFailedLocally: true }), false);
  assert.equal(fixture.hasDraft(), true);
  fixture.restart();
  fixture.advance(3_600_001);
  assert.equal((await fixture.flush()).sentCount, 0);
  assert.equal(fixture.requests.length, 1);
  fixture.approveModeratedMessage();
  fixture.advance(3_600_001);
  assert.equal((await fixture.flush()).sentCount, 1);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.projection().local_id, clientMessageId);
});

test('an already-cancelled row with persisted proof can idempotently clear the same local draft after restart', async () => {
  const fixture = createFixture({ status: 'cancelled' });
  fixture.restart();
  assert.equal(fixture.hasDraft(), true);
  assert.equal(await fixture.cancel({ discardFailedLocally: true }), true);
  assert.equal(fixture.read().status, 'cancelled');
  assert.equal(fixture.hasDraft(), false);
  assert.deepEqual(fixture.requests, []);
});

test('a legacy markerless cancellation cannot prove a remaining draft is safe to remove', async () => {
  const fixture = createFixture({ status: 'cancelled' }, { initialState: null });
  fixture.restart();
  assert.equal(await fixture.cancel({ discardFailedLocally: true }), false);
  assert.equal(fixture.hasDraft(), true);
  assert.deepEqual(fixture.requests, []);
});

test('a canonical server acknowledgement settles the same client id and denies later cancellation', async () => {
  const fixture = createFixture();
  assert.equal((await fixture.flush()).sentCount, 1);
  assert.equal(await fixture.cancel(), false);
  assert.equal(fixture.read().status, 'sent');
  assert.equal(fixture.projection().id, 'fixture-canonical-id');
  assert.equal(fixture.projection().local_id, clientMessageId);
  assert.equal(fixture.projection().owner_user_id, ownerId);
  assert.equal(fixture.requests.length, 1);
});

test('lost post-commit acknowledgement preserves the draft and retry budget through restart and owner switch', async () => {
  const fixture = createFixture();
  const payload = JSON.parse(fixture.read().payload_json);
  fixture.loseAcknowledgement();
  assert.equal((await fixture.flush()).sentCount, 0);
  const pending = fixture.read();
  assert.equal(pending.status, 'queued');
  assert.equal(pending.attempt_count, 1);
  assert.equal(pending.max_attempts, 3);
  assert.deepEqual(JSON.parse(pending.payload_json), { ...payload, guardedDeliveryState: 'uncertain' });
  assert.equal(await fixture.cancel(), false);
  assert.equal(fixture.projection(), null);
  assert.equal(fixture.hasDraft(), true);

  fixture.restart();
  fixture.switchOwner(otherOwnerId);
  assert.equal(await fixture.cancel(undefined, otherOwnerId), false);
  assert.equal((await fixture.flush(otherOwnerId)).attemptedCount, 0);
  assert.equal((await fixture.flush()).attemptedCount, 0);
  assert.deepEqual(fixture.read(), pending);
  fixture.switchOwner(ownerId);
  assert.equal((await fixture.flush()).attemptedCount, 0);
  fixture.advance(6_000);
  assert.equal(await fixture.cancel(), false);
  assert.equal((await fixture.flush()).sentCount, 1);
  assert.equal(fixture.lookups.length, 1);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.projection().local_id, clientMessageId);
  assert.equal(fixture.projection().body, messageText);
});

test('a post-commit lookup outage leaves the draft uncertain without a second guarded dispatch', async () => {
  const fixture = createFixture();
  fixture.loseAcknowledgement();
  assert.equal((await fixture.flush()).sentCount, 0);
  fixture.restart();
  fixture.advance(6_000);
  fixture.hideCanonicalDuringLookup();
  assert.equal(await fixture.cancel(), false);
  assert.equal((await fixture.flush()).sentCount, 0);
  assert.equal(fixture.lookups.length, 1);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.read().attempt_count, 1);
  assert.equal(fixture.hasDraft(), true);
  fixture.restoreCanonicalLookup();
  fixture.advance(3_600_001);
  assert.equal((await fixture.flush()).sentCount, 1);
  assert.equal(fixture.lookups.length, 2);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.accepted.size, 1);
  assert.equal(fixture.projection().local_id, clientMessageId);
});

test('a successful empty lookup allows a bounded retry under the original message ID', async () => {
  const fixture = createFixture();
  fixture.loseBeforeCommit();
  await fixture.flush();
  assert.equal(fixture.read().attempt_count, 1);
  assert.equal(fixture.accepted.size, 0);
  fixture.restart();
  fixture.advance(3_600_001);
  assert.equal((await fixture.flush()).sentCount, 1);
  assert.equal(fixture.lookups.length, 1);
  assert.equal(fixture.requests.length, 2);
  assert.deepEqual(fixture.requests[1], fixture.requests[0]);
  assert.equal(fixture.read().attempt_count, 2);
  assert.equal(fixture.accepted.size, 1);
});

test('an empty lookup cannot reopen an exhausted budget or retire the draft', async () => {
  const fixture = createFixture({ status: 'sending', attempt_count: 3 }, { initialState: 'uncertain' });
  fixture.restart();
  assert.equal((await fixture.flush()).sentCount, 0);
  assert.equal(fixture.lookups.length, 1);
  assert.deepEqual(fixture.requests, []);
  assert.equal(fixture.hasDraft(), true);
  assert.equal(fixture.read().attempt_count, 3);
  assert.notEqual(fixture.read().status, 'failed');
});

test('an interrupted sending row parks before a queued retry can claim the next attempt', async () => {
  const fixture = createFixture({ status: 'sending', attempt_count: 1 }, { initialState: 'uncertain' });
  fixture.restart();
  assert.equal((await fixture.flush()).sentCount, 0);
  assert.equal(fixture.read().status, 'queued');
  assert.equal(fixture.lookups.length, 1);
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.read().attempt_count, 1);
  fixture.advance(3_600_001);
  assert.equal((await fixture.flush()).sentCount, 1);
  assert.equal(fixture.lookups.length, 2);
  assert.equal(fixture.requests[0].clientMessageId, clientMessageId);
  assert.equal(fixture.read().attempt_count, 2);
});

test('overlapping flushes consume one active logical attempt', async () => {
  const fixture = createFixture();
  await Promise.all([fixture.flush(), fixture.flush(), fixture.flush()]);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.read().attempt_count, 1);
  assert.equal(fixture.read().status, 'sent');
});

test('manual retry preserves claim history and cannot make a send eligible for cancellation', async () => {
  const fixture = createFixture();
  fixture.loseAcknowledgement();
  await fixture.flush();
  assert.equal(fixture.accepted.size, 1);
  assert.equal(await fixture.cancel(), false);
  const claimed = fixture.read();
  assert.equal((await fixture.retry()).requeued, true);
  assert.equal(fixture.read().attempt_count, 1);
  assert.equal(fixture.read().max_attempts, 3);
  assert.equal(fixture.read().payload_json, claimed.payload_json);
  assert.equal(fixture.read().error_code, claimed.error_code);
  assert.equal(await fixture.cancel(), false);
  assert.equal(fixture.read().status, 'queued');
  assert.equal((await fixture.flush()).sentCount, 1);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.accepted.get(clientMessageId).text, messageText);
});

test('an interrupted final attempt retains the persisted three-attempt limit across restart and manual retry', async () => {
  const fixture = createFixture({ attempt_count: 2, max_attempts: 3 }, { initialState: 'uncertain' });
  fixture.retireAfterCommit();
  assert.equal((await fixture.flush()).sentCount, 0);
  assert.equal(fixture.read().status, 'sending');
  assert.equal(fixture.read().attempt_count, 3);
  assert.equal(await fixture.cancel(undefined, otherOwnerId), false);
  fixture.restart();
  fixture.switchOwner(ownerId);
  fixture.hideCanonicalDuringLookup();
  assert.equal(await fixture.cancel(), false);
  assert.equal((await fixture.flush()).sentCount, 0);
  assert.equal(fixture.read().attempt_count, 3);
  assert.equal(fixture.read().max_attempts, 3);
  await fixture.retry();
  assert.equal((await fixture.flush()).sentCount, 0);
  assert.equal(fixture.read().attempt_count, 3);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.hasDraft(), true);
  assert.equal(fixture.accepted.size, 1);
});

test('a late maintenance hold preserves the claim and lookup reconciles it after maintenance', async () => {
  const fixture = createFixture(undefined, { staging: true });
  fixture.holdAfterCommit();
  assert.equal((await fixture.flush()).sentCount, 0);
  assert.equal(fixture.read().status, 'queued');
  assert.equal(fixture.read().error_code, maintenanceCode);
  assert.equal(fixture.read().attempt_count, 1);
  assert.equal(JSON.parse(fixture.read().payload_json).guardedDeliveryState, 'uncertain');
  assert.equal(await fixture.cancel(), false);
  assert.equal(fixture.hasDraft(), true);
  const held = fixture.read();
  fixture.restart();
  fixture.advance(3_600_001);
  fixture.setMaintenanceHeld(true);
  assert.equal((await fixture.flush()).attemptedCount, 0);
  assert.deepEqual(fixture.read(), held);
  assert.deepEqual(fixture.lookups, []);
  fixture.setMaintenanceHeld(false);
  assert.equal((await fixture.flush()).sentCount, 1);
  assert.equal(fixture.requests.length, 1);
});
