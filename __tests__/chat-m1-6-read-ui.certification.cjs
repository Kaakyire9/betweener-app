const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const sourcePath = 'components/chat/ChatScreen.tsx';
const source = ts.createSourceFile(sourcePath, readFileSync(sourcePath, 'utf8'),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function findCallback(node, name) {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) {
    assert.ok(ts.isCallExpression(node.initializer));
    return node.initializer.arguments[0].getText(source);
  }
  return ts.forEachChild(node, (child) => findCallback(child, name));
}
const callbackSource = findCallback(source, 'scheduleMarkAsRead');
assert.ok(callbackSource);
const callbackScript = ts.transpileModule(`(${callbackSource});`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const runNeighborTasks = () => new Promise((resolve) => setImmediate(resolve));

function fixture({ online = true, verified = true, acknowledge, privateSeen, persist, capture, queueFullOnce = false } = {}) {
  const owner = '16200000-0000-4000-8000-000000000001';
  const peer = '16200000-0000-4000-8000-000000000002';
  const id = '16200000-0000-4000-8000-000000000003';
  const networkReadyRef = { current: online };
  const readConnectivityVerifiedRef = { current: verified };
  const readConnectivityEpochRef = { current: 0 };
  const viewableReadCandidateIdsRef = { current: new Set([id]) };
  const unresolvedVisibleReadIdsRef = { current: new Set() };
  const privateSeenVisibleIdsRef = { current: new Set() };
  const visibleReadRetryRef = { current: null };
  const visibleReadRetryOverflowRef = { current: new Map() };
  const pendingReadTimersRef = { current: {} };
  const visibleReadInFlightRef = { current: new Map() };
  const messagesRef = { current: [{ id, senderId: peer, status: 'delivered' }] };
  const calls = [];
  let current = true;
  const scheduleRead = runInNewContext(callbackScript, {
    user: { id: owner }, activePeerMessageUserId: peer, isChatBlocked: false,
    networkReadyRef, readConnectivityVerifiedRef, readConnectivityEpochRef,
    isScreenFocusedRef: { current: true }, AppState: { currentState: 'active' },
    viewableReadCandidateIdsRef, unresolvedVisibleReadIdsRef, privateSeenVisibleIdsRef, visibleReadRetryRef,
    visibleReadRetryOverflowRef, pendingReadTimersRef,
    visibleReadInFlightRef, messagesRef, CHAT_READ_RECEIPT_DELAY_MS: 700,
    beginChatGenerationProbe: (ownerUserId) => ({ ownerUserId, sessionGeneration: 'session', isCurrent: () => current }),
    beginChatOutboxDispatch: (ownerUserId) => ({ ownerUserId, sessionGeneration: 'session', isCurrent: () => current }),
    isCurrentSendThread: () => current,
    isVisibleReadReceiptCandidate: (message) => message?.id === id && message.senderId === peer,
    clearPendingReadTimer: (messageId) => { delete pendingReadTimersRef.current[messageId]; },
    setTimeout: (run) => run,
    recordPrivateChatSeen: async (_dispatch, remotePeer, messageId) => {
      assert.equal(remotePeer, peer);
      assert.equal(messageId, id);
      calls.push('private-seen');
      return privateSeen ? privateSeen() : true;
    },
    submitGuardedOfflineRead: async (_dispatch, _generation, remotePeer, messageId) => {
      assert.equal(remotePeer, peer);
      assert.equal(messageId, id);
      calls.push('receipt');
      return acknowledge ? acknowledge() : 'submitted';
    },
    classifyChatReceiptError: (error) => error?.code === '42501' ? 'rejected' : error?.code === '08006' ? 'retry' : 'blocked',
    captureReadPreferenceBeforeDwell: async () => capture ? capture() : { revision: '7' },
    persistQualifiedReadObservation: async (_repo, activeOwner, activePeer, messageId, isCurrent, _online, _token, onGeneration) => {
      assert.equal(activeOwner, owner);
      assert.equal(activePeer, peer);
      assert.equal(messageId, id);
      onGeneration({ generationId: 'generation', targetId: 'target' });
      return persist ? persist(isCurrent) : 'recorded';
    },
    wakePrivateSeenReplay: () => {},
    wakePublicReadReplay: () => {},
    ChatVisibleReadRetryQueue: class {
      constructor(onSpace) { this.onSpace = onSpace; this.full = queueFullOnce; }
      enqueue(messageId, attempt) {
        if (this.full) { this.full = false; return false; }
        this.messageId = messageId; this.attempt = attempt; return true;
      }
      has(messageId) { return this.messageId === messageId; }
    },
    setMessages: (update) => { messagesRef.current = update(messagesRef.current); },
    ChatRepository: { markIncomingMessageLocallyRead: async () => { calls.push('local-seen'); },
      confirmQualifiedReadPrivateSeen: async () => true },
  });
  return {
    id, calls, messagesRef, networkReadyRef, readConnectivityVerifiedRef, readConnectivityEpochRef, viewableReadCandidateIdsRef,
    pending: () => pendingReadTimersRef.current[id], retry: () => visibleReadRetryRef.current?.attempt(),
    unresolvedVisibleReadIdsRef, visibleReadRetryOverflowRef, visibleReadRetryRef,
    freeRetrySlot: () => visibleReadRetryRef.current.onSpace(),
    schedule: () => scheduleRead(id),
    retire: () => { current = false; },
  };
}

test('an offline qualified view is persisted without sending until reconnect', async () => {
  let observations = 0;
  const view = fixture({ online: false, persist: () => { observations++; return 'recorded'; } });
  await view.schedule();
  assert.ok(view.pending());
  view.pending()();
  await runNeighborTasks();
  assert.equal(observations, 1);
  assert.deepEqual(view.calls, []);
  assert.equal(view.messagesRef.current[0].status, 'delivered');

  view.networkReadyRef.current = true;
  view.viewableReadCandidateIdsRef.current.clear();
  assert.equal(await view.retry(), 'done', 'the current visible-only worker does not replay an offscreen message');
  assert.deepEqual(view.calls, []);
  view.viewableReadCandidateIdsRef.current.add(view.id);
  view.visibleReadRetryRef.current = null;
  await view.schedule();
  view.pending()();
  await runNeighborTasks();

  assert.deepEqual(view.calls, ['private-seen', 'local-seen'], 'a later view cannot infer historical sharing preference');
  assert.equal(view.messagesRef.current[0].status, 'read');
});

test('an offline qualification cannot publish a public read after reconnect on the same screen', async () => {
  const view = fixture({ online: false });
  await view.schedule();
  view.pending()();
  await runNeighborTasks();
  view.networkReadyRef.current = true;
  assert.equal(await view.retry(), 'done');
  assert.deepEqual(view.calls, ['private-seen', 'local-seen']);
});

test('local observation write failure keeps an offline read private on reconnect', async () => {
  let storageAvailable = false;
  const view = fixture({ online: false, persist: () => storageAvailable ? 'recorded' : 'retry' });
  await view.schedule(); view.pending()(); await runNeighborTasks();
  view.networkReadyRef.current = true;
  assert.equal(await view.retry(), 'retry');
  assert.deepEqual(view.calls, []);
  storageAvailable = true;
  assert.equal(await view.retry(), 'done');
  assert.deepEqual(view.calls, ['private-seen', 'local-seen']);
});

test('local observation write failure cannot authorize immediate public read', async () => {
  let storageAvailable = false;
  const view = fixture({ persist: () => storageAvailable ? 'recorded' : 'retry' });
  await view.schedule(); view.pending()(); await runNeighborTasks();
  assert.deepEqual(view.calls, []);
  storageAvailable = true;
  assert.equal(await view.retry(), 'done');
  assert.deepEqual(view.calls, ['private-seen', 'local-seen']);
});

test('a message leaving view before the dwell does not create an observation', async () => {
  let observations = 0;
  const view = fixture({ online: false, persist: () => { observations++; return 'recorded'; } });
  await view.schedule();
  view.viewableReadCandidateIdsRef.current.clear();
  view.pending()();
  await runNeighborTasks();
  assert.equal(observations, 0);
  assert.deepEqual(view.calls, []);
});

test('a message leaving view while fetching its pre-dwell token never starts a dwell', async () => {
  let finish;
  const awaiting = new Promise((resolve) => { finish = resolve; });
  const view = fixture({ capture: () => awaiting });
  const scheduled = view.schedule();
  view.viewableReadCandidateIdsRef.current.clear();
  finish(null);
  await scheduled;
  assert.equal(view.pending(), undefined);
  assert.deepEqual(view.calls, []);
});

test('private seen response arriving after logout cannot change the old or new UI', async () => {
  let complete;
  const pendingSeen = new Promise((resolve) => { complete = resolve; });
  const view = fixture({ privateSeen: () => pendingSeen });
  await view.schedule();
  view.pending()();
  await runNeighborTasks();
  assert.deepEqual(view.calls, ['private-seen']);

  view.retire();
  complete(true);
  await runNeighborTasks();

  assert.deepEqual(view.calls, ['private-seen']);
  assert.equal(view.messagesRef.current[0].status, 'delivered');
});

test('public acknowledgement stays disabled pending server generation fencing', async () => {
  const view = fixture({ acknowledge: () => 'unavailable' });
  await view.schedule();
  view.pending()();
  await runNeighborTasks();
  assert.equal(view.messagesRef.current[0].status, 'read', 'private seen clears local unread independently');
  assert.equal(view.unresolvedVisibleReadIdsRef.current.has(view.id), true);
  assert.equal(view.retry(), undefined);
  assert.deepEqual(view.calls, ['private-seen', 'local-seen']);
});

test('a public read withheld by the generation gate is not repeatedly retried', async () => {
  const view = fixture({ acknowledge: () => 'withheld' });
  await view.schedule();
  view.pending()();
  await runNeighborTasks();
  assert.equal(view.retry(), undefined);
  assert.equal(view.unresolvedVisibleReadIdsRef.current.has(view.id), true);
});

test('an unconfirmed private-seen response does not clear local unread', async () => {
  const view = fixture({ privateSeen: () => false });
  await view.schedule();
  view.pending()();
  await runNeighborTasks();
  assert.equal(view.messagesRef.current[0].status, 'delivered');
  assert.deepEqual(view.calls, ['private-seen']);
});

test('a missing pre-dwell preference revision blocks public submission', async () => {
  const view = fixture({ capture: () => null });
  await view.schedule(); view.pending()(); await runNeighborTasks();
  assert.deepEqual(view.calls, ['private-seen', 'local-seen']);
});

test('unknown reachability and a connection change cannot authorize a public read', async () => {
  const unknown = fixture({ verified: false });
  await unknown.schedule(); unknown.pending()(); await runNeighborTasks();
  assert.deepEqual(unknown.calls, ['private-seen', 'local-seen']);

  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const changed = fixture({ privateSeen: () => pending });
  await changed.schedule(); changed.pending()(); await runNeighborTasks();
  changed.readConnectivityVerifiedRef.current = false;
  changed.readConnectivityEpochRef.current++;
  changed.readConnectivityVerifiedRef.current = true;
  changed.readConnectivityEpochRef.current++;
  finish(true);
  await runNeighborTasks();
  assert.deepEqual(changed.calls, ['private-seen', 'local-seen']);
});

test('a qualified visible read waiting at the retry capacity receives the next free slot', async () => {
  let attempts = 0;
  const view = fixture({ privateSeen: () => {
    if (++attempts === 1) throw Object.assign(Error('temporary'), { code: '08006' });
    return true;
  }, queueFullOnce: true });
  await view.schedule();
  view.pending()();
  await runNeighborTasks();
  assert.equal(view.visibleReadRetryOverflowRef.current.has(view.id), true);
  view.freeRetrySlot();
  assert.equal(view.visibleReadRetryOverflowRef.current.has(view.id), false);
  assert.equal(await view.retry(), 'done');
});
