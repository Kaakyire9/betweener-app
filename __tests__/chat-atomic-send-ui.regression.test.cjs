const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { DatabaseSync } = require('node:sqlite');

function loadCallbacks(path, names, scope) {
  const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = new Map();
  function visit(node) {
    if (ts.isVariableDeclaration(node) && names.includes(node.name.getText(file))) {
      const name = node.name.getText(file);
      const expression = ts.isCallExpression(node.initializer) && node.initializer.expression.getText(file) === 'useCallback'
        ? node.initializer.arguments[0]
        : node.initializer;
      declarations.set(name, expression.getText(file));
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.equal(declarations.size, names.length);
  const source = names.map((name) => `const ${name} = ${declarations.get(name)};`).join('\n');
  const compiled = ts.transpileModule(`${source}\nmodule.exports = { ${names.join(', ')} };`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const module = { exports: {} };
  vm.runInNewContext(compiled.outputText, { ...scope, module }, { filename: path });
  return module.exports;
}

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

test('a lost local view-once enqueue response retains the committed encrypted source', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('create table pending (id text primary key, local_uri text not null)');
  const removed = [];
  const alerts = [];
  const { sendEncryptedMediaAttachment } = loadCallbacks('components/chat/ChatScreen.tsx', ['sendEncryptedMediaAttachment'], {
    user: { id: 'owner' }, conversationId: 'peer', activePeerMessageUserId: 'peer',
    isChatBlocked: false, isBlockedByMe: false, isCurrentSendThread: () => true,
    ensureViewOnceKeys: async () => ({ keypair: { publicKeyB64: 'sender' }, recipientPublicKey: 'receiver' }),
    createChatAttachmentId: () => 'id', replyingTo: null,
    createViewOnceOptimisticMessage: ({ id }) => ({ id }),
    prepareDurableViewOnceAttachment: async () => ({ encryptedLocalUri: 'file://cipher.enc', encryptedFileName: 'cipher.enc',
      encryptedByteSize: 32, encryptedKeySenderB64: 'sender-key', encryptedKeyReceiverB64: 'receiver-key',
      keyNonceB64: 'key-nonce', mediaNonceB64: 'media-nonce' }),
    CHAT_ATTACHMENT_LIMITS: { imageBytes: 100, viewOnceVideoBytes: 100 }, ENCRYPTED_MEDIA_OVERHEAD_BYTES: 16,
    SECURE_VIEW_ONCE_POLICY_VERSION: 1,
    chatMessageToLocalRow: (_owner, _peer, message) => message,
    createQueuedViewOnceOutboxRow: ({ message, attachment }) => ({ id: message.id, uri: attachment.localUri }),
    ChatRepository: { enqueueMessageWithOutbox: async (_owner, _peer, _message, item) => {
      db.prepare('insert into pending values (?, ?)').run(item.id, item.uri);
      throw new Error('fixture lost local response after commit');
    } },
    removeStagedOfflineChatUpload: async (uri) => removed.push(uri),
    flushQueuedSend: () => assert.fail('Do not treat an uncertain commit as a confirmed enqueue'),
    Alert: { alert: (...args) => alerts.push(args) }, console: { log() {} },
  });
  await sendEncryptedMediaAttachment({ uri: 'file://plain.jpg', fileName: 'photo.jpg', contentType: 'image/jpeg', kind: 'image' });
  assert.deepEqual(db.prepare('select id, local_uri from pending').get(),
    Object.assign(Object.create(null), { id: 'temp-viewonce-id', local_uri: 'file://cipher.enc' }));
  assert.deepEqual(removed, []);
  assert.match(alerts[0][1], /could not confirm whether this media was queued/i);
  db.close();
});

test('view-once staged ciphertext is removed if the conversation changes before enqueue', async () => {
  let current = true;
  const removed = [];
  const { sendEncryptedMediaAttachment } = loadCallbacks('components/chat/ChatScreen.tsx', ['sendEncryptedMediaAttachment'], {
    user: { id: 'owner' }, conversationId: 'peer', activePeerMessageUserId: 'peer',
    isChatBlocked: false, isBlockedByMe: false, isCurrentSendThread: () => current,
    ensureViewOnceKeys: async () => ({ keypair: { publicKeyB64: 'sender' }, recipientPublicKey: 'receiver' }),
    createChatAttachmentId: () => 'id', replyingTo: null,
    createViewOnceOptimisticMessage: ({ id }) => ({ id }),
    prepareDurableViewOnceAttachment: async () => { current = false; return { encryptedLocalUri: 'file://cipher.enc' }; },
    CHAT_ATTACHMENT_LIMITS: { imageBytes: 100, viewOnceVideoBytes: 100 }, ENCRYPTED_MEDIA_OVERHEAD_BYTES: 16,
    removeStagedOfflineChatUpload: async (uri) => removed.push(uri), console: { log() {} },
  });
  await sendEncryptedMediaAttachment({ uri: 'file://plain.jpg', fileName: 'photo.jpg', contentType: 'image/jpeg', kind: 'image' });
  assert.deepEqual(removed, ['file://cipher.enc']);
});

function createComposerFixture(transaction, existingRetry = null) {
  const inputTextRef = { current: 'unsent fixture message' };
  const inputTextRevisionRef = { current: 0 };
  const state = { messages: [], flushes: [], alerts: [], writes: [], retries: [], active: true, reservationInserting: false };
  const updateDraft = (text) => {
    inputTextRevisionRef.current += 1;
    inputTextRef.current = text;
  };
  const callbacks = loadCallbacks(
    'components/chat/ChatScreen.tsx',
    ['showDurableOutgoingMessage', 'commitOutgoingText', 'sendMessage'],
    {
      user: { id: 'fixture-account' },
      activePeerMessageUserId: 'fixture-peer',
      editingMessage: null,
      isChatBlocked: false,
      peerResolved: true,
      replyingTo: null,
      inputTextRef,
      inputTextRevisionRef,
      textSendInFlightRef: { current: false },
      isCurrentSendThread: () => state.active,
      isMediaReservationInserting: () => state.reservationInserting,
      enqueueLocalTextMessage: async (input) => {
        state.writes.push(input);
        await transaction();
        return { ...input.message, status: 'queued' };
      },
      ChatRepository: { getOutboxItem: async () => existingRetry },
      ChatComposerDraftRepository: { clear: async () => {} },
      ChatOutboxService: {
        retryMessage: async (ownerUserId, clientMessageId, options) => {
          state.retries.push({ ownerUserId, clientMessageId, flush: options.flush });
          await transaction();
          return { requeued: true };
        },
      },
      createChatAttachmentId: () => `message-${state.writes.length + 1}`,
      createOptimisticTextMessage: ({ text, senderId, clientMessageId }) => ({
        id: clientMessageId, clientMessageId, text, senderId, status: 'sending',
      }),
      Alert: { alert: (...args) => state.alerts.push(args) },
      Haptics: { selectionAsync: async () => {} },
      appendMessage: (items, message) => [...items, message],
      setMessages: (update) => { state.messages = update(state.messages); },
      setInputText: updateDraft,
      setReplyingTo() {},
      updateTyping() {},
      flushQueuedSend: (owner) => state.flushes.push(owner),
      setTimeout() {},
    },
  );
  return { ...callbacks, state, inputTextRef, updateDraft };
}

const { isTextOutboxMessage } = loadCallbacks('lib/chat/thread-behavior.ts', ['isTextOutboxMessage'], {});

function loadGuardedCancellationCallbacks(names, scope) {
  return loadCallbacks('components/chat/ChatScreen.tsx', ['isGuardedPendingMessage', ...names], {
    isTextOutboxMessage,
    ...scope,
  });
}

const providerGif = { id: 'temp-expression-first', type: 'image', providerMedia: { kind: 'gif' } };
const moodSticker = { id: 'temp-sticker-first', type: 'mood_sticker' };

test('guarded pending sends and failed drafts use local-only actions', () => {
  const alerts = [];
  const dismissed = [];
  const closed = [];
  let currentOwner = true;
  const { handleDeleteAction } = loadGuardedCancellationCallbacks(['handleDeleteAction'], {
    user: { id: 'owner' },
    Alert: { alert: (...args) => alerts.push(args) },
    isCurrentSendThread: () => true,
    mediaOwner: { isCurrent: () => currentOwner },
    closeMessageActions: () => closed.push('actions'),
    setShowReactions: (value) => closed.push(value),
    dismissPendingLocalMessage: (message) => dismissed.push(message.id),
    hideMessageForMe() {},
    deleteMessageForEveryone() {},
  });

  const pending = { id: 'temp-text-first', senderId: 'owner', status: 'sending', type: 'text' };
  handleDeleteAction(pending);
  assert.equal(alerts[0][0], 'Stop sending locally?');
  assert.match(alerts[0][1], /already accepted by the server stays in the conversation/);
  assert.deepEqual(Array.from(alerts[0][2], ({ text }) => text), ['Keep message', 'Stop sending']);
  alerts[0][2][1].onPress();

  const failedVariants = [{ id: 'temp-text-failed', type: 'text' }, moodSticker, providerGif];
  for (const variant of failedVariants) {
    handleDeleteAction({ ...pending, ...variant, status: 'failed' });
    const [title, description, actions] = alerts.at(-1);
    assert.equal(title, 'Remove failed draft?');
    assert.equal(description, 'This removes the local failed draft only.');
    assert.deepEqual(Array.from(actions, ({ text }) => text), ['Keep message', 'Remove draft']);
    actions[1].onPress();
  }
  assert.deepEqual(dismissed, [pending.id, ...failedVariants.map(({ id }) => id)]);
  assert.deepEqual(closed, ['actions', null, 'actions', null, 'actions', null, 'actions', null]);

  handleDeleteAction({ ...pending, id: 'canonical-message', status: 'sent' });
  assert.deepEqual(Array.from(alerts.at(-1)[2], ({ text }) => text), ['Cancel', 'Delete for me', 'Delete for everyone']);
  handleDeleteAction({ ...pending, id: 'temp-image-fixture', type: 'image', isViewOnce: true });
  assert.equal(alerts.at(-1)[0], 'Delete message?');

  handleDeleteAction(pending);
  currentOwner = false;
  alerts.at(-1)[2][1].onPress();
  assert.equal(dismissed.length, 4);
  assert.equal(closed.length, 8);
});

test('an unconfirmed cancellation leaves the local message in place', async () => {
  const source = { id: 'temp-text-first', senderId: 'owner', status: 'sending', type: 'text' };
  const alerts = [];
  const calls = [];
  const { dismissPendingLocalMessage } = loadGuardedCancellationCallbacks(
    ['dismissPendingLocalMessage'],
    {
      user: { id: 'owner' },
      activePeerMessageUserId: 'peer',
      isCurrentSendThread: () => true,
      mediaOwner: { isCurrent: () => true },
      ChatOutboxService: { cancelMessage: async (owner, id, options) => {
        calls.push([owner, id, options.discardFailedLocally]);
        return false;
      } },
      ChatRepository: {
        getOutboxItem: async () => assert.fail('A false cancellation result must not fall back to a status read.'),
        deleteMessages: async () => assert.fail('An unconfirmed send must remain in local Chat.'),
      },
      Alert: { alert: (...args) => alerts.push(args) },
      setMessages: () => assert.fail('An unconfirmed send must remain in the conversation.'),
    },
  );

  assert.equal(await dismissPendingLocalMessage(source), false);
  assert.deepEqual(calls, [['owner', source.id, false]]);
  assert.match(alerts[0][1], /in progress or confirmed/);
});

test('confirmed guarded cleanup only removes the owner’s provisional projection from the UI', async () => {
  const source = { ...providerGif, clientMessageId: 'prior-provider-request-id', senderId: 'owner', status: 'failed' };
  const canonical = { ...source, id: 'canonical-provider-message', status: 'sent' };
  const otherOwner = { ...source, senderId: 'other-owner' };
  let messages = [source, canonical, otherOwner];
  const calls = [];
  const { dismissPendingLocalMessage } = loadGuardedCancellationCallbacks(['dismissPendingLocalMessage'], {
    user: { id: 'owner' },
    activePeerMessageUserId: 'peer',
    isCurrentSendThread: () => true,
    mediaOwner: { isCurrent: () => true },
    ChatOutboxService: { cancelMessage: async (owner, id, options) => {
      calls.push([owner, id, options.discardFailedLocally]);
      return true;
    } },
    ChatRepository: { deleteMessages: async () => assert.fail('Guarded cleanup is committed with cancellation.') },
    setMessages: (update) => { messages = update(messages); },
  });
  assert.equal(await dismissPendingLocalMessage(source), true);
  assert.deepEqual(calls, [['owner', source.clientMessageId, true]]);
  assert.deepEqual(messages, [canonical, otherOwner]);
});

test('a confirmed cancellation never writes to a retired account’s UI', async () => {
  const source = { id: 'temp-text-first', clientMessageId: 'another-id', senderId: 'owner', status: 'queued', type: 'text' };
  const confirm = deferred();
  let currentOwner = true;
  const { dismissPendingLocalMessage } = loadGuardedCancellationCallbacks(
    ['dismissPendingLocalMessage'],
    {
      user: { id: 'owner' },
      activePeerMessageUserId: 'peer',
      isCurrentSendThread: () => true,
      mediaOwner: { isCurrent: () => currentOwner },
      ChatOutboxService: { cancelMessage: () => confirm.promise },
      ChatRepository: { deleteMessages: async () => assert.fail('Guarded cleanup is committed with cancellation.') },
      setMessages: () => assert.fail('A prior account must not update the current thread.'),
    },
  );
  const cancellation = dismissPendingLocalMessage(source);
  currentOwner = false;
  confirm.resolve(true);
  assert.equal(await cancellation, true);
  assert.equal(await dismissPendingLocalMessage(source), false);
});

test('a photo reservation being inserted keeps text in the composer', async () => {
  const { sendMessage, state, inputTextRef } = createComposerFixture(async () => {});
  state.reservationInserting = true;
  await sendMessage();
  assert.equal(state.writes.length, 0);
  assert.equal(inputTextRef.current, 'unsent fixture message');
  assert.match(state.alerts[0][0], /preparing photo/i);
  state.reservationInserting = false;
  await sendMessage();
  assert.equal(state.writes.length, 1);
});

test('a prepared photo promotes its reserved identity and never falls back to a second enqueue', async () => {
  const calls = [];
  const preparation = { scope: { messageId: 'photo' }, assertActive: () => {} };
  const bubble = { message: { id: 'photo', replyToId: null }, attachmentIds: ['attachment'] };
  const { queueMediaAttachment } = loadCallbacks('components/chat/ChatScreen.tsx', ['queueMediaAttachment'], {
    user: { id: 'fixture-account' }, conversationId: 'fixture-peer', activePeerMessageUserId: 'fixture-peer',
    isCurrentSendThread: () => true, stageOfflineChatUpload: async () => 'file://staged',
    createChatAttachmentId: () => 'attachment', createChatAttachmentPreview: async () => null,
    createQueuedMediaMessage: ({ id }) => ({ id, clientMessageId: id, type: 'image' }),
    chatMessageToLocalRow: (_owner, _thread, message) => ({ id: message.id }),
    createQueuedMediaOutboxRow: ({ message }) => ({ id: message.id }),
    ChatRepository: {
      promoteMediaPreparation: async (scope, row, item) => { calls.push([scope.messageId, row.id, item.id]); return true; },
      enqueueMessageWithOutbox: () => assert.fail('A reservation must be promoted, not enqueued again'),
    },
    removeStagedOfflineChatUpload: () => assert.fail('A committed source must be retained'),
    removeChatAttachmentPreview: () => assert.fail('A committed preview must be retained'),
    flushQueuedSend: () => calls.push('flush'), showDurableOutgoingMessage: () => {},
    setReplyingTo: () => {}, setEditingMessage: () => {}, setViewOnceMode: () => {},
    setTimeout: () => {}, flatListRef: { current: null }, replyingTo: null,
  });
  assert.equal(await queueMediaAttachment({ localUri: 'file://source', fileName: 'photo.jpg',
    contentType: 'image/jpeg', mediaType: 'image', preparingBubble: bubble, reservation: preparation }), true);
  assert.deepEqual(calls, [['photo', 'photo', 'photo'], 'flush']);
});

test('a cancelled or stale photo reservation cannot publish and preserves the uncertain source', async () => {
  const removed = [];
  const bubble = { message: { id: 'photo', replyToId: null }, attachmentIds: ['attachment'] };
  const { queueMediaAttachment } = loadCallbacks('components/chat/ChatScreen.tsx', ['queueMediaAttachment'], {
    user: { id: 'fixture-account' }, conversationId: 'fixture-peer', activePeerMessageUserId: 'fixture-peer',
    isCurrentSendThread: () => true, stageOfflineChatUpload: async () => 'file://staged',
    createChatAttachmentId: () => 'attachment', createChatAttachmentPreview: async () => null,
    createQueuedMediaMessage: ({ id }) => ({ id, clientMessageId: id, type: 'image' }),
    chatMessageToLocalRow: (_owner, _thread, message) => ({ id: message.id }),
    createQueuedMediaOutboxRow: ({ message }) => ({ id: message.id }),
    ChatRepository: { promoteMediaPreparation: async () => false, getOutboxItem: async () => ({ payload_json: '{}' }),
      enqueueMessageWithOutbox: () => assert.fail('A stale reservation must never send under a new identity') },
    removeStagedOfflineChatUpload: async (uri) => removed.push(uri), removeChatAttachmentPreview: async () => {},
    discardPreparingMediaBubble: () => assert.fail('The durable reservation needs recovery'), replyingTo: null,
  });
  await assert.rejects(queueMediaAttachment({ localUri: 'file://source', fileName: 'photo.jpg',
    contentType: 'image/jpeg', mediaType: 'image', preparingBubble: bubble,
    reservation: { scope: { messageId: 'photo' }, assertActive: () => {} } }));
  assert.deepEqual(removed, []);
});

test('an ambiguous photo promotion preserves a source referenced by the durable outbox', async () => {
  const bubble = { message: { id: 'photo', replyToId: null }, attachmentIds: ['attachment'] };
  const { queueMediaAttachment } = loadCallbacks('components/chat/ChatScreen.tsx', ['queueMediaAttachment'], {
    user: { id: 'fixture-account' }, conversationId: 'fixture-peer', activePeerMessageUserId: 'fixture-peer',
    isCurrentSendThread: () => true, stageOfflineChatUpload: async () => 'file://staged',
    createChatAttachmentId: () => 'attachment', createChatAttachmentPreview: async () => null,
    createQueuedMediaMessage: ({ id }) => ({ id, clientMessageId: id, type: 'image' }),
    chatMessageToLocalRow: (_owner, _thread, message) => ({ id: message.id }),
    createQueuedMediaOutboxRow: ({ message }) => ({ id: message.id }),
    ChatRepository: { promoteMediaPreparation: async () => { throw new Error('lost local response'); },
      getOutboxItem: async () => ({ payload_json: '{"localUri":"file://staged"}' }) },
    removeStagedOfflineChatUpload: () => assert.fail('The durable source must be retained'),
    removeChatAttachmentPreview: () => assert.fail('The durable preview must be retained'), replyingTo: null,
  });
  await assert.rejects(queueMediaAttachment({ localUri: 'file://source', fileName: 'photo.jpg',
    contentType: 'image/jpeg', mediaType: 'image', preparingBubble: bubble,
    reservation: { scope: { messageId: 'photo' }, assertActive: () => {} } }));
});

test('a lost ordinary media enqueue response preserves the committed source and preview', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('create table pending (id text primary key, local_uri text, preview_uri text)');
  const bubble = { message: { id: 'photo', replyToId: null }, attachmentIds: ['attachment'] };
  const { queueMediaAttachment } = loadCallbacks('components/chat/ChatScreen.tsx', ['queueMediaAttachment'], {
    user: { id: 'owner' }, conversationId: 'peer', activePeerMessageUserId: 'peer',
    isCurrentSendThread: () => true, stageOfflineChatUpload: async () => 'file://copy',
    createChatAttachmentId: () => 'attachment',
    createChatAttachmentPreview: async () => ({ localUri: 'file://preview' }),
    createQueuedMediaMessage: ({ id }) => ({ id, clientMessageId: id, type: 'image' }),
    chatMessageToLocalRow: (_owner, _thread, message) => ({ id: message.id }),
    createQueuedMediaOutboxRow: ({ message, file }) => ({ id: message.id, uri: file.localUri, preview: file.previewLocalUri }),
    ChatRepository: { enqueueMessageWithOutbox: async (_owner, _peer, _message, item) => {
      db.prepare('insert into pending values (?, ?, ?)').run(item.id, item.uri, item.preview);
      throw new Error('network timeout after commit');
    } },
    removeStagedOfflineChatUpload: () => assert.fail('Committed source must remain available'),
    removeChatAttachmentPreview: () => assert.fail('Committed preview must remain available'),
    discardPreparingMediaBubble: () => {}, replyingTo: null,
  });
  await assert.rejects(queueMediaAttachment({ localUri: 'file://source', fileName: 'photo.jpg',
    contentType: 'image/jpeg', mediaType: 'image', preparingBubble: bubble }), /chat_media_enqueue_outcome_uncertain/);
  assert.deepEqual(db.prepare('select id, local_uri, preview_uri from pending').get(),
    Object.assign(Object.create(null), { id: 'photo', local_uri: 'file://copy', preview_uri: 'file://preview' }));
  db.close();
});

test('a lost album enqueue response preserves every committed staged item', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('create table pending (id text primary key, paths text)');
  let staged = 0;
  const { queueMediaAlbum } = loadCallbacks('components/chat/ChatScreen.tsx', ['queueMediaAlbum'], {
    user: { id: 'owner' }, activePeerMessageUserId: 'peer', isCurrentSendThread: () => true,
    stageOfflineChatUpload: async () => `file://copy-${++staged}`,
    createChatAttachmentId: () => 'id', createChatAttachmentPreview: async () => null,
    chatMessageToLocalRow: (_owner, _thread, message) => message,
    createQueuedMediaOutboxRow: ({ message, albumItems }) => ({ id: message.id, paths: albumItems.map((item) => item.localUri) }),
    ChatRepository: { enqueueMessageWithOutbox: async (_owner, _peer, _message, item) => {
      db.prepare('insert into pending values (?, ?)').run(item.id, JSON.stringify(item.paths));
      throw new Error('response lost');
    } },
    removeStagedOfflineChatUpload: () => assert.fail('Committed album source must remain available'),
    removeChatAttachmentPreview: () => assert.fail('Committed preview must remain available'),
    discardPreparingMediaBubble: () => {}, replyingTo: null,
  });
  await assert.rejects(queueMediaAlbum([
    { localUri: 'file://one', fileName: 'one.jpg', contentType: 'image/jpeg', mediaType: 'image' },
    { localUri: 'file://two', fileName: 'two.jpg', contentType: 'image/jpeg', mediaType: 'image' },
  ]), /chat_media_enqueue_outcome_uncertain/);
  assert.equal(db.prepare('select paths from pending').get().paths, '["file://copy-1","file://copy-2"]');
  db.close();
});

