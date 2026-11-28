// Run explicitly during certification.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const reconciliation = require('../lib/chat/message-list-reconciliation.ts');
const { chatMessageToLocalRow, localRowToChatMessage } = require('../lib/chat/message-mappers.ts');
const { mergeFetchedMessagesWithLocalPending } = require('../lib/chat/loading/chat-thread-local-merge.ts');
const { mergeIncrementalThreadMessages } = require('../lib/chat/loading/thread-message-state-merge.ts');

const source = 'lib/chat/hooks/use-chat-thread-local-state.ts';
const localState = {};
const imports = {
  '@/lib/chat/message-list-reconciliation': reconciliation,
  '@/lib/chat/message-state': require('../lib/chat/message-state.ts'),
  '@/lib/chat/sync/chat-history-cursor': require('../lib/chat/sync/chat-history-cursor.ts'),
  '@/lib/chat/local/chat-thread-local-revision': require('../lib/chat/local/chat-thread-local-revision.ts'),
  react: { useMemo: (work) => work() },
};
runInNewContext(ts.transpileModule(readFileSync(source, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  exports: localState,
  Date,
  require(name) {
    assert.ok(Object.hasOwn(imports, name), name);
    return imports[name];
  },
});

const owner = '16100000-0000-4000-8000-000000000001';
const peer = '16100000-0000-4000-8000-000000000002';
const canonicalId = '16100000-0000-4000-8000-000000000003';
const otherPeer = '16100000-0000-4000-8000-000000000004';
const peerCanonicalId = '16100000-0000-4000-8000-000000000005';
const timestamp = new Date('2026-11-19T12:22:33.444Z');
const clientMessageId = 'temp-image-1795090953444';
const outgoing = {
  id: clientMessageId, clientMessageId, timestamp, senderId: owner,
  text: 'Synthetic pending photo', type: 'image', reactions: [], status: 'queued',
  offlineImageUri: 'file:///synthetic-pending-photo.jpg',
};
const accepted = {
  ...outgoing, id: canonicalId, status: 'sent', serverCreatedAt: timestamp.toISOString(),
};
const incoming = {
  id: peerCanonicalId, clientMessageId, timestamp, senderId: peer,
  text: 'Synthetic peer text', type: 'text', reactions: [], status: 'delivered',
  serverCreatedAt: timestamp.toISOString(),
};

function hydrateRows(rows, currentMessages = []) {
  return localState.buildChatThreadLocalState({
    rows,
    ownerUserId: owner,
    threadId: peer,
    hasLoadedLocal: true,
    pageSize: 40,
    currentMessages,
    mapRow: localRowToChatMessage,
    mergeOfflineMediaIntoMessage: (message) => message,
    linkReplies: (list) => list,
    getMessageRevisionKey: reconciliation.getChatMessageRevisionKey,
  });
}

function hydrate(canonicalSender) {
  const canonical = canonicalSender === owner ? accepted : { ...incoming, id: canonicalId };
  const rows = [outgoing, canonical].map((message) => chatMessageToLocalRow(owner, peer, message));
  const result = hydrateRows(rows, [outgoing]);
  return { storedIds: rows.map((row) => row.id), visibleIds: Array.from(result.mergedMessages, (message) => message.id) };
}

test('same sender and same client identity settle one visible message', () => {
  assert.deepEqual(hydrate(owner).visibleIds, [canonicalId]);
});

test('a peer using the same historical client ID cannot hide the local pending message', () => {
  const snapshot = hydrate(peer);
  assert.ok(snapshot.storedIds.includes(clientMessageId), 'the queued row remains available to SQLite');
  assert.deepEqual(snapshot.visibleIds.sort(), [canonicalId, clientMessageId].sort(),
    'the thread must show the independent pending row and the peer canonical row');
});

test('a cold hydration keeps the pending photo and the peer text with the same legacy client ID', () => {
  const modernClientId = 'temp-text-273a4c67-3dbd-420b-b5a6-5a514fa04e98';
  const modern = {
    ...outgoing, id: modernClientId, clientMessageId: modernClientId, type: 'text',
    offlineImageUri: undefined, text: 'Other pending message',
  };
  const persisted = [incoming, outgoing, modern].map((message) => chatMessageToLocalRow(owner, peer, message));
  const result = hydrateRows(JSON.parse(JSON.stringify(persisted)));
  const rendered = reconciliation.dedupeChatThreadMessages(result.mergedMessages);
  assert.deepEqual(Array.from(rendered, (message) => message.id), [peerCanonicalId, clientMessageId, modernClientId]);
  assert.equal(rendered[0].type, 'text');
  assert.equal(rendered[1].status, 'queued');
  assert.equal(rendered[1].type, 'image');
  assert.equal(rendered[1].offlineImageUri, outgoing.offlineImageUri);
});

test('hydration excludes same-client-ID rows from another thread or account', () => {
  const pendingRow = chatMessageToLocalRow(owner, peer, outgoing);
  const previousThreadRow = chatMessageToLocalRow(owner, otherPeer, accepted);
  const previousAccount = chatMessageToLocalRow(otherPeer, peer, { ...accepted, senderId: otherPeer });
  const result = hydrateRows([previousThreadRow, previousAccount, pendingRow], [outgoing]);
  assert.deepEqual(Array.from(result.mergedMessages, (message) => message.id), [outgoing.id]);
  assert.equal(result.hasMore, false);
  assert.equal(result.oldestTimestamp.toISOString(), pendingRow.created_at);
});

test('rendering selects the canonical replay even when the pending bubble sorts last', () => {
  const latest = { ...accepted, text: 'Confirmed canonically', editedAt: new Date('2026-11-19T12:22:35.444Z') };
  const result = reconciliation.dedupeChatThreadMessages([incoming, latest, accepted, outgoing], owner);
  assert.deepEqual(result.map((message) => message.id), [incoming.id, latest.id]);
  assert.equal(result[1].text, latest.text);
  assert.equal(result[1].editedAt, latest.editedAt);
});

test('an older refresh and a delayed peer event preserve the canonical edit and recipient proof', () => {
  const deliveredAt = '2026-11-19T12:22:34.444Z';
  const newer = {
    ...accepted,
    text: 'Newest approved edit',
    editedAt: new Date('2026-11-19T12:22:35.444Z'),
    authoritativeReactions: true,
    reactions: [{ userId: peer, emoji: '✅' }],
    canonicalReceipt: { deliveredAt },
    status: 'delivered',
  };
  const changed = mergeIncrementalThreadMessages([outgoing, newer], [incoming, accepted, incoming], owner);
  const rows = [outgoing, incoming, accepted].map((message) => chatMessageToLocalRow(owner, peer, message));
  const result = hydrateRows(rows, changed);
  assert.deepEqual(Array.from(result.mergedMessages, (message) => message.id), [canonicalId, peerCanonicalId]);
  assert.equal(result.mergedMessages[0].text, newer.text);
  assert.equal(result.mergedMessages[0].status, 'delivered');
  assert.equal(result.mergedMessages[0].canonicalReceipt.deliveredAt, deliveredAt);
  assert.deepEqual(result.mergedMessages[0].reactions, newer.reactions);
});

test('refresh does not regress a canonical receipt on an otherwise unchanged message', () => {
  const deliveredAt = '2026-11-19T12:22:34.444Z';
  const prior = { ...accepted, canonicalReceipt: { deliveredAt }, status: 'delivered' };
  const [next] = mergeIncrementalThreadMessages([prior], [accepted], owner);
  assert.equal(next.status, 'delivered');
  assert.deepEqual(next.canonicalReceipt, { deliveredAt });
  const rendered = reconciliation.dedupeChatThreadMessages([prior, accepted, outgoing], owner);
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].status, 'delivered');
  assert.deepEqual(rendered[0].canonicalReceipt, { deliveredAt });
});

