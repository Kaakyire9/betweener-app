import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPreparingMediaMessage,
  createQueuedMediaMessage,
  createQueuedMediaOutboxRow,
  createQueuedViewOnceOutboxRow,
} from '../lib/chat/attachments/chat-attachment-queue.ts';
import {
  buildPendingOutboxDueQueryParams,
  CHAT_PENDING_OUTBOX_DUE_QUERY,
} from '../lib/chat/local/chat-outbox-query.ts';

test('creates an immediate preparing bubble from picker-local media', () => {
  const message = createPreparingMediaMessage({
    id: 'temp-image-1',
    senderId: 'sender',
    items: [{
      attachmentId: 'attachment-1',
      type: 'image',
      localUri: 'file://picker/photo.jpg',
      mimeType: 'image/jpeg',
      width: 800,
      height: 1200,
    }],
    now: new Date('2026-01-01T00:00:00.000Z'),
  });

  assert.equal(message.imageUrl, 'file://picker/photo.jpg');
  assert.equal(message.status, 'sending');
  assert.equal(message.mediaItems?.[0]?.transferState, 'preparing');
  assert.equal(message.mediaItems?.[0]?.attachmentId, 'attachment-1');
});

test('creates a durable queued document message and outbox contract', () => {
  const message = createQueuedMediaMessage({
    id: 'temp-document-1', senderId: 'sender', mediaType: 'document',
    stagedUri: 'file://chat/report.pdf', fileName: 'report.pdf',
    documentSizeLabel: '120 KB', documentTypeLabel: 'PDF', now: new Date('2026-01-01T00:00:00.000Z'),
  });
  const row = createQueuedMediaOutboxRow({
    ownerUserId: 'sender', threadId: 'receiver', message, mediaType: 'document',
    file: { localUri: 'file://chat/report.pdf', fileName: 'report.pdf', contentType: 'application/pdf', attachmentId: 'attachment-1' },
    documentSizeLabel: '120 KB', documentTypeLabel: 'PDF', now: new Date('2026-01-01T00:00:00.000Z'),
  });

  assert.equal(message.document?.url, 'file://chat/report.pdf');
  assert.match(message.text, /report.pdf \| 120 KB \| PDF/);
  assert.deepEqual(JSON.parse(row.payload_json), {
    kind: 'chat_media_send', senderId: 'sender', receiverId: 'receiver', clientMessageId: 'temp-document-1',
    localUri: 'file://chat/report.pdf', fileName: 'report.pdf', contentType: 'application/pdf', mediaType: 'document',
    attachmentId: 'attachment-1', byteSize: null, width: null, height: null, durationMs: null,
    previewLocalUri: null, previewContentType: null, previewByteSize: null, previewWidth: null, previewHeight: null,
    replyToMessageId: null, documentName: 'report.pdf', documentSizeLabel: '120 KB', documentTypeLabel: 'PDF',
  });
});

test('persists encrypted view-once delivery metadata in the durable outbox', () => {
  const message = {
    ...createQueuedMediaMessage({
      id: 'temp-view-once-1', senderId: 'sender', mediaType: 'image',
      stagedUri: '', fileName: 'photo.jpg.enc', now: new Date('2026-01-01T00:00:00.000Z'),
    }),
    isViewOnce: true,
    encryptedMedia: true,
  };
  const row = createQueuedViewOnceOutboxRow({
    ownerUserId: 'sender',
    threadId: 'receiver',
    message,
    attachment: {
      localUri: 'file://cipher/photo.jpg.enc',
      fileName: 'photo.jpg.enc',
      contentType: 'image/jpeg',
      attachmentId: 'attachment-1',
      byteSize: 128,
      attachmentType: 'image',
      encryptedKeySender: 'sender-key',
      encryptedKeyReceiver: 'receiver-key',
      encryptedKeyNonce: 'key-nonce',
      encryptedMediaNonce: 'media-nonce',
      senderPublicKey: 'sender-public-key',
      policyVersion: 'secure-view-once-v1',
      senderPolicyAttested: true,
    },
    now: new Date('2026-01-01T00:00:00.000Z'),
  });
  const payload = JSON.parse(row.payload_json);

  assert.equal(payload.kind, 'chat_view_once_send');
  assert.equal(payload.viewOncePolicyVersion, 'secure-view-once-v1');
  assert.equal(payload.viewOnceSenderPolicyAttested, true);
  assert.equal(payload.localUri, 'file://cipher/photo.jpg.enc');
  assert.equal(payload.encryptedMediaAlg, 'nacl-secretbox');
  assert.equal(payload.senderPublicKey, 'sender-public-key');
});

test('persists one-photo upload state so finalisation retries do not overwrite immutable staging', () => {
  const message = createQueuedMediaMessage({
    id: 'temp-image-1', senderId: 'sender', mediaType: 'image',
    stagedUri: 'file://chat/photo.jpg', fileName: 'photo.jpg',
    now: new Date('2026-01-01T00:00:00.000Z'),
  });
  const row = createQueuedMediaOutboxRow({
    ownerUserId: 'sender',
    threadId: 'receiver',
    message,
    mediaType: 'image',
    file: {
      localUri: 'file://chat/photo.jpg',
      fileName: 'photo.jpg',
      contentType: 'image/jpeg',
      attachmentId: 'attachment-1',
      byteSize: 128,
    },
    now: new Date('2026-01-01T00:00:00.000Z'),
  });
  const payload = JSON.parse(row.payload_json);

  assert.equal(payload.compositionRevision, 0);
  assert.equal(payload.albumItems.length, 1);
  assert.equal(payload.albumItems[0].attachmentId, 'attachment-1');
  assert.equal(payload.albumItems[0].transferState, 'queued');
});

test('builds an index-friendly due outbox query without date wrappers or a cross-status OR scan', () => {
  assert.doesNotMatch(CHAT_PENDING_OUTBOX_DUE_QUERY, /datetime\s*\(/i);
  assert.match(CHAT_PENDING_OUTBOX_DUE_QUERY, /status = 'queued'/);
  assert.match(CHAT_PENDING_OUTBOX_DUE_QUERY, /union all/i);
  assert.match(CHAT_PENDING_OUTBOX_DUE_QUERY, /status = 'sending'/);
  assert.match(CHAT_PENDING_OUTBOX_DUE_QUERY,
    /status = 'failed'[\s\S]+error_code = 'MEDIA_OUTCOME_UNRESOLVED'/);
  assert.match(CHAT_PENDING_OUTBOX_DUE_QUERY, /updated_at <= \?/);
  assert.match(CHAT_PENDING_OUTBOX_DUE_QUERY, /order by candidate_order\.sequence asc/);

  assert.deepEqual(
    buildPendingOutboxDueQueryParams({
      ownerUserId: 'owner-1',
      now: '2026-07-26T12:00:00.000Z',
      staleSendingBefore: '2026-07-26T11:58:00.000Z',
      limit: 50,
    }),
    [
      'owner-1',
      '2026-07-26T12:00:00.000Z',
      'owner-1',
      '2026-07-26T11:58:00.000Z',
      '2026-07-26T12:00:00.000Z',
      'owner-1',
      '2026-07-26T12:00:00.000Z',
      null,
      null,
      '2026-07-26T12:00:00.000Z',
      '2026-07-26T11:58:00.000Z',
      50,
    ],
  );
});