test('a lost voice enqueue response warns before another send and retains the recording', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('create table pending (local_uri text)');
  const alerts = [];
  const draft = { current: { uri: 'file://original.m4a', durationSeconds: 3 } };
  const { sendVoiceRecording } = loadCallbacks('components/chat/ChatScreen.tsx', ['sendVoiceRecording'], {
    recordingRef: { current: null }, recordingDraftRef: draft, voiceSendInFlightRef: { current: false },
    voicePreviewSoundRef: { current: null }, user: { id: 'owner' }, activePeerMessageUserId: 'peer',
    isCurrentSendThread: () => true, setIsUploadingVoice: () => {}, recordingDuration: 3,
    DEFAULT_VOICE_WAVEFORM: [], createChatAttachmentId: () => 'id',
    resolveChatVoiceRecordingMetadata: () => ({ extension: 'm4a', contentType: 'audio/mp4' }),
    stageOfflineChatUpload: async () => 'file://copy.m4a', replyingTo: null,
    chatMessageToLocalRow: (_owner, _peer, message) => message,
    buildVoiceOutboxRow: ({ localUri }) => ({ localUri }),
    ChatRepository: { enqueueMessageWithOutbox: async (_owner, _peer, _message, item) => {
      db.prepare('insert into pending values (?)').run(item.localUri);
      throw new Error('lost response');
    } },
    removeStagedOfflineChatUpload: () => assert.fail('Committed voice source must remain available'),
    setRecordingDuration: () => {}, setIsRecording: () => {}, setIsVoicePreviewReady: () => {},
    Alert: { alert: (...args) => alerts.push(args) }, console: { log() {} },
  });
  await sendVoiceRecording();
  assert.equal(db.prepare('select local_uri from pending').get().local_uri, 'file://copy.m4a');
  assert.equal(draft.current.uri, 'file://copy.m4a');
  assert.equal(draft.current.preserveOnDiscard, true);
  assert.match(alerts[0][1], /check this conversation/i);
  db.close();
});

