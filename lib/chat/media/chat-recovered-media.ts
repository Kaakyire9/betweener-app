const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_LEASE_SECONDS = 30;

export type RecoveredMediaIdentity = Readonly<{ generationId: string; targetId: string }>;
type RecoveredMediaBucket = 'chat-media' | 'voice-messages';

export type RecoveredMediaItem = Readonly<{
  id: string;
  index: number;
  kind: 'image' | 'audio' | 'video';
}>;

type AuthorizedItem = RecoveredMediaItem & Readonly<{
  bucket: RecoveredMediaBucket;
  path: string;
  leaseSeconds: number;
}>;

export type RecoveredMediaTransport = Readonly<{
  isCurrent: () => boolean;
  read: (messageId: string, attachmentId: string | null) => Promise<unknown>;
  sign: (bucket: RecoveredMediaBucket, path: string, expiresIn: number) => Promise<string | null>;
}>;

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};

function readEnvelope(value: unknown, identity: RecoveredMediaIdentity, messageId: string) {
  const envelope = record(value);
  if (envelope.generationId !== identity.generationId || envelope.targetId !== identity.targetId ||
      envelope.messageId !== messageId || !Array.isArray(envelope.attachments) ||
      envelope.attachments.length > 21) throw new Error('recovered_media_invalid');
  return envelope.attachments;
}

function readItem(value: unknown): RecoveredMediaItem {
  const { id, index, kind } = record(value);
  if (typeof id !== 'string' || !UUID.test(id) || typeof index !== 'number' ||
      !Number.isInteger(index) || index < 0 || index > 20 ||
      (kind !== 'image' && kind !== 'video' && kind !== 'audio')) {
    throw new Error('recovered_media_invalid');
  }
  return { id, index, kind };
}

function readAccess(value: unknown, expected: RecoveredMediaItem): AuthorizedItem {
  const actual = readItem(value);
  const { bucket, path, leaseSeconds } = record(value);
  const expectedBucket = actual.kind === 'audio' ? 'voice-messages' : 'chat-media';
  if (actual.id !== expected.id || actual.index !== expected.index || actual.kind !== expected.kind ||
      bucket !== expectedBucket || typeof path !== 'string' || path.length < 10 || path.length > 500 ||
      !/^[A-Za-z0-9._/-]+$/.test(path) || path.split('/').some(segment => !segment || segment === '.' || segment === '..') ||
      typeof leaseSeconds !== 'number' || !Number.isInteger(leaseSeconds) || leaseSeconds < 2 ||
      leaseSeconds > MAX_LEASE_SECONDS) throw new Error('recovered_media_invalid');
  return { ...actual, bucket: expectedBucket, path, leaseSeconds };
}

export async function readRecoveredChatMedia(
  transport: RecoveredMediaTransport,
  identity: RecoveredMediaIdentity,
  messageId: string,
) {
  if (!UUID.test(messageId) || !transport.isCurrent()) return null;
  const value = await transport.read(messageId, null);
  if (!transport.isCurrent()) return null;
  const attachments = readEnvelope(value, identity, messageId);
  const items = attachments.map(readItem);
  if (new Set(items.map(({ id }) => id)).size !== items.length ||
      items.some((item, index) => index > 0 && item.index <= items[index - 1].index)) {
    throw new Error('recovered_media_invalid');
  }
  return items;
}

export async function openRecoveredChatMedia(
  transport: RecoveredMediaTransport,
  identity: RecoveredMediaIdentity,
  messageId: string,
  item: RecoveredMediaItem,
  now = () => performance.now(),
) {
  if (!UUID.test(messageId) || !transport.isCurrent()) return null;
  const readAccessForItem = async () => {
    const value = await transport.read(messageId, item.id);
    if (!transport.isCurrent()) return null;
    const entries = readEnvelope(value, identity, messageId);
    if (!entries.length) return null;
    if (entries.length !== 1) throw new Error('recovered_media_invalid');
    return readAccess(entries[0], item);
  };

  // No filesystem or legacy URL/cache is involved. Retire native consumers
  // within the same short bound, including server and client transport time.
  const started = now();
  const first = await readAccessForItem();
  if (!first || !transport.isCurrent()) return null;
  const deadline = started + first.leaseSeconds * 1000;
  const secondsLeft = Math.floor((deadline - now()) / 1000);
  if (secondsLeft < 2) return null;
  const signedUrl = await transport.sign(first.bucket, first.path, secondsLeft);
  if (!signedUrl?.startsWith('https://') || !transport.isCurrent()) return null;

  const checkedAt = now();
  const current = await readAccessForItem();
  if (!current || !transport.isCurrent() || current.bucket !== first.bucket || current.path !== first.path) return null;
  const validUntil = Math.min(deadline, checkedAt + current.leaseSeconds * 1000);
  if (validUntil <= now()) return null;
  return { signedUrl, validUntil };
}