test('a stale content projection can advance the same canonical receipt without replacing edited text', () => {
  const deliveredAt = '2026-11-19T12:22:34.444Z';
  const readAt = '2026-11-19T12:22:40.444Z';
  const newer = { ...accepted, text: 'Edited', editedAt: new Date('2026-11-19T12:22:35.444Z') };
  const olderContent = { ...accepted, canonicalReceipt: { deliveredAt, readAt }, status: 'read' };
  const [next] = mergeIncrementalThreadMessages([newer], [olderContent], owner);
  assert.equal(next.text, newer.text);
  assert.equal(next.status, 'read');
  assert.deepEqual(next.canonicalReceipt, { deliveredAt, readAt });
});

test('late hydration cannot resurrect a deleted canonical message or its local attachment', () => {
  const tombstone = {
    ...accepted,
    text: '',
    deletedForAll: true,
    deletedAt: new Date('2026-11-19T12:22:37.444Z'),
    offlineImageUri: undefined,
  };
  const result = hydrateRows([chatMessageToLocalRow(owner, peer, accepted)], [tombstone]);
  assert.equal(result.mergedMessages[0].deletedForAll, true);
  assert.equal(result.mergedMessages[0].text, '');
  assert.equal(result.mergedMessages[0].offlineImageUri, undefined);
});

test('refresh cannot settle a same-time and same-content send without a matching stable server ID', () => {
  const unconfirmed = { ...outgoing, clientMessageId: undefined, type: 'voice' };
  const distinct = { ...accepted, clientMessageId: null, type: 'voice' };
  const merged = mergeFetchedMessagesWithLocalPending({
    fetchedMessages: [distinct], previousMessages: [unconfirmed], currentUserId: owner,
  });
  assert.deepEqual(merged, [distinct, unconfirmed]);

  const replay = { ...distinct, clientMessageId: unconfirmed.id };
  assert.deepEqual(mergeFetchedMessagesWithLocalPending({
    fetchedMessages: [replay], previousMessages: [unconfirmed], currentUserId: owner,
  }), [replay]);
});

test('hydrated identity comes from SQLite columns when older metadata contains a different identity', () => {
  const peerRow = chatMessageToLocalRow(owner, peer, incoming);
  const stale = {
    ...peerRow,
    metadata_json: JSON.stringify({ ...JSON.parse(peerRow.metadata_json), id: accepted.id, senderId: owner }),
  };
  const result = hydrateRows([chatMessageToLocalRow(owner, peer, outgoing), stale]);
  assert.deepEqual(Array.from(result.mergedMessages, (message) => message.id), [peerCanonicalId, outgoing.id]);
  assert.equal(result.mergedMessages[0].senderId, peer);
});
