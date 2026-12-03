/* global __dirname */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

test('secure reveal remains downstream of capture protection, claim, decryption and durable completion', () => {
  const hook = read('lib/chat/hooks/use-chat-thread-message-ui.ts');
  const capture = hook.indexOf('playback.captureLease = await acquireSecureViewOnceCaptureLease()');
  const claim = hook.indexOf('const prepared = await prepareViewOnceAttachment(');
  const decrypt = hook.indexOf('plaintext = await decryptMediaBytes({');
  const complete = hook.indexOf('const completed = await ChatRepository.completeViewOnceOpenAttempt(');
  const publish = hook.indexOf('setViewOnceMediaUri(reservedFile.uri)');

  assert.ok(capture >= 0);
  assert.ok(capture < claim);
  assert.ok(claim < decrypt);
  assert.ok(decrypt < complete);
  assert.ok(complete < publish);
});

test('luxury viewer is presentation-only and does not weaken protected playback', () => {
  const viewer = read('components/chat/view-once/SecureViewOnceViewer.tsx');
  const screen = read('components/chat/ChatScreen.tsx');

  assert.match(viewer, /Presentation-only shell\. The caller owns consume, decryption and capture protection/);
  assert.doesNotMatch(viewer, /prepareViewOnceAttachment|decryptMediaBytes|allowScreenCaptureAsync|fetch\(/);
  assert.match(viewer, /cachePolicy="none"/);
  assert.match(viewer, /ReduceMotion\.System/);
  assert.match(viewer, /disabled=\{loading \|\| !mediaUri\}/);
  assert.match(screen, /<SecureViewOnceViewer[\s\S]*visible=\{Boolean\(viewOnceModalMessage\)\}/);
});

test('secure viewer closes protected playback before opening the standard reaction picker', () => {
  const screen = read('components/chat/ChatScreen.tsx');
  const viewerStart = screen.indexOf('<SecureViewOnceViewer');
  const reactStart = screen.indexOf('onReact={() => {', viewerStart);
  const replyStart = screen.indexOf('onReply={() => {', reactStart);
  const handler = screen.slice(reactStart, replyStart);

  const close = handler.indexOf('closeViewOnceMessage().then');
  const nextFrame = handler.indexOf('requestAnimationFrame');
  const picker = handler.indexOf('setShowReactions(message.id)');

  assert.ok(viewerStart >= 0);
  assert.ok(reactStart >= 0);
  assert.ok(close >= 0, 'protected playback must close before the picker opens');
  assert.ok(close < nextFrame);
  assert.ok(nextFrame < picker);
  assert.doesNotMatch(handler, /openReactionSheet/);
});

test('decorative seal honors system reduced-motion preference', () => {
  const seal = read('components/chat/view-once/SecureViewOnceSeal.tsx');

  assert.match(seal, /const reduceMotion = useReducedMotion\(\)/);
  assert.match(seal, /pulse && !reduceMotion/);
  assert.match(seal, /cancelAnimation\(progress\)/);
  assert.match(seal, /reduceMotion\(ReduceMotion\.System\)/);
});
