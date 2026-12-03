const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = (relativePath) => readFileSync(path.join(root, relativePath), 'utf8');

test('view-once cancellation commits the server fence before releasing the local queue', () => {
  const source = read('lib/chat/outbox/chat-outbox-service.ts');
  const branchStart = source.indexOf("payload?.kind === 'chat_view_once_send'", source.indexOf('async cancelMessage'));
  const branchEnd = source.indexOf("payload?.kind === 'chat_voice_send'", branchStart);
  const branch = source.slice(branchStart, branchEnd);

  const remoteFence = branch.indexOf('await cancelChatAttachmentBatch');
  const failedFence = branch.indexOf('return false;', branch.indexOf('catch (error)'));
  const localRelease = branch.indexOf("'cancelled'", remoteFence);

  assert.ok(remoteFence >= 0, 'view-once cancellation must request the server tombstone');
  assert.ok(failedFence > remoteFence, 'a failed server fence must fail closed');
  assert.ok(localRelease > failedFence, 'the local queue may be released only after the server fence succeeds');
});

test('a queued view-once send detects an older unresolved media predecessor', () => {
  const repository = read('lib/chat/local/chat-repository.ts');
  const screen = read('components/chat/ChatScreen.tsx');

  assert.match(repository, /getOldestUnresolvedMediaOutboxItem[\s\S]*status = 'failed'[\s\S]*CHAT_MEDIA_OUTCOME_UNRESOLVED/);
  assert.match(repository, /join chat_outbox_sequence[\s\S]*order by item_order\.sequence asc/);
  assert.match(screen, /flushQueuedViewOnceSend[\s\S]*getOldestUnresolvedMediaOutboxItem/);
  assert.match(screen, /Cancel earlier & continue/);
});

test('explicit predecessor recovery deletes only the cancelled local projection and resumes the same owner queue', () => {
  const screen = read('components/chat/ChatScreen.tsx');
  const recoveryStart = screen.indexOf("text: 'Cancel earlier & continue'");
  const recoveryEnd = screen.indexOf('}, [chatTransportReady, isCurrentSendThread, networkReady]);', recoveryStart);
  const recovery = screen.slice(recoveryStart, recoveryEnd);

  assert.match(recovery, /ChatOutboxService\.cancelMessage\([\s\S]*blocker\.local_message_id/);
  assert.match(recovery, /if \(!cancelled \|\| !isCurrentSendThread\(\)\)/);
  assert.match(recovery, /ChatRepository\.deleteMessages\([\s\S]*\[blocker\.local_message_id\]/);
  assert.match(recovery, /ChatOutboxService\.flushPending\(ownerUserId\)/);
});
