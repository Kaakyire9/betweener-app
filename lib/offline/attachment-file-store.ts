import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';

import { readOfflineDataStrict, writeOfflineEnvelopeStrict } from '@/lib/offline/core';
import {
  capturePrivateMediaOwner,
  createPrivateMediaCacheOperations,
  type PrivateMediaOwner,
} from '@/lib/offline/private-media-cache';

const ATTACHMENT_CACHE_KEY = 'offline:attachment-file-store:v1';
const ATTACHMENT_CACHE_DIR = `${FileSystem.cacheDirectory ?? ''}offline-attachments/`;
const ATTACHMENT_CACHE_MAX_BYTES = 220 * 1024 * 1024;
const ATTACHMENT_CACHE_MAX_ENTRIES = 150;

export type OfflineAttachmentCategory = 'audio' | 'document';

type AttachmentCacheEntry = {
  localUri: string;
  sourceKey: string;
  category: OfflineAttachmentCategory;
  savedAt: number;
  lastAccessedAt: number;
  byteSize: number;
};
type AttachmentCacheMap = Record<string, AttachmentCacheEntry>;

const files = createPrivateMediaCacheOperations<OfflineAttachmentCategory | 'read'>(ATTACHMENT_CACHE_DIR);
let manifestMutation: Promise<void> = Promise.resolve();

const queueManifestMutation = <T>(operation: () => Promise<T>): Promise<T> => {
  const queued = manifestMutation.then(operation, operation);
  manifestMutation = queued.then(() => undefined, () => undefined);
  return queued;
};

