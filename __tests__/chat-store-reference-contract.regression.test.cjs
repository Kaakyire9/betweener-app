// These are source-contract tests against Git commits recorded in EAS build
// metadata. They do not attest the downloaded store binaries or OTA bundle.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const ts = require('typescript');

const revisions = {
  ios: 'c1d9c79d68eb25db2870bbc52e8b76d13619d577',
  android: 'b2955749a444628752198417051b6bd2cfae6d73',
};
const readSource = (revision, path) => execFileSync('git', ['show', `${revision}:${path}`], { encoding: 'utf8' });
const loadSource = (source, dependencies = {}, globals = {}) => {
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require: (name) => {
      if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`);
      return dependencies[name];
    },
    ...globals,
  });
  return module.exports;
};

for (const [platform, revision] of Object.entries(revisions)) {
  test(`${platform} source: unread suppression expires and a stale summary can return`, () => {
    let now = Date.parse('2026-11-26T12:00:00Z');
    class Clock extends Date { static now() { return now; } }
    const source = readSource(revision, 'lib/chat/active-thread.ts');
    const thread = loadSource(source, {}, { Date: Clock });
    const last = now - 1000;
    thread.markChatThreadOptimisticallyRead('owner', 'peer', last);
    assert.equal(thread.resolveThreadUnreadCount('owner', 'peer', 3, last), 0);
    assert.equal(thread.resolveThreadUnreadCount('owner', 'peer', 1, now + 1), 1);
    now += 10 * 60 * 1000 + 1;
    assert.equal(thread.resolveThreadUnreadCount('owner', 'peer', 3, last), 3);
    const restarted = loadSource(source, {}, { Date: Clock });
    assert.equal(restarted.resolveThreadUnreadCount('owner', 'peer', 3, last), 3);
  });

  test(`${platform} source: legacy status projection needs legacy delivery/read fields`, () => {
    const lifecycle = loadSource(readSource(revision, 'lib/chat/lifecycle/chat-lifecycle-state-machine.ts'));
    const state = loadSource(readSource(revision, 'lib/chat/message-state.ts'), {
      './lifecycle/chat-lifecycle-state-machine.ts': lifecycle,
    });
    const item = { id: 'm', senderId: 'owner', status: 'sent' };
    const project = (isRead, deliveredAt) => state.applySyncedOutgoingReceiptState({
      items: [item], messageId: 'm', currentUserId: 'owner', isRead, deliveredAt,
    }).resolvedStatus;
    assert.equal(project(false, null), 'sent');
    assert.equal(project(false, '2026-11-26T12:00:00Z'), 'delivered');
    assert.equal(project(true, null), 'read');
    const screen = readSource(revision, 'components/chat/ChatScreen.tsx');
    assert.match(screen, /\.select\('id,is_read,delivered_at'\)/);
  });

  test(`${platform} source: an online-presence delivery hint survives a weaker server state`, () => {
    const lifecycle = loadSource(readSource(revision, 'lib/chat/lifecycle/chat-lifecycle-state-machine.ts'));
    const state = loadSource(readSource(revision, 'lib/chat/message-state.ts'), {
      './lifecycle/chat-lifecycle-state-machine.ts': lifecycle,
    });
    const hinted = state.markOutgoingMessageDelivered({
      items: [{ id: 'm', senderId: 'owner', status: 'sent' }], messageId: 'm', currentUserId: 'owner',
    });
    const reconciled = state.applySyncedOutgoingReceiptState({
      items: hinted, messageId: 'm', currentUserId: 'owner', isRead: false, deliveredAt: null,
    });
    assert.equal(reconciled.resolvedStatus, 'delivered');
    const screen = readSource(revision, 'components/chat/ChatScreen.tsx');
    assert.match(screen, /attempt === 0 && peerPresenceDisplay\.online/);
    assert.match(screen, /hintOutgoingDelivered\(messageId\)/);
  });

  test(`${platform} source: legacy read requests contain no preference revision`, async () => {
    const calls = [];
    const api = { rpc: (name, args) => { calls.push({ name, args }); return Promise.resolve({ error: null }); } };
    const actions = loadSource(readSource(revision, 'lib/chat/chat-thread-actions-service.ts'), {
      '@/lib/supabase': { supabase: api },
    }).ChatThreadActionsService;
    await actions.markMessageRead({ messageId: 'm', currentUserId: 'owner' });
    await actions.markMessagesRead({ messageIds: ['m'], currentUserId: 'owner' });
    await actions.markThreadRead({ peerUserId: 'peer', currentUserId: 'owner' });
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      { name: 'rpc_mark_message_read', args: { p_message_id: 'm' } },
      { name: 'rpc_mark_messages_read', args: { p_message_ids: ['m'] } },
      { name: 'rpc_mark_chat_thread_read', args: { p_peer_user_id: 'peer' } },
    ]);
  });

  test(`${platform} source: conversation list reads server summary unread`, () => {
    const list = readSource(revision, 'lib/chat/sync/chat-list-sync-service.ts');
    const screen = readSource(revision, 'app/(tabs)/chat.tsx');
    assert.match(list, /supabase\.rpc\('rpc_get_chat_conversation_summaries'/);
    assert.match(list, /unread:\s*Math\.max\(0, Number\(row\.unread_count\) \|\| 0\)/);
    assert.match(screen, /unreadCount:\s*resolveThreadUnreadCount\(/);
  });

  test(`${platform} source: legacy relationship acceptance order is bridgeable without match writes`, () => {
    const intent = readSource(revision, 'app/(tabs)/intent.tsx');
    const intentDecision = intent.indexOf('decideIntentRequestOfflineSafe({');
    const intentMatchFollowup = intent.indexOf('await ensureMatch(item.actor_id, item.recipient_id);', intentDecision);
    assert.ok(intentDecision >= 0 && intentMatchFollowup > intentDecision,
      'Intent acceptance reaches the authoritative decision RPC before the legacy match lookup');

    const profile = readSource(revision, 'app/profile-view.tsx');
    const signalTransition = profile.indexOf(".update({ status: 'responded', responded_at: respondedAt })");
    const signalMatchFollowup = profile.indexOf('await ensureProfileMatch(resolvedProfile.id, currentProfile.id);', signalTransition);
    assert.ok(signalTransition >= 0 && signalMatchFollowup > signalTransition,
      'Signal acceptance records the receiver transition before the legacy match lookup');
  });
}
