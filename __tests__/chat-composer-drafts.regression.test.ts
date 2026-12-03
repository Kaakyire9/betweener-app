import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  CHAT_COMPOSER_DRAFT_MAX_LENGTH,
  getChatComposerDraftPreview,
  hasChatComposerDraft,
  normalizeChatComposerDraft,
} from '../lib/chat/drafts/chat-composer-draft.ts';

test('composer drafts retain raw input while producing a compact list preview', () => {
  assert.equal(normalizeChatComposerDraft('  hello\nthere  '), '  hello\nthere  ');
  assert.equal(getChatComposerDraftPreview('  hello\nthere  '), 'Draft: hello there');
  assert.equal(hasChatComposerDraft(' \n '), false);
  assert.equal(hasChatComposerDraft(' hello '), true);
  assert.equal(
    normalizeChatComposerDraft('x'.repeat(CHAT_COMPOSER_DRAFT_MAX_LENGTH + 10)).length,
    CHAT_COMPOSER_DRAFT_MAX_LENGTH,
  );
});

test('composer draft storage is owner and thread scoped', () => {
  const schema = readFileSync(
    new URL('../lib/chat/local/chat-schema.ts', import.meta.url),
    'utf8',
  );
  assert.match(schema, /primary key\(owner_user_id, thread_id\)/i);
  assert.match(schema, /check\(length\(text\) <= 4000\)/i);
});

test('sign-out cleanup includes durable composer drafts', () => {
  const sqlite = readFileSync(
    new URL('../lib/storage/sqlite.ts', import.meta.url),
    'utf8',
  );
  assert.match(sqlite, /CHAT_TABLES_SCOPED_BY_OWNER[\s\S]*'chat_composer_drafts'/);
});
