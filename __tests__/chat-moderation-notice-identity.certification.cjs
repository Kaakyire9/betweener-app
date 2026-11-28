const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const notices = require('../lib/chat/moderation/chat-media-rejection-notice.ts');
const reconciliation = require('../lib/chat/message-list-reconciliation.ts');
const { mergeIncrementalThreadMessages } = require('../lib/chat/loading/thread-message-state-merge.ts');

const owner = 'ac610000-0000-4000-8000-000000000001';
const peer = 'ac610000-0000-4000-8000-000000000002';
const otherAccount = 'ac610000-0000-4000-8000-000000000003';
const otherThread = 'ac610000-0000-4000-8000-000000000004';
const localMessageId = 'temp-image-1795090953444';
const timestamp = new Date('2026-11-19T12:22:33.444Z');
const pendingPhoto = {
  id: localMessageId, clientMessageId: localMessageId, senderId: owner,
  timestamp, status: 'queued', type: 'image', text: 'Synthetic outgoing photo', reactions: [],
};
const peerText = {
  id: 'ac610000-0000-4000-8000-000000000005', clientMessageId: localMessageId,
  senderId: peer, timestamp, serverCreatedAt: timestamp.toISOString(), status: 'delivered',
  type: 'text', text: 'Synthetic peer text', reactions: [{ userId: owner, emoji: '👍' }],
};
const confirmed = {
  ...pendingPhoto,
  id: 'ac610000-0000-4000-8000-000000000006', serverCreatedAt: timestamp.toISOString(), status: 'read',
  canonicalReceipt: { deliveredAt: timestamp.toISOString(), readAt: timestamp.toISOString() },
};
const notice = {
  ownerUserId: owner, threadId: peer, localMessageId,
  attachmentType: 'image', reasonCategory: 'MEDIA_POLICY_REJECTED', viewOnce: false,
};

