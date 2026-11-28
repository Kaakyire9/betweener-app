const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function loadRecoveryEffect(scope) {
  const path = 'components/chat/ChatScreen.tsx';
  const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let effect;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(file) === 'useEffect' &&
        node.arguments[0]?.getText(file).includes('ChatRepository.listMediaPreparations')) {
      assert.equal(effect, undefined);
      effect = node.arguments[0].getText(file);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(effect);
  const compiled = ts.transpileModule(`module.exports = ${effect};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const module = { exports: {} };
  vm.runInNewContext(compiled.outputText, { ...scope, module }, { filename: path });
  return module.exports;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const marker = { ownerUserId: 'owner', threadId: 'peer', messageId: 'photo',
  generationId: 'generation', targetId: 'target', preparationId: 'old-attempt', kind: 'media' };

function fixture(mediaType = 'image') {
  const state = { current: true, prompts: [], cancelled: [], queued: [], flushed: [], scans: 0, released: 0 };
  const scope = {
    user: { id: 'owner' }, activePeerMessageUserId: 'peer', messagesLoaded: true,
    isMediaReservationEnabled: () => true,
    getMediaModerationCapabilities: () => ({ chatVideoUploads: true }),
    isCurrentSendThread: () => state.current,
    beginChatOutboxDispatch: () => ({ isCurrent: () => state.current, assertActive: () => {
      if (!state.current) throw new Error('retired');
    } }),
    ChatRepository: {
      listMediaPreparations: async () => [marker],
      getMutationGenerationState: async () => ({ phase: 'NORMAL', active: { generationId: 'generation', targetId: 'target' } }),
      cancelMediaPreparation: async (value, guard) => { guard(); state.cancelled.push(value); return true; },
      getMediaPreparationMessage: async () => ({ id: 'photo', message_type: mediaType, reply_to_message_id: 'reply' }),
      reselectMediaPreparation: async (old, next, guard) => { guard(); state.reselected = [old, next]; return true; },
    },
    isMediaPreparationActive: () => false,
    mediaPreparationPromptedRef: { current: new Set() },
    Alert: { alert: (...args) => state.prompts.push(args) },
    setMessages: () => {}, flushQueuedSend: (owner) => state.flushed.push(owner),
    setMediaPreparationRecoveryScan: () => { state.scans += 1; },
    beginMediaPreparation: () => () => { state.released += 1; },
    ImagePicker: {
      requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
      launchImageLibraryAsync: async (options) => { state.pickerOptions = options; return { canceled: false, assets: [{ uri: 'file://media', type: mediaType,
        fileName: mediaType === 'video' ? 'video.mp4' : 'photo.jpg', mimeType: mediaType === 'video' ? 'video/mp4' : 'image/jpeg',
        width: 20, height: 20, duration: 1000 }] }; },
    },
    showOpenSettingsPrompt: () => assert.fail('Permission was granted'),
    validateChatAttachment: () => null, createChatAttachmentId: () => 'new-attempt',
    localRowToChatMessage: () => ({ replyTo: undefined }),
    createPreparingMediaMessage: ({ id }) => ({ id, clientMessageId: id }),
    prepareChatImageForSend: async () => ({ uri: 'file://prepared', fileName: 'photo.jpg', contentType: 'image/jpeg' }),
    prepareChatVideo: async (input) => { state.preparedVideo = input; return { uri: 'file://video-prepared', fileName: 'video.mp4', contentType: 'video/mp4' }; },
    imageSendQuality: 'standard', resolvePreparedMediaDimension: (_prepared, _name, original) => original,
    queueMediaAttachment: async (input) => { state.queued.push(input); return true; },
  };
  return { state, scope, run: () => loadRecoveryEffect(scope)() };
}

test('interrupted photo offers removal and wakes the remaining queue', async () => {
  const { state, run } = fixture();
  const cleanup = run(); await tick();
  assert.equal(state.prompts[0][0], 'Finish preparing your photo');
  state.prompts[0][2].find((action) => action.text === 'Remove photo').onPress();
  await tick();
  assert.equal(state.cancelled[0].messageId, 'photo');
  assert.deepEqual(state.flushed, ['owner']);
  assert.equal(state.scans, 1);
  cleanup();
});

test('reselected photo preserves message identity, reply, generation and queue position', async () => {
  const { state, run } = fixture();
  const cleanup = run(); await tick();
  state.prompts[0][2].find((action) => action.text === 'Choose photo').onPress();
  await tick(); await tick();
  assert.equal(state.reselected[0].preparationId, 'old-attempt');
  assert.equal(state.reselected[1].preparationId, 'new-attempt');
  assert.equal(state.queued[0].reservation.scope.messageId, 'photo');
  assert.equal(state.queued[0].reservation.scope.generationId, 'generation');
  assert.equal(state.queued[0].preparingBubble.message.replyToId, 'reply');
  assert.equal(state.released, 1);
  cleanup();
});

test('a retired thread does not present recovery actions', async () => {
  const { state, run } = fixture();
  const cleanup = run(); state.current = false; await tick();
  assert.equal(state.prompts.length, 0);
  cleanup();
});


test('interrupted video recovery preserves identity and prepares the original media type', async () => {
  const { state, run } = fixture('video');
  const cleanup = run(); await tick();
  assert.equal(state.prompts[0][0], 'Finish preparing your video');
  state.prompts[0][2].find((action) => action.text === 'Choose video').onPress();
  await tick(); await tick();
  assert.deepEqual(Array.from(state.pickerOptions.mediaTypes), ['videos']);
  assert.equal(state.preparedVideo.uri, 'file://media');
  assert.equal(state.preparedVideo.durationMs, 1000);
  assert.equal(state.queued[0].mediaType, 'video');
  assert.equal(state.queued[0].durationMs, 1000);
  assert.equal(state.queued[0].reservation.scope.messageId, 'photo');
  assert.equal(state.queued[0].reservation.scope.preparationId, 'new-attempt');
  assert.equal(state.queued[0].preparingBubble.message.replyToId, 'reply');
  cleanup();
});

test('interrupted video can be removed, releasing later messages', async () => {
  const { state, run } = fixture('video');
  const cleanup = run(); await tick();
  state.prompts[0][2].find((action) => action.text === 'Remove video').onPress();
  await tick();
  assert.equal(state.cancelled[0].messageId, 'photo');
  assert.deepEqual(state.flushed, ['owner']);
  cleanup();
});

test('video recovery rejects a selected photo without changing the reservation', async () => {
  const { state, scope, run } = fixture('video');
  scope.ImagePicker.launchImageLibraryAsync = async () => ({ canceled: false, assets: [{ uri: 'file://photo', type: 'image' }] });
  const cleanup = run(); await tick();
  state.prompts[0][2].find((action) => action.text === 'Choose video').onPress();
  await tick(); await tick();
  assert.equal(state.reselected, undefined);
  assert.equal(state.queued.length, 0);
  assert.equal(state.prompts[1][0], 'Attachment unavailable');
  cleanup();
});


test('video recovery respects the current video moderation gate', async () => {
  const { state, scope, run } = fixture('video');
  scope.getMediaModerationCapabilities = () => ({ chatVideoUploads: false });
  const cleanup = run(); await tick();
  state.prompts[0][2].find((action) => action.text === 'Choose video').onPress();
  await tick();
  assert.equal(state.prompts[1][0], 'Video sharing is temporarily paused');
  assert.equal(state.reselected, undefined);
  assert.equal(state.queued.length, 0);
  cleanup();
});
