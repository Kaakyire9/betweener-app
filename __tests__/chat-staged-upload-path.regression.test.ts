import assert from 'node:assert/strict';
import test from 'node:test';
import { isChatStagedUploadPath, safeChatUploadFileName } from '../lib/offline/chat-staged-upload-path.ts';

const root = 'file:///cache/offline-chat-uploads/';

test('unsafe dot names never escape a new operation directory', () => {
  assert.equal(safeChatUploadFileName('.', 'upload-1'), 'upload-1');
  assert.equal(safeChatUploadFileName('..', 'upload-1'), 'upload-1');
  assert.equal(safeChatUploadFileName('   ', 'upload-1'), 'upload-1');
  assert.equal(safeChatUploadFileName('photo 1.jpg', 'upload-1'), 'photo-1.jpg');
  assert.equal(safeChatUploadFileName('../photo.jpg', 'upload-1'), '..-photo.jpg');
});

test('path validation accepts legacy and operation-scoped files only within the staging root', () => {
  for (const relative of ['owner/old.jpg', 'owner/00000000-0000-4000-8000-000000000001/new.jpg']) {
    assert.equal(isChatStagedUploadPath(root, root + relative), true);
  }
  for (const relative of [
    '../outside', 'owner/../outside', 'owner/operation/..', 'owner/operation/.',
    'owner/%2e%2e/outside', 'owner/operation%2f..%2foutside',
    'owner\\..\\outside', 'owner/file.jpg/child', 'owner/', '/owner/file.jpg',
    'owner/operation/file.jpg/extra', 'owner/file.jpg?query',
    'owner/00000000-0000-4000-8000-000000000001',
  ]) assert.equal(isChatStagedUploadPath(root, root + relative), false, relative);
  assert.equal(isChatStagedUploadPath(root, 'file:///cache/other/file.jpg'), false);
  assert.equal(isChatStagedUploadPath('', 'owner/file.jpg'), false);
});
