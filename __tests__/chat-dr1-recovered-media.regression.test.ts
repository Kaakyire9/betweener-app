import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  openRecoveredChatMedia,
  readRecoveredChatMedia,
  type RecoveredMediaTransport,
} from '../lib/chat/media/chat-recovered-media.ts';

const identity = {
  generationId: 'bd110000-0000-4000-8000-000000000010',
  targetId: 'bd110000-0000-4000-8000-000000000011',
};
const messageId = 'bd110000-0000-4000-8000-000000000012';
const item = { id: 'bd110000-0000-4000-8000-000000000013', index: 0, kind: 'image' } as const;
const path = 'sender/receiver/synthetic-image.jpeg';
const access = { ...item, bucket: 'chat-media', path, leaseSeconds: 30 };
const envelope = (attachments: unknown[]) => ({ ...identity, messageId, attachments });
const mockUrl = 'https://mock.invalid/short-media-lease';

function transport(overrides: Partial<RecoveredMediaTransport> = {}): RecoveredMediaTransport {
  return {
    isCurrent: () => true,
    read: async (_messageId, attachmentId) => envelope(attachmentId ? [access] : [item]),
    sign: async () => mockUrl,
    ...overrides,
  };
}

test('recovered manifest exposes ordered canonical IDs and discards locator data', async () => {
  const visible = await readRecoveredChatMedia(transport({ read: async () => envelope([access]) }), identity, messageId);
  assert.deepEqual(visible, [item]);
  await assert.rejects(() => readRecoveredChatMedia(transport({ read: async () => envelope([item, item]) }), identity, messageId));
});

test('recovered attachment has two fresh authority checks and a bounded ordinary Storage lease', async () => {
  const signatures: unknown[][] = [];
  const reads: unknown[][] = [];
  const mediaTransport = transport({
    read: async (...args) => { reads.push(args); return envelope([access]); },
    sign: async (...args) => { signatures.push(args); return mockUrl; },
  });
  assert.deepEqual(await openRecoveredChatMedia(mediaTransport, identity, messageId, item, () => 100), {
    signedUrl: mockUrl, validUntil: 30_100,
  });
  assert.deepEqual(reads, [[messageId, item.id], [messageId, item.id]]);
  assert.deepEqual(signatures, [['chat-media', path, 30]]);
});

test('server revocation, generation changes and retired local scope discard minted URL', async () => {
  for (const revoked of [envelope([]), { ...envelope([access]), targetId: 'wrong-target' }]) {
    let read = 0;
    let signed = 0;
    const open = openRecoveredChatMedia(transport({
      read: async () => ++read === 1 ? envelope([access]) : revoked,
      sign: async () => { signed++; return mockUrl; },
    }), identity, messageId, item);
    if (!revoked.attachments.length) assert.equal(await open, null);
    else await assert.rejects(open, /recovered_media_invalid/);
    assert.equal(signed, 1);
  }
  let current = true;
  assert.equal(await openRecoveredChatMedia(transport({
    isCurrent: () => current,
    sign: async () => { current = false; return mockUrl; },
  }), identity, messageId, item), null);
});

test('wrong message, path, bucket and generation stop before signature and legacy fallback', async () => {
  for (const altered of [
    { ...envelope([access]), generationId: 'stale-generation' },
    { ...envelope([access]), messageId: 'another-message' },
    envelope([{ ...access, path: '../old-content.jpeg' }]),
    envelope([{ ...access, path: 'sender/%2e%2e/old-content.jpeg' }]),
    envelope([{ ...access, bucket: 'unrelated-bucket' }]),
    envelope([{ ...access, leaseSeconds: 31 }]),
  ]) {
    await assert.rejects(openRecoveredChatMedia(transport({
      read: async () => altered,
      sign: async () => assert.fail('incorrect authority reached the signer'),
    }), identity, messageId, item), /recovered_media_invalid/);
  }
});

test('time spent checking authority shrinks the lease and a changed locator never renders', async () => {
  let clock = 1_000;
  let read = 0;
  let validity = 0;
  const mediaTransport = transport({
    read: async () => {
      clock += 3_000;
      return ++read === 1 ? envelope([access]) : envelope([{ ...access, path: `${path}-replaced` }]);
    },
    sign: async (_, __, ttl) => { validity = ttl; return mockUrl; },
  });
  assert.equal(await openRecoveredChatMedia(mediaTransport, identity, messageId, item, () => clock), null);
  assert.equal(validity, 27);
  assert.equal(await openRecoveredChatMedia(transport({
    read: async () => { clock += 30_000; return envelope([access]); },
    sign: async () => assert.fail('expired lease should not reach signer'),
  }), identity, messageId, item, () => clock), null);
});