function readSubscriber() {
  const path = 'components/chat/ChatScreen.tsx';
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'),
    ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
  const callsNamed = (node, name) => ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) && node.expression.text === name;
  const containsSubscription = (node) => callsNamed(node, 'subscribeChatMediaRejectionNotices') ||
    ts.forEachChild(node, containsSubscription) === true;
  const effects = [];
  function visit(node) {
    if (callsNamed(node, 'useEffect') && node.arguments[0] && containsSubscription(node.arguments[0])) effects.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(effects.length, 1, 'the candidate must exercise the screen subscriber');
  return ts.transpileModule(effects[0].getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

const subscriber = readSubscriber();

function fixture(t, initial) {
  let rendered = initial;
  let received = null;
  let retire;
  let scope = { userId: owner, threadId: peer, generation: 'first-session' };
  const registered = scope;
  const isCurrent = () => scope === registered;
  const mediaOwner = { userId: owner, generation: registered.generation, isCurrent };
  const dispatch = { ownerUserId: owner, isCurrent };
  let deferWrites = false;
  const writes = [];
  const apply = (assignment, get, set) => set(typeof assignment === 'function' ? assignment(get()) : assignment);
  const write = (assignment, get, set) => {
    const update = () => apply(assignment, get, set);
    if (deferWrites) writes.push(update);
    else update();
  };
  runInNewContext(subscriber, {
    ...notices,
    ...reconciliation,
    useEffect: (effect) => { retire = effect(); },
    user: { id: owner },
    activePeerMessageUserId: peer,
    mediaOwner,
    mediaSession: registered,
    mediaSessionOwner: { snapshot: () => scope },
    beginChatOutboxDispatch: () => dispatch,
    isCurrentSendThread: isCurrent,
    setMessages: (update) => write(update, () => rendered, (value) => { rendered = value; }),
    setMediaSafetyNotice: (update) => write(update, () => received, (value) => { received = value; }),
  });
  assert.equal(typeof retire, 'function');
  t.after(retire);
  return {
    state: () => ({ rendered: Array.from(rendered), received }),
    match(event = notice) { notices.publishChatMediaRejectionNotice(event); },
    move(next) { scope = next; },
    setMessages(messages) { rendered = messages; },
    deferWrites() { deferWrites = true; },
    flushWrites() { writes.splice(0).forEach((update) => update()); },
  };
}

test('media moderation removes only the outgoing draft with the colliding historical ID', (t) => {
  const state = fixture(t, [pendingPhoto, peerText]);
  state.match();
  const { rendered, received } = state.state();
  assert.deepEqual(rendered, [peerText]);
  assert.equal(rendered[0], peerText);
  assert.equal(received.localMessageId, pendingPhoto.clientMessageId);
  assert.equal(received.reasonCategory, 'MEDIA_POLICY_REJECTED');
});

test('legacy draft ID fallback still targets the original outgoing draft', (t) => {
  const legacy = { ...pendingPhoto, clientMessageId: undefined, status: 'sending' };
  const state = fixture(t, [legacy, peerText]);
  state.match();
  assert.deepEqual(state.state().rendered, [peerText]);
});

test('an explicit client ID takes precedence over a matching legacy local row ID', (t) => {
  const independent = { ...pendingPhoto, clientMessageId: 'temp-image-independent' };
  const state = fixture(t, [independent, peerText]);
  state.match();
  assert.deepEqual(state.state().rendered, [independent, peerText]);
});

test('a photo notice cannot suppress an outgoing text draft or the colliding peer media', (t) => {
  const outgoingText = { ...pendingPhoto, type: 'text', text: 'Draft sent through the text guard' };
  const peerPhoto = { ...peerText, type: 'image', text: 'Synthetic incoming photo' };
  const state = fixture(t, [outgoingText, peerPhoto]);
  state.match();
  assert.deepEqual(state.state().rendered, [outgoingText, peerPhoto]);
});

test('a repeated or late notice cannot remove a same-author canonical replay or regress its receipt', (t) => {
  const state = fixture(t, [pendingPhoto, peerText]);
  state.match();
  const outOfOrder = mergeIncrementalThreadMessages(state.state().rendered, [
    confirmed, { ...confirmed, status: 'sent', canonicalReceipt: undefined },
  ], owner);
  state.setMessages(outOfOrder);
  state.match();
  state.match();
  const { rendered } = state.state();
  assert.equal(rendered.find((message) => message.id === confirmed.id)?.status, 'read');
  assert.deepEqual(rendered.find((message) => message.id === confirmed.id)?.canonicalReceipt, confirmed.canonicalReceipt);
  assert.equal(rendered.find((message) => message.id === peerText.id), peerText);
  assert.equal(rendered.length, 2);
});

test('a same-ID notice scoped to another owner or thread leaves the original rows and notice state untouched', (t) => {
  const state = fixture(t, [pendingPhoto, peerText]);
  state.match({ ...notice, ownerUserId: otherAccount });
  state.match({ ...notice, threadId: otherThread });
  assert.deepEqual(state.state(), { rendered: [pendingPhoto, peerText], received: null });
});

test('a still-registered retired listener ignores queued notice work after logout or A to B to A', (t) => {
  const state = fixture(t, [pendingPhoto, peerText]);
  state.move(null);
  state.match();
  assert.deepEqual(state.state(), { rendered: [pendingPhoto, peerText], received: null });
  state.move({ userId: otherAccount, threadId: peer, generation: 'second-session' });
  state.move({ userId: owner, threadId: peer, generation: 'third-session' });
  state.match();
  assert.deepEqual(state.state(), { rendered: [pendingPhoto, peerText], received: null });
});

test('notice state updates queued before an account switch cannot affect the replacement thread', (t) => {
  const state = fixture(t, [pendingPhoto, peerText]);
  const replacement = { ...pendingPhoto, text: 'Draft in the replacement session' };
  state.deferWrites();
  state.match();
  state.move({ userId: otherAccount, threadId: otherThread, generation: 'second-session' });
  state.setMessages([replacement]);
  state.flushWrites();
  assert.deepEqual(state.state(), { rendered: [replacement], received: null });
});

test('view-once direct rejection keeps sender guidance without hiding a peer row', (t) => {
  const state = fixture(t, [peerText]);
  state.match({ ...notice, viewOnce: true });
  const { rendered, received } = state.state();
  assert.deepEqual(rendered, [peerText]);
  assert.equal(received.viewOnce, true);
  assert.equal(received.reasonCategory, 'MEDIA_POLICY_REJECTED');
});
