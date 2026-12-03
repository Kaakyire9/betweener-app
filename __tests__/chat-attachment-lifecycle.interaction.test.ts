import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  buildDeterministicChatAttachmentPath,
  consumeViewOnceAttachment,
  finalizeChatAttachment,
  finalizeChatAttachmentBatch,
  preflightChatImageAttachment,
  preflightChatImageAttachmentBatch,
} from '@/lib/chat/attachment-lifecycle';

jest.mock('@/lib/supabase', () => ({
  supabase: { functions: { invoke: jest.fn() } },
}));

const mockInvoke = (jest.requireMock('@/lib/supabase') as {
  supabase: { functions: { invoke: jest.Mock } };
}).supabase.functions.invoke as unknown as jest.MockedFunction<
  (...args: unknown[]) => Promise<{ data: unknown; error: unknown }>
>;

describe('chat attachment lifecycle', () => {
  beforeEach(() => mockInvoke.mockReset());

  it('uses one retry-stable path scoped to both participants and the client message', () => {
    const input = {
      senderId: 'sender-id',
      receiverId: 'receiver-id',
      clientMessageId: 'temp-video-123',
      attachmentId: 'attachment-id',
      fileName: 'Holiday Clip.MP4',
      mimeType: 'video/mp4',
    };
    expect(buildDeterministicChatAttachmentPath(input)).toBe(
      'sender-id/receiver-id/temp-video-123/attachment-id-attachment.mp4',
    );
    expect(buildDeterministicChatAttachmentPath(input)).toBe(buildDeterministicChatAttachmentPath(input));
  });

  it('finalizes through the authenticated server boundary', async () => {
    mockInvoke.mockResolvedValue({ data: { message: { id: 'message-id' } }, error: null });
    const input = {
      receiverId: 'receiver-id',
      clientMessageId: 'client-id',
      attachmentId: 'attachment-id',
      attachmentType: 'document' as const,
      bucketId: 'chat-media' as const,
      storagePath: 'sender/receiver/client-id/attachment-id-attachment.pdf',
      originalName: 'document.pdf',
      mimeType: 'application/pdf',
    };
    await expect(finalizeChatAttachment(input)).resolves.toEqual({ id: 'message-id' });
    expect(mockInvoke).toHaveBeenCalledWith('chat-attachment-finalize', {
      body: { contractVersion: '1.2.0', ...input },
    });
  });

  it('preserves the server error code when a view-once claim is rejected', async () => {
    mockInvoke.mockResolvedValue({
      data: null,
      error: {
        context: new Response(JSON.stringify({ error: 'view_once_already_consumed' }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        }),
      },
    });

    await expect(consumeViewOnceAttachment(
      'message-id',
      '11111111-1111-4111-8111-111111111111',
    )).rejects.toMatchObject({
      code: 'view_once_already_consumed',
      message: 'view_once_already_consumed',
    });
  });

  it('preserves moderation details when a batch finalization is rejected', async () => {
    mockInvoke.mockResolvedValue({
      data: null,
      error: {
        context: new Response(JSON.stringify({
          error: 'image_content_not_allowed',
          categories: ['sexual'],
        }), {
          status: 422,
          headers: { 'Content-Type': 'application/json' },
        }),
      },
    });

    await expect(finalizeChatAttachmentBatch({
      receiverId: 'receiver-id',
      clientMessageId: 'client-id',
      attachmentType: 'image',
      attachments: [{
        receiverId: 'receiver-id',
        clientMessageId: 'client-id',
        attachmentId: 'attachment-id',
        attachmentType: 'image',
        bucketId: 'chat-attachment-staging-v1-2',
        storagePath: 'sender/receiver-id/client-id/attachment-id-attachment.jpg',
        mimeType: 'image/jpeg',
      }],
    })).rejects.toMatchObject({
      code: 'image_content_not_allowed',
      status: 422,
      categories: ['sexual'],
      message: 'image_content_not_allowed',
    });
  });

  it('creates exact original and preview receipts in one paired moderation request', async () => {
    mockInvoke.mockResolvedValue({
      data: { approved: true, performance: { totalMs: 321 } },
      error: null,
    });
    const input = {
      receiverId: 'receiver-id',
      clientMessageId: 'client-id',
      attachmentId: 'attachment-id',
      bucketId: 'chat-attachment-staging-v1-2' as const,
      storagePath: 'sender/receiver-id/client-id/attachment-id-attachment.jpg',
      mimeType: 'image/jpeg',
      previewStoragePath: 'sender/receiver-id/client-id/attachment-id-preview.jpg',
      previewMimeType: 'image/jpeg' as const,
    };

    await expect(preflightChatImageAttachment(input)).resolves.toBeUndefined();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith('chat-attachment-finalize', {
      body: {
        mode: 'moderate_image_item',
        assetRole: 'pair',
        contractVersion: '1.2.0',
        ...input,
      },
    });
  });

  it('moderates an album through one authenticated batch request', async () => {
    mockInvoke.mockResolvedValue({
      data: { approved: true, attachmentCount: 2, performance: { totalMs: 500 } },
      error: null,
    });
    const attachment = {
      receiverId: 'receiver-id',
      clientMessageId: 'client-id',
      attachmentId: 'attachment-id',
      bucketId: 'chat-attachment-staging-v1-2' as const,
      storagePath: 'sender/receiver-id/client-id/attachment-id-attachment.jpg',
      mimeType: 'image/jpeg',
      previewStoragePath: 'sender/receiver-id/client-id/attachment-id-preview.jpg',
      previewMimeType: 'image/jpeg' as const,
    };
    const secondAttachment = {
      ...attachment,
      attachmentId: 'attachment-id-2',
      storagePath: 'sender/receiver-id/client-id/attachment-id-2-attachment.jpg',
      previewStoragePath: 'sender/receiver-id/client-id/attachment-id-2-preview.jpg',
    };

    await expect(preflightChatImageAttachmentBatch({
      receiverId: 'receiver-id',
      clientMessageId: 'client-id',
      attachments: [attachment, secondAttachment],
    })).resolves.toBeUndefined();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith('chat-attachment-finalize', {
      body: {
        mode: 'moderate_image_batch',
        contractVersion: '1.2.0',
        receiverId: 'receiver-id',
        clientMessageId: 'client-id',
        attachments: [attachment, secondAttachment],
      },
    });
  });

  it('preserves an HTTP classification when the gateway response is not JSON', async () => {
    mockInvoke.mockResolvedValue({
      data: null,
      error: {
        context: new Response('gateway unavailable', { status: 503 }),
      },
    });

    await expect(finalizeChatAttachmentBatch({
      receiverId: 'receiver-id',
      clientMessageId: 'client-id',
      attachmentType: 'image',
      attachments: [{
        receiverId: 'receiver-id',
        clientMessageId: 'client-id',
        attachmentId: 'attachment-id',
        attachmentType: 'image',
        bucketId: 'chat-attachment-staging-v1-2',
        storagePath: 'sender/receiver-id/client-id/attachment-id-attachment.jpg',
        mimeType: 'image/jpeg',
      }],
    })).rejects.toMatchObject({
      code: 'attachment_finalize_http_503',
      status: 503,
    });
  });

  it('returns the sender key snapshot required to decrypt view-once media reliably', async () => {
    mockInvoke.mockResolvedValue({
      data: {
        attachmentId: 'attachment-id',
        signedUrl: 'https://signed.example/view-once',
        attachmentType: 'image',
        mimeType: 'image/jpeg',
        byteSize: 1234,
        encryptedKeyReceiver: 'receiver-key',
        encryptedKeyNonce: 'nonce',
        encryptedMediaNonce: 'media-nonce',
        encryptedMediaAlg: 'nacl-secretbox',
        senderPublicKey: 'sender-public-key',
        resumeUntil: '2026-12-03T12:02:00.000Z',
      },
      error: null,
    });

    await expect(consumeViewOnceAttachment(
      'message-id',
      '11111111-1111-4111-8111-111111111111',
    )).resolves.toMatchObject({
      senderPublicKey: 'sender-public-key',
      resumeUntil: '2026-12-03T12:02:00.000Z',
    });
  });
});
