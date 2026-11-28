const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

test('a blocked network admission permits only a session-fenced local observation probe', () => {
  let session = { userId: 'owner', generation: 'one' };
  let permitted = false;
  const owner = { snapshot: () => session, accessToken: () => 'synthetic' };
  const exports = {};
  const code = ts.transpileModule(readFileSync('lib/chat/outbox/chat-outbox-dispatch.ts', 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(code, { exports, require: (name) => {
    if (name === '@/lib/auth/application-chat-owner') return { getApplicationChatSession: () => ({ owner }) };
    if (name === '@/lib/supabase') return { createSessionBoundDataClient: () => ({}) };
    if (name === '@/lib/chat/sync/chat-generation-admission') return {
      captureChatGenerationPermission: () => permitted ? () => permitted : null,
      getRecoveredChatGeneration: () => null,
    };
    throw Error(`unexpected import ${name}`);
  } });

  const probe = exports.beginChatGenerationProbe('owner');
  assert.ok(probe);
  assert.equal(probe.isCurrent(), true);
  assert.equal(exports.beginChatOutboxDispatch('owner'), null, 'no server-write dispatch during blocked admission');
  permitted = true;
  const dispatch = exports.beginChatOutboxDispatch('owner');
  assert.ok(dispatch);
  assert.equal(dispatch.sessionGeneration, probe.sessionGeneration);
  session = { userId: 'owner', generation: 'two' };
  assert.equal(probe.isCurrent(), false);
  assert.equal(dispatch.isCurrent(), false);
});

test('actual session and admission modules fence local observations during offline suspension', async () => {
  const transpile = (path) => ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const sessionExports = {};
  runInNewContext(transpile('lib/auth/native-session-owner.ts'), {
    exports: sessionExports,
    require: () => ({ getJwtSessionBinding: () => ({ userId: 'owner', sessionId: 'session', expiresAt: 9_000_000 }) }),
    Date, Set, Object,
  });
  const session = sessionExports.createNativeSessionOwner(() => 1_000, { recoverableSuspension: true });
  session.accept({ user: { id: 'owner' }, access_token: 'synthetic' });

  const identity = { generationId: '11111111-1111-4111-8111-111111111111', targetId: '22222222-2222-4222-8222-222222222222' };
  const repository = { getMutationGenerationState: async () => ({
    phase: 'NORMAL', active: identity, observed: identity, persisted: true,
  }) };
  const admission = {};
  runInNewContext(transpile('lib/chat/sync/chat-generation-admission.ts'), {
    exports: admission, AbortController, setTimeout, clearTimeout,
    require: (name) => {
      if (name === '@/lib/auth/application-chat-owner') return { getApplicationChatSession: () => session };
      if (name === '@/lib/chat/local/chat-db') return { ChatRepository: repository };
      if (name === './chat-historical-recovery') return {};
      throw Error(`unexpected import ${name}`);
    },
  });
  const dispatcher = {};
  runInNewContext(transpile('lib/chat/outbox/chat-outbox-dispatch.ts'), {
    exports: dispatcher,
    require: (name) => {
      if (name === '@/lib/auth/application-chat-owner') return { getApplicationChatSession: () => session };
      if (name === '@/lib/chat/sync/chat-generation-admission') return admission;
      if (name === '@/lib/supabase') return { createSessionBoundDataClient: () => ({
        rpc: () => ({ abortSignal: async () => ({ error: null, data: { state: 'normal', recoveryRequired: false, ...identity } }) }),
      }) };
      throw Error(`unexpected import ${name}`);
    },
  });
  const discover = dispatcher.beginChatGenerationProbe('owner');
  assert.ok(await admission.verifyOwnerChatGeneration(discover, () => {}));
  assert.ok(dispatcher.beginChatOutboxDispatch('owner'));
  admission.suspendChatGenerationAdmission('owner');
  assert.equal(dispatcher.beginChatOutboxDispatch('owner'), null);
  const localProbe = dispatcher.beginChatGenerationProbe('owner');
  assert.equal(localProbe.isCurrent(), true);
  session.accept(null);
  assert.equal(localProbe.isCurrent(), false);
});