test('discarding an uncertain voice draft does not delete an outbox source', async () => {
  const { discardVoiceRecording } = loadCallbacks('components/chat/ChatScreen.tsx', ['discardVoiceRecording'], {
    isRecording: true, recordingDraftRef: { current: { uri: 'file://copy.m4a', preserveOnDiscard: true } },
    recordingRef: { current: null }, FileSystem: { deleteAsync: () => assert.fail('Possible outbox source must be retained') },
    setAudioModeAsync: async () => {}, resetRecordingState: () => {}, console: { log() {} },
  });
  await discardVoiceRecording();
});

test('composer waits for durable acceptance and repeated taps enqueue one identified operation', async () => {
  const commit = deferred();
  const { sendMessage, state, inputTextRef } = createComposerFixture(() => commit.promise);
  const sending = sendMessage();
  await sendMessage();
  assert.equal(state.writes.length, 1);
  assert.equal(state.messages.length, 0);
  assert.equal(state.flushes.length, 0);
  assert.equal(inputTextRef.current, 'unsent fixture message');

  commit.resolve();
  await sending;
  await sendMessage();
  assert.equal(inputTextRef.current, '');
  assert.equal(state.messages[0].status, 'queued');
  assert.equal(state.messages[0].clientMessageId, state.writes[0].message.clientMessageId);
  assert.equal(state.writes.length, 1);
  assert.deepEqual(state.flushes, ['fixture-account']);
});

