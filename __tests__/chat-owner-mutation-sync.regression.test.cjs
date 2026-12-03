const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const recovery = require('../lib/chat/sync/chat-mutation-recovery.ts');

const owner = 'aa150000-0000-4000-8000-000000000001';
const peer = 'aa150000-0000-4000-8000-000000000002';
const wrongPeer = 'aa150000-0000-4000-8000-000000000003';
const seen = 'aa150000-0000-4000-8000-000000000004';
const elsewhere = 'aa150000-0000-4000-8000-000000000005';
const generation = {
  generationId: 'aa150000-0000-4000-8000-000000000006',
  targetId: 'aa150000-0000-4000-8000-000000000007',
};

const createWorkerFixture = ({ initialCursor = '0:0', discover = () => generation, feedError = null, fetchFeed,
  recoveredDrain,
} = {}) => {
  const exports = {};
  const pendingTimers = new Map();
  const scheduledDelays = [];
  let nextTimer = 0;
  let cursor = initialCursor;
  let stored;
  let permitted = false;
  let verificationCount = 0;
  const feedRequests = [];
  const eventRows = [seen, elsewhere].map((messageId, index) =>
    ({ peerId: peer, messageId, txid: '987654321', eventId: String(index + 1) }));
  const client = {
    async rpc(name, args) {
      if (name === 'rpc_chat_private_seen') return { data: [{ message_id: seen }], error: null };
      assert.equal(name, 'rpc_chat_mutation_page');
      feedRequests.push(args.p_limit);
      if (feedError) return { data: null, error: feedError };
      if (fetchFeed) return { data: await fetchFeed(args), error: null };
      return { data: { events: eventRows.slice(0, args.p_limit), hasMore: false }, error: null };
    },
    from(table) {
      assert.ok(['messages', 'message_reactions'].includes(table));
      const data = table === 'messages'
        ? [
          { id: seen, sender_id: peer, receiver_id: owner, is_read: false, recipient_read_at: null },
          { id: elsewhere, sender_id: wrongPeer, receiver_id: owner, is_read: false, recipient_read_at: null },
        ]
        : [{ message_id: seen, user_id: owner, emoji: '❤️' }];
      const query = {
        select: () => query,
        in: () => query,
        order: () => query,
        then: (resolve, reject) => Promise.resolve({ data, error: null }).then(resolve, reject),
      };
      return query;
    },
  };
  const imports = {
    '@/constants/chat': { MESSAGE_SELECT_FIELDS: '*', LEGACY_MESSAGE_SELECT_FIELDS: '*' },
    '@/lib/chat/delivery-receipts': { selectWithCanonicalReceipts: (fields, run) => run(fields) },
    '@/lib/chat/local/chat-db': { ChatRepository: {
      getMutationCursor: async (ownerId, scope) => {
        assert.equal(ownerId, owner);
        assert.equal(scope, generation);
        return cursor;
      },
      hasMutationBaseline: async (_ownerId, scope) => {
        assert.equal(scope, generation);
        return true;
      },
      applyMutationPage: async (page, scope) => {
        assert.equal(page.fromCursor, cursor);
        assert.equal(scope, generation);
        page.assertActive();
        stored = page;
        cursor = page.nextCursor;
        return true;
      },
    } },
    '@/lib/chat/local/chat-recovered-projection': {
      readRecoveredChatMessage(ownerId, messageJson) {
        assert.equal(ownerId, owner);
        return JSON.parse(messageJson);
      },
    },
    '@/lib/chat/message-mappers': {
      chatMessageToLocalRow: (ownerUserId, threadId, message) =>
        ({ ...message, owner_user_id: ownerUserId, thread_id: threadId }),
    },
    '@/lib/chat/outbox/chat-outbox-dispatch': {
      beginChatGenerationProbe: () => ({ ownerUserId: owner, sessionGeneration: 'fixture-session', isCurrent: () => true, client }),
      beginChatOutboxDispatch: () => ({ ownerUserId: owner, sessionGeneration: 'fixture-session', isCurrent: () => permitted, client }),
    },
    './chat-canonical-message': { mapCanonicalChatMessage: (row) => ({ ...row }) },
    './chat-generation-admission': {
      blockChatGenerationAdmission: () => { permitted = false; },
      getChatGenerationAdmission: () => ({ permitted }),
      getRecoveredChatGeneration: () => recoveredDrain && permitted ? { ...generation, permit: 'synthetic-permit' } : null,
      suspendChatGenerationAdmission: () => { permitted = false; },
      async verifyOwnerChatGeneration(probe, assertActive, beforeAdmission) {
        assert.equal(probe.ownerUserId, owner);
        assertActive();
        const next = await discover(++verificationCount);
        assertActive();
        if (next && !recoveredDrain) await beforeAdmission?.();
        assertActive();
        permitted = next !== null;
        return next;
      },
    },
    './chat-historical-recovery': { drainRecoveredChatFeed: recoveredDrain },
    './chat-mutation-recovery': recovery,
    './chat-sync-policy': { isMissingOptionalChatMediaColumnsError: () => false },
  };
  const source = readFileSync('lib/chat/sync/chat-owner-mutation-sync.ts', 'utf8');
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports,
    require(name) {
      assert.ok(Object.hasOwn(imports, name), name);
      return imports[name];
    },
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      pendingTimers.set(id, callback);
      scheduledDelays.push(delay);
      return id;
    },
    clearTimeout: (id) => pendingTimers.delete(id),
  });
  const worker = exports.startOwnerChatMutationSync(owner, () => true);
  let projected = false;
  const unsubscribe = exports.subscribeChatMutationProjection(owner, () => { projected = true; });
  return {
    worker, feedRequests, scheduledDelays,
    get cursor() { return cursor; },
    get stored() { return stored; },
    get verificationCount() { return verificationCount; },
    get projected() { return projected; },
    get ordered() { return exports.hasOrderedChatMutationFeed(owner); },
    get permitted() { return permitted; },
    async run({ resume = true } = {}) {
      if (resume) worker.resume();
      const [[timerId, run]] = pendingTimers;
      pendingTimers.delete(timerId);
      run();
      await new Promise(setImmediate);
    },
    close() { unsubscribe(); worker.stop(); },
  };
};

