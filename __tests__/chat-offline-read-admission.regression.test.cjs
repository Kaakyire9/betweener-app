const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const compile = (path) => ts.transpileModule(readFileSync(path, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

const alice = '11111111-1111-4111-8111-111111111111';
const generation = '22222222-2222-4222-8222-222222222222';
const target = '33333333-3333-4333-8333-333333333333';
let session = { userId: alice, generation: 'session-a1' };
let lifecycle = 'active';
let offlineOwner = alice;
const admissionExports = {};

runInNewContext(compile('lib/chat/offline/chat-offline-read-admission.ts'), {
  exports: admissionExports,
  require: (name) => {
    if (name === '@/lib/auth/application-chat-owner') {
      return { getApplicationChatSession: () => ({ owner: {
        snapshot: () => session,
        lifecycle: () => lifecycle,
        offlineOwnerId: () => offlineOwner,
      } }) };
    }
    if (name === '@/lib/offline/private-media-cache') {
      return { createPrivateMediaReadOwner: (userId, binding, isCurrent) => ({
        userId, generation: `offline:${binding}`, access: 'read-only', isCurrent,
      }) };
    }
    throw new Error(`unexpected import ${name}`);
  },
  Object,
});

const state = (overrides = {}) => ({
  phase: 'NORMAL',
  active: { generationId: generation, targetId: target },
  observed: { generationId: generation, targetId: target },
  cursor: '7:9',
  persisted: true,
  ...overrides,
});

test('only a persisted matching normal or recovered generation qualifies for offline reads', () => {
  assert.deepEqual(
    JSON.parse(JSON.stringify(admissionExports.getVerifiedOfflineChatIdentity(state()))),
    { phase: 'NORMAL', identity: { generationId: generation, targetId: target } },
  );
  assert.equal(admissionExports.getVerifiedOfflineChatIdentity(state({ phase: 'RECOVERED' })).phase, 'RECOVERED');
  assert.equal(admissionExports.getVerifiedOfflineChatIdentity(state({ persisted: false })), null);
  assert.equal(admissionExports.getVerifiedOfflineChatIdentity(state({ phase: 'RECOVERY_BLOCKED' })), null);
  assert.equal(admissionExports.getVerifiedOfflineChatIdentity(state({ observed: { generationId: generation, targetId: alice } })), null);
  assert.equal(admissionExports.getVerifiedOfflineChatIdentity(state({ active: { generationId: 'invalid', targetId: target } })), null);
});

test('the lease is retired by logout, account switch and A-to-B-to-A session replacement', () => {
  const lease = {
    ownerUserId: alice,
    ownerBinding: `active:${session.generation}`,
    identity: { generationId: generation, targetId: target },
    phase: 'NORMAL',
  };
  assert.equal(admissionExports.isChatOfflineReadLeaseSessionCurrent(lease), true);
  session = null;
  lifecycle = 'retired';
  offlineOwner = null;
  assert.equal(admissionExports.isChatOfflineReadLeaseSessionCurrent(lease), false);
  session = { userId: target, generation: 'session-b1' };
  lifecycle = 'active';
  offlineOwner = target;
  assert.equal(admissionExports.isChatOfflineReadLeaseSessionCurrent(lease), false);
  session = { userId: alice, generation: 'session-a2' };
  offlineOwner = alice;
  assert.equal(admissionExports.isChatOfflineReadLeaseSessionCurrent(lease), false);
});

test('a lease cannot read after its durable generation or phase changes', () => {
  const lease = {
    ownerUserId: alice,
    ownerBinding: 'active:session-a2',
    identity: { generationId: generation, targetId: target },
    phase: 'NORMAL',
  };
  assert.equal(admissionExports.doesChatOfflineReadLeaseMatchState(lease, state()), true);
  assert.equal(admissionExports.doesChatOfflineReadLeaseMatchState(lease, state({ phase: 'RECOVERED' })), false);
  assert.equal(admissionExports.doesChatOfflineReadLeaseMatchState(lease, state({
    active: { generationId: alice, targetId: target },
    observed: { generationId: alice, targetId: target },
  })), false);
});

test('a suspended session can keep only the same owner cache visible', () => {
  session = null;
  lifecycle = 'suspended';
  offlineOwner = alice;
  const lease = {
    ownerUserId: alice,
    ownerBinding: `suspended:${alice}`,
    identity: { generationId: generation, targetId: target },
    phase: 'NORMAL',
  };
  assert.equal(admissionExports.isChatOfflineReadLeaseSessionCurrent(lease), true);
  const mediaOwner = admissionExports.captureChatOfflinePrivateMediaReadOwner(lease);
  assert.equal(mediaOwner.access, 'read-only');
  assert.equal(mediaOwner.isCurrent(), true);
  offlineOwner = target;
  assert.equal(admissionExports.isChatOfflineReadLeaseSessionCurrent(lease), false);
  assert.equal(mediaOwner.isCurrent(), false);
});

test('offline continuity keeps the production Chat renderers and does not authorize transport', () => {
  const list = readFileSync('app/(tabs)/chat.tsx', 'utf8');
  const thread = readFileSync('components/chat/ChatScreen.tsx', 'utf8');
  const worker = readFileSync('lib/chat/sync/chat-owner-mutation-sync.ts', 'utf8');
  const stateSync = readFileSync('lib/chat/hooks/use-chat-thread-state-sync.ts', 'utf8');
  const screenUi = readFileSync('lib/chat/hooks/use-chat-thread-screen-ui.ts', 'utf8');
  const mediaCache = readFileSync('lib/offline/private-media-cache.ts', 'utf8');
  assert.doesNotMatch(list, /OfflineChatProjection/);
  assert.doesNotMatch(thread, /OfflineChatProjection/);
  assert.match(list, /localReadLease=\{localReadLease\}/);
  assert.match(thread, /ConversationScreen localReadLease=\{localReadLease\}/);
  assert.match(thread, /if \(!networkReady \|\| !chatTransportReady\) return/);
  assert.match(thread, /remoteSyncEnabled: chatTransportReady && networkReady/);
  assert.match(thread, /remoteMutationsEnabled: chatTransportReady && networkReady/);
  assert.match(stateSync, /if \(!remoteSyncEnabled \|\| !userId \|\| !activePeerMessageUserId\) return/);
  assert.match(stateSync, /if \(!remoteSyncEnabled \|\| !userId\) return/);
  assert.match(screenUi, /if \(!requireRemoteMutation\(\)\) return false/);
  assert.match(screenUi, /if \(!requireRemoteMutation\(\)\) return/);
  assert.match(mediaCache, /owner\.access === 'read-only' && tag !== 'read'/);
  assert.match(worker, /pause\(\) \{ suspend\(false\); \}/);
});