const readManifest = async (): Promise<AttachmentCacheMap> => {
  const raw = await readOfflineDataStrict<AttachmentCacheMap>(ATTACHMENT_CACHE_KEY);
  if (raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid_attachment_cache_manifest');
  return raw;
};

const writeManifest = (map: AttachmentCacheMap) =>
  writeOfflineEnvelopeStrict(ATTACHMENT_CACHE_KEY, map, { kind: 'attachment-file-manifest' });

const recoverFiles = (entries: AttachmentCacheMap) =>
  files.recover(Object.values(entries).map((entry) => entry?.localUri));

export const recoverOfflineAttachmentFiles = () => queueManifestMutation(async () => {
  await recoverFiles(await readManifest());
});

const safeExtension = (value: string) => {
  const extension = value.split(/[?#]/)[0].split('.').pop()?.toLowerCase() ?? '';
  return /^[a-z0-9]{2,8}$/.test(extension) ? extension : 'bin';
};

const getExisting = async (entries: AttachmentCacheMap, key: string) => {
  const entry = entries[key];
  if (entry?.sourceKey !== key || typeof entry.localUri !== 'string' ||
    !await files.ownsPath(key, entry.localUri)) return null;
  const info = await FileSystem.getInfoAsync(entry.localUri);
  return info.exists && !info.isDirectory ? entry : null;
};

export const findOfflineAttachment = async (sourceKey: string, owner = capturePrivateMediaOwner()) => {
  const key = owner?.scopeKey(sourceKey);
  if (!owner || !key) return null;
  return files.run(owner, key, 'read', (lease) => queueManifestMutation(async () => {
    const entries = await readManifest();
    await recoverFiles(entries);
    const entry = await getExisting(entries, key);
    if (!entry || !lease.isCurrent()) return null;
    const now = Date.now();
    if (now - entry.lastAccessedAt > 60 * 60 * 1000) {
      await writeManifest({ ...entries, [key]: { ...entry, lastAccessedAt: now } }).catch(() => undefined);
    }
    return lease.isCurrent() ? entry.localUri : null;
  }));
};

type CacheInput = {
  sourceKey: string;
  category: OfflineAttachmentCategory;
  owner?: PrivateMediaOwner | null;
};

const cacheAttachment = async (
  { sourceKey, category, owner = capturePrivateMediaOwner() }: CacheInput,
  extension: string,
  transfer: (destination: string) => Promise<boolean>,
  assertActive?: () => void,
) => {
  const key = owner?.scopeKey(sourceKey);
  if (!owner || !key) return null;
  return files.run(owner, key, category, async (lease) => {
    const existing = await queueManifestMutation(async () => {
      const entries = await readManifest();
      await recoverFiles(entries);
      return getExisting(entries, key);
    });
    if (existing || !lease.isCurrent()) return existing?.localUri ?? null;

    const target = await files.allocatePath(key, extension);
    if (!target) return null;
    try {
      if (!lease.isCurrent()) return null;
      assertActive?.();
      if (!await transfer(target.temporaryUri) || !lease.isCurrent()) return null;
      const info = await FileSystem.getInfoAsync(target.temporaryUri);
      if (!info.exists || info.isDirectory || info.size <= 0 || info.size > ATTACHMENT_CACHE_MAX_BYTES) return null;
      const byteSize = info.size;

      return await queueManifestMutation(async () => {
        const entries = await readManifest();
        const committed = await getExisting(entries, key);
        if (committed || !lease.isCurrent()) return committed?.localUri ?? null;
        const now = Date.now();
        const next: AttachmentCacheMap = {
          [key]: { localUri: target.localUri, sourceKey: key, category, savedAt: now, lastAccessedAt: now, byteSize },
        };
        let total = byteSize;
        let count = 1;
        const evictions: string[] = [];
        const ordered = Object.keys(entries).filter((entryKey) => entryKey !== key)
          .sort((left, right) => (entries[right]?.lastAccessedAt ?? 0) - (entries[left]?.lastAccessedAt ?? 0));
        for (const entryKey of ordered) {
          const entry = await getExisting(entries, entryKey);
          if (!entry) {
            // Unknown legacy paths never grant a read or physical deletion.
            next[entryKey] = entries[entryKey];
            continue;
          }
          if (count < ATTACHMENT_CACHE_MAX_ENTRIES && total + entry.byteSize <= ATTACHMENT_CACHE_MAX_BYTES) {
            next[entryKey] = entry;
            total += entry.byteSize;
            count++;
          } else {
            evictions.push(entry.localUri);
          }
        }
        if (!lease.isCurrent()) return null;
        assertActive?.();
        await writeManifest(next);
        let promoted = false;
        try {
          if (!lease.isCurrent()) return null;
          assertActive?.();
          target.promote();
          promoted = true;
        } finally {
          // If rollback fails, the stale entry still cannot find a promoted file.
          if (!promoted) {
            await files.discard(target.localUri);
            await writeManifest(entries).catch(() => undefined);
          }
        }
        await Promise.all(evictions.map(files.discard));
        return lease.isCurrent() ? target.localUri : null;
      });
    } finally {
      await files.discard(target.temporaryUri);
    }
  });
};

export const cacheOfflineAttachment = ({
  remoteUri,
  fileName,
  ...input
}: CacheInput & { remoteUri: string; fileName?: string | null }) =>
  cacheAttachment(input, safeExtension(fileName || remoteUri), async (destination) => {
    const response = await FileSystem.downloadAsync(remoteUri, destination, {
      sessionType: FileSystem.FileSystemSessionType.FOREGROUND,
    });
    return response.status >= 200 && response.status < 300;
  });

export const persistOfflineAttachmentCopy = ({
  localUri,
  fileName,
  ownerUserId,
  assertActive,
  ...input
}: CacheInput & { localUri: string; fileName?: string | null; ownerUserId?: string; assertActive?: () => void }) => {
  const owner = input.owner === undefined ? capturePrivateMediaOwner(ownerUserId) : input.owner;
  if (!owner || (ownerUserId && ownerUserId !== owner.userId)) return Promise.resolve(null);
  return cacheAttachment({ ...input, owner }, safeExtension(fileName || localUri), async (destination) => {
    const cacheRoot = FileSystem.cacheDirectory;
    const relative = cacheRoot && localUri.startsWith(cacheRoot) ? localUri.slice(cacheRoot.length) : null;
    if (relative && /^(offline-(images|videos|attachments)\/|chat-view-once\/|viewonce-|chat-document-previews\/)/.test(relative)) {
      return false;
    }
    if (relative?.startsWith('offline-chat-uploads/')) {
      const ownerDirectory = await digestStringAsync(CryptoDigestAlgorithm.SHA256, owner.userId);
      if (!owner.isCurrent() || relative.split('/')[1] !== ownerDirectory) return false;
    }
    await FileSystem.copyAsync({ from: localUri, to: destination });
    return true;
  }, assertActive);
};

export const getOfflineAttachmentUsage = async () => {
  const empty = { bytes: 0, entries: 0, audioEntries: 0, documentEntries: 0 };
  const owner = capturePrivateMediaOwner();
  if (!owner) return empty;
  return queueManifestMutation(async () => {
    const entries = await readManifest();
    const usage = { ...empty };
    for (const key of Object.keys(entries)) {
      if (owner.scopeKey(key) !== key) continue;
      const entry = await getExisting(entries, key);
      if (!entry) continue;
      usage.bytes += Math.max(0, entry.byteSize);
      usage.entries++;
      if (entry.category === 'audio') usage.audioEntries++;
      if (entry.category === 'document') usage.documentEntries++;
    }
    return owner.isCurrent() ? usage : empty;
  }).catch(() => empty);
};

const clear = (ownerUserId: string, category?: OfflineAttachmentCategory) => {
  files.invalidate(({ owner, tag }) =>
    owner.userId === ownerUserId && (!category || tag === 'read' || category === tag));
  return queueManifestMutation(async () => {
    const entries = await readManifest();
    await recoverFiles(entries);
    const retained = { ...entries };
    const removed: string[] = [];
    let changed = false;
    for (const [key, entry] of Object.entries(entries)) {
      if (!key.startsWith(`owner/${ownerUserId}/`) || (category && entry?.category !== category)) continue;
      delete retained[key];
      changed = true;
      if (entry?.sourceKey === key && typeof entry.localUri === 'string' && await files.ownsPath(key, entry.localUri)) {
        removed.push(entry.localUri);
      }
    }
    if (!changed) return;
    try {
      await writeManifest(retained);
    } finally {
      await Promise.all(removed.map(files.discard));
    }
  });
};

export const clearOfflineAttachments = (category?: OfflineAttachmentCategory) => {
  const owner = capturePrivateMediaOwner();
  return owner ? clear(owner.userId, category) : Promise.resolve();
};

export const clearOfflineAttachmentsForOwner = (ownerUserId: string) =>
  ownerUserId ? clear(ownerUserId) : Promise.resolve();
