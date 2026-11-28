const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function loadLibraryCallback(scope) {
  const path = 'components/chat/ChatScreen.tsx';
  const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'handleLibraryPress') {
      callback = node.initializer.arguments[0].getText(file);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(callback);
  const compiled = ts.transpileModule(`module.exports = ${callback}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const module = { exports: {} };
  vm.runInNewContext(compiled.outputText, { ...scope, module }, { filename: path });
  return module.exports;
}

test('single selected video reserves durable order before preparation or dispatch', async () => {
  const steps = [];
  const asset = { uri: 'file://video', type: 'video', fileName: 'video.mp4', mimeType: 'video/mp4', duration: 1000 };
  const bubble = { message: { id: 'video-message', clientMessageId: 'video-message' }, attachmentIds: ['attachment'] };
  let reserved;
  const callback = loadLibraryCallback({
    getMediaModerationCapabilities: () => ({ chatVideoUploads: true }), mediaUploadStatus: null,
    setMediaSafetyNotice() {}, showOpenSettingsPrompt() {}, closeAttachmentSheet() {},
    ImagePicker: { UIImagePickerControllerQualityType: { Medium: 1 },
      requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
      launchImageLibraryAsync: async () => ({ canceled: false, assets: [asset] }) },
    PICKER_MEDIA_TYPES_ALL: ['images', 'videos'], viewOnceMode: false, validateChatAttachment: () => null,
    beginPreparingMediaBubble: () => bubble, beginMediaUploadStatus: () => 'progress', clearMediaUploadStatus() {},
    user: { id: 'owner' }, activePeerMessageUserId: 'peer', isMediaReservationEnabled: () => true,
    beginMediaReservationInsertion: () => () => {}, beginMediaPreparation: () => () => {},
    beginChatOutboxDispatch: () => ({ assertActive() {} }), isCurrentSendThread: () => true,
    ChatRepository: {
      getMutationGenerationState: async () => ({ phase: 'NORMAL', active: { generationId: 'gen', targetId: 'target' } }),
      reserveMediaPreparation: async (scope) => { steps.push('reserve'); reserved = scope; return true; },
    },
    createChatAttachmentId: () => 'attempt', chatMessageToLocalRow: () => ({ id: 'video-message' }),
    prepareChatVideo: async () => { steps.push('prepare'); return { uri: 'file://prepared', fileName: 'video.mp4', contentType: 'video/mp4' }; },
    updateMediaUploadStatus() {}, resolvePreparedMediaDimension: () => null,
    queueMediaAttachment: async (input) => { steps.push('queue'); assert.equal(input.mediaType, 'video');
      assert.equal(input.reservation.scope.messageId, 'video-message'); },
    setMediaPreparationRecoveryScan() {}, Alert: { alert: (...args) => assert.fail(args[0]) },
  });
  await callback();
  assert.deepEqual(steps, ['reserve', 'prepare', 'queue']);
  assert.equal(reserved.ownerUserId, 'owner');
  assert.equal(reserved.threadId, 'peer');
  assert.equal(reserved.generationId, 'gen');
  assert.equal(reserved.messageId, 'video-message');
  assert.equal(reserved.kind, 'media');
});