test('owner mutation worker reconciles exact-pair snapshots and applies private seen without public Read', async () => {
  const fixture = createWorkerFixture();
  try {
    await fixture.run();
    const { stored } = fixture;
    assert.equal(fixture.projected, true);
    assert.equal(fixture.ordered, true);
    assert.deepEqual(fixture.feedRequests, [1, 100]);
    assert.equal(fixture.verificationCount, 2);
    assert.equal(stored.upserts.length, 1);
    assert.equal(stored.upserts[0].id, seen);
    assert.equal(stored.upserts[0].thread_id, peer);
    assert.equal(stored.upserts[0].is_read, true);
    assert.equal(stored.upserts[0].recipient_read_at, null);
    assert.equal(stored.upserts[0].reactions[0].emoji, '❤️');
    assert.equal(stored.removals.length, 1);
    assert.equal(stored.removals[0].threadId, peer);
    assert.equal(stored.removals[0].messageId, elsewhere);
    assert.equal(fixture.cursor, '987654321:2');
  } finally {
    fixture.close();
  }
});

test('a recovered worker resumes exclusively on v2 and publishes only committed rows', async () => {
  let committed = false;
  const fixture = createWorkerFixture({ async recoveredDrain(dispatch, identity, assertActive, onApplied) {
    assert.equal(dispatch.ownerUserId, owner);
    assert.equal(identity, generation);
    assertActive();
    assert.equal(fixture.projected, false);
    committed = true;
    onApplied({ entries: [{ messageJson: JSON.stringify({ id: seen }) }] });
    return { hasMore: false };
  } });
  try {
    await fixture.run();
    assert.equal(committed, true);
    assert.equal(fixture.ordered, true);
    assert.equal(fixture.projected, true);
    assert.deepEqual(fixture.feedRequests, []);
  } finally {
    fixture.close();
  }
});

test('recovered foreground polling continues to pull v2 without a legacy Realtime wake-up', async () => {
  let recoveries = 0;
  const fixture = createWorkerFixture({ async recoveredDrain(_dispatch, _identity, assertActive) {
    assertActive();
    recoveries += 1;
    return { hasMore: false };
  } });
  try {
    await fixture.run();
    assert.equal(recoveries, 1);
    assert.deepEqual(fixture.scheduledDelays, [120, 30_000]);
    await fixture.run({ resume: false });
    assert.equal(recoveries, 2);
    assert.deepEqual(fixture.scheduledDelays, [120, 30_000, 30_000]);
    assert.deepEqual(fixture.feedRequests, []);
  } finally {
    fixture.close();
  }
});

test('a wake during an in-flight pull schedules a prompt follow-up', async () => {
  let release;
  let pulls = 0;
  const fixture = createWorkerFixture({ async recoveredDrain(_dispatch, _identity, assertActive) {
    pulls += 1;
    if (pulls === 1) await new Promise((resolve) => { release = resolve; });
    assertActive();
    return { hasMore: false };
  } });
  try {
    await fixture.run();
    assert.equal(pulls, 1);
    fixture.worker.wake();
    fixture.worker.wake();
    release();
    await new Promise(setImmediate);
    assert.deepEqual(fixture.scheduledDelays, [120, 120]);
    await fixture.run({ resume: false });
    assert.equal(pulls, 2);
    assert.deepEqual(fixture.scheduledDelays, [120, 120, 500]);
  } finally {
    fixture.close();
  }
});

test('a wake causes bounded rechecks before returning to normal idle polling', async () => {
  let pulls = 0;
  const fixture = createWorkerFixture({ async recoveredDrain(_dispatch, _identity, assertActive) {
    pulls += 1;
    assertActive();
    return { hasMore: false };
  } });
  try {
    await fixture.run();
    fixture.worker.wake();
    for (let i = 0; i < 4; i += 1) await fixture.run({ resume: false });
    assert.equal(pulls, 5);
    assert.deepEqual(fixture.scheduledDelays, [120, 30_000, 120, 500, 1_500, 4_000, 30_000]);
  } finally {
    fixture.close();
  }
});