test('a rejected database write preserves composer text and leaves a retryable path', async () => {
  let available = false;
  const { sendMessage, state, inputTextRef } = createComposerFixture(async () => {
    if (!available) throw new Error('fixture disk full');
  });
  await sendMessage();
  assert.equal(inputTextRef.current, 'unsent fixture message');
  assert.equal(state.messages.length, 0);
  assert.equal(state.flushes.length, 0);
  assert.match(state.alerts[0][1], /try again/i);

  available = true;
  await sendMessage();
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].text, 'unsent fixture message');
});

test('a committed send preserves a newer composer draft', async () => {
  const commit = deferred();
  const { sendMessage, state, inputTextRef, updateDraft } = createComposerFixture(() => commit.promise);
  const sending = sendMessage();
  updateDraft('newer draft');
  commit.resolve();
  await sending;
  assert.equal(inputTextRef.current, 'newer draft');
  assert.equal(state.messages[0].text, 'unsent fixture message');
});

test('a retired Chat thread ignores completion but lets the owning outbox recover', async () => {
  const commit = deferred();
  const { sendMessage, state, inputTextRef } = createComposerFixture(() => commit.promise);
  const sending = sendMessage();
  state.active = false;
  commit.resolve();
  await sending;
  assert.equal(inputTextRef.current, 'unsent fixture message');
  assert.equal(state.messages.length, 0);
  assert.deepEqual(state.flushes, ['fixture-account']);
});

test('a persisted failed message requeues its original row before the UI changes', async () => {
  const commit = deferred();
  const started = deferred();
  const { commitOutgoingText, state } = createComposerFixture(() => {
    started.resolve();
    return commit.promise;
  }, { thread_id: 'fixture-peer' });
  const failed = { id: 'message-old', clientMessageId: 'message-old', senderId: 'fixture-account', status: 'failed' };
  state.messages.push(failed);
  const retrying = commitOutgoingText(failed, 'message-old');
  await started.promise;
  assert.equal(state.retries[0].clientMessageId, 'message-old');
  assert.equal(state.retries[0].flush, false);
  assert.equal(state.messages[0].status, 'failed');
  assert.equal(state.flushes.length, 0);
  commit.resolve();
  await retrying;
  assert.equal(state.messages[0].status, 'queued');
  assert.equal(state.messages[0].clientMessageId, 'message-old');
  assert.equal(state.writes.length, 0);
  assert.deepEqual(state.flushes, ['fixture-account']);
});

test('snapshot fallback excludes provisional and queued bubbles until durable hydration', () => {
  const { canonicalThreadSnapshot } = loadCallbacks('components/chat/ChatScreen.tsx', ['canonicalThreadSnapshot'], {});
  const canonical = { id: 'server-uuid', status: 'sent' };
  const source = [
    { id: 'temp-preparing', status: 'sending' },
    { id: 'temp-old-orphan', status: 'queued' },
    { id: 'temp-old-unconfirmed', status: 'delivered' },
    canonical,
  ];
  assert.deepEqual(canonicalThreadSnapshot(source), [canonical]);
});

test('quick reply keeps the draft and permits retry after a durable save failure', async () => {
  const first = deferred();
  const state = { draft: 'quick fixture reply', writes: 0, failed: false, sending: false };
  const { submitQuickReply } = loadCallbacks('components/InAppToasts.tsx', ['submitQuickReply'], {
    replyText: state.draft,
    replySendInFlight: { current: false },
    replyAccepted: { current: false },
    toast: { id: 'fixture-toast' },
    setReplySaveFailed: (value) => { state.failed = value; },
    setIsSendingReply: (value) => { state.sending = value; },
    closeReplyComposer: () => { state.draft = ''; },
    onQuickReply: async () => ++state.writes > 1 || first.promise,
  });

  const pending = submitQuickReply();
  await submitQuickReply();
  assert.equal(state.writes, 1);
  assert.equal(state.sending, true);
  first.resolve(false);
  await pending;
  assert.equal(state.draft, 'quick fixture reply');
  assert.equal(state.failed, true);
  assert.equal(state.sending, false);

  await submitQuickReply();
  await submitQuickReply();
  assert.equal(state.writes, 2);
  assert.equal(state.draft, '');
  assert.equal(state.failed, false);
});