test('a recheck picks up a mutation that was hidden behind the transaction horizon', async () => {
  let visible = false;
  const fixture = createWorkerFixture({ fetchFeed: async (args) => ({
    events: visible && args.p_after_txid === '0' && args.p_limit > 1
      ? [{ peerId: peer, messageId: seen, txid: '987654321', eventId: '1' }]
      : [],
    hasMore: false,
  }) });
  try {
    await fixture.run();
    fixture.worker.wake();
    await fixture.run({ resume: false });
    assert.equal(fixture.cursor, '0:0');
    assert.equal(fixture.projected, false);
    visible = true;
    await fixture.run({ resume: false });
    assert.equal(fixture.cursor, '987654321:1');
    assert.equal(fixture.projected, true);
  } finally {
    fixture.close();
  }
});

test('suspension cancels wake rechecks before resuming in a fresh scope', async () => {
  const fixture = createWorkerFixture({ async recoveredDrain(_dispatch, _identity, assertActive) {
    assertActive();
    return { hasMore: false };
  } });
  try {
    await fixture.run();
    fixture.worker.wake();
    fixture.worker.suspend();
    await fixture.run();
    assert.deepEqual(fixture.scheduledDelays, [120, 30_000, 120, 120, 30_000]);
  } finally {
    fixture.close();
  }
});

test('a wake interrupts an idle poll without starting duplicate pulls', async () => {
  let pulls = 0;
  const fixture = createWorkerFixture({ async recoveredDrain(_dispatch, _identity, assertActive) {
    pulls += 1;
    assertActive();
    return { hasMore: false };
  } });
  try {
    await fixture.run();
    assert.equal(pulls, 1);
    fixture.worker.wake();
    fixture.worker.wake();
    assert.deepEqual(fixture.scheduledDelays, [120, 30_000, 120]);
    await fixture.run({ resume: false });
    assert.equal(pulls, 2);
  } finally {
    fixture.close();
  }
});

test('the worker leaves the old 13337:63 checkpoint untouched while generation recovery is blocked', async () => {
  const fixture = createWorkerFixture({ initialCursor: '13337:63', discover: () => null });
  try {
    await fixture.run();
    assert.equal(fixture.cursor, '13337:63');
    assert.deepEqual(fixture.feedRequests, []);
    assert.equal(fixture.ordered, false);
    assert.equal(fixture.projected, false);
  } finally {
    fixture.close();
  }
});

test('a generation change during hydration prevents applying or publishing the old page', async () => {
  const fixture = createWorkerFixture({ discover: (attempt) => attempt === 1 ? generation : null });
  try {
    await fixture.run();
    assert.equal(fixture.verificationCount, 2);
    assert.deepEqual(fixture.feedRequests, [1, 100]);
    assert.equal(fixture.cursor, '0:0');
    assert.equal(fixture.stored, undefined);
    assert.equal(fixture.ordered, false);
    assert.equal(fixture.projected, false);
  } finally {
    fixture.close();
  }
});

test('missing or incompatible legacy feed stays blocked after a normal discovery response', async () => {
  const fixture = createWorkerFixture({ feedError: { code: 'PGRST202' } });
  try {
    await fixture.run();
    assert.deepEqual(fixture.feedRequests, [1]);
    assert.equal(fixture.cursor, '0:0');
    assert.equal(fixture.ordered, false);
    assert.equal(fixture.projected, false);
  } finally {
    fixture.close();
  }
});

test('suspension retires a late response from a discovery started before foreground loss', async () => {
  let release;
  const fixture = createWorkerFixture({ discover: () => new Promise((resolve) => { release = resolve; }) });
  try {
    await fixture.run();
    fixture.worker.suspend();
    release(generation);
    await new Promise(setImmediate);
    assert.deepEqual(fixture.feedRequests, []);
    assert.equal(fixture.ordered, false);
    assert.equal(fixture.projected, false);
  } finally {
    fixture.close();
  }
});

test('background pause retires worker activity without revoking the verified local projection', async () => {
  const fixture = createWorkerFixture();
  try {
    await fixture.run();
    assert.equal(fixture.permitted, true);
    fixture.worker.pause();
    assert.equal(fixture.ordered, false);
    assert.equal(fixture.permitted, true);
  } finally {
    fixture.close();
  }
});

test('reconnection verifies a fresh scope without waiting for a retired network request', async () => {
  let release;
  const fixture = createWorkerFixture({
    discover: (attempt) => attempt === 1 ? new Promise((resolve) => { release = resolve; }) : generation,
  });
  try {
    await fixture.run();
    fixture.worker.suspend();
    await fixture.run();
    assert.equal(fixture.projected, true);
    assert.equal(fixture.cursor, '987654321:2');
    release(null);
    await new Promise(setImmediate);
    assert.deepEqual(fixture.feedRequests, [1, 100]);
    assert.equal(fixture.ordered, true);
  } finally {
    fixture.close();
  }
});
