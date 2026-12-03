import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';

import { readOfflineDataStrict, writeOfflineEnvelopeStrict } from '@/lib/offline/core';
import {
  capturePrivateMediaOwner,
  createPrivateMediaCacheOperations,
  type PrivateMediaOwner,
} from '@/lib/offline/private-media-cache';

type CacheEntry = { localUri: string; sourceKey: string; savedAt?: number };
type Manifest = Record<string, CacheEntry>;
type Owner = PrivateMediaOwner | null;
type Operation = 'read' | 'download' | 'copy' | 'resolve';
type Lease = { owner: PrivateMediaOwner; key: string; isCurrent(): boolean };
type KeyMatch = (key: string) => boolean;

const TOUCH_INTERVAL_MS = 60 * 60 * 1000;
const remoteUrl = (uri: string) => /^https?:\/\//i.test(uri);
const normalizeLocalUri = (uri: string) => uri.startsWith('/') ? `file://${uri}` : uri;
const ownerScopedKey = /^owner\/[^/]+\/.+/;
const cacheRelativePath = (uri: string) =>
  FileSystem.cacheDirectory && uri.startsWith(FileSystem.cacheDirectory)
    ? uri.slice(FileSystem.cacheDirectory.length)
    : null;

type VisualCacheOptions = {
  manifestKey: string;
  directory: string;
  kind: string;
  defaultExtension: string;
  maxBytes: number;
  maxEntries: number;
  acceptLegacyString?: boolean;
};

export const createVisualCacheStore = ({
  manifestKey, directory, kind, defaultExtension, maxBytes, maxEntries, acceptLegacyString,
}: VisualCacheOptions) => {
  const operations = createPrivateMediaCacheOperations<Operation>(directory);
  const pendingClears = new Set<KeyMatch>();
  let manifest: Manifest | null = null;
  let loading: Promise<Manifest> | null = null;
  let mutationQueue: Promise<void> = Promise.resolve();

  const serialize = <T>(work: () => Promise<T>) => {
    const pending = mutationQueue.then(work, work);
    mutationQueue = pending.then(() => undefined, () => undefined);
    return pending;
  };

  const isClearing = (key: string) => [...pendingClears].some((matches) => matches(key));
  const isCurrent = (lease: Lease) => lease.isCurrent() && !isClearing(lease.key);
  const run = (sourceKey: string, owner: Owner, tag: Operation, work: (lease: Lease) => Promise<string | null>) => {
    const key = owner?.scopeKey(sourceKey);
    if (!owner || !key || isClearing(key)) return Promise.resolve(null);
    return operations.run(owner, key, tag, work);
  };

  const readManifest = async (): Promise<Manifest> => {
    if (manifest) return manifest;
    loading ??= (async () => {
      const raw = await readOfflineDataStrict<unknown>(manifestKey);
      if (raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) {
        throw new Error('invalid_private_media_manifest');
      }
      const validated = await Promise.all(Object.entries(raw ?? {}).map(async ([sourceKey, rawEntry]) => {
        if (!ownerScopedKey.test(sourceKey)) return null;
        const entry = (
          acceptLegacyString && typeof rawEntry === 'string'
            ? { localUri: rawEntry }
            : rawEntry
        ) as Partial<CacheEntry> | null;
        if (
          !entry || typeof entry !== 'object' || typeof entry.localUri !== 'string' ||
          (entry.sourceKey != null && entry.sourceKey !== sourceKey) ||
          !await operations.ownsPath(sourceKey, entry.localUri)
        ) return null;
        // An interrupted manifest write may reference a final path that was never promoted.
        const info = await FileSystem.getInfoAsync(entry.localUri);
        if (!info.exists || info.isDirectory || info.size <= 0) return null;
        return [sourceKey, {
          sourceKey, localUri: entry.localUri,
          savedAt: typeof entry.savedAt === 'number' ? entry.savedAt : undefined,
        }] as const;
      }));
      const next = Object.fromEntries(validated.filter((entry) => entry !== null));
      await operations.recover(Object.values(next).map(({ localUri }) => localUri));
      manifest = next;
      return next;
    })().finally(() => { loading = null; });
    return loading;
  };

  const persistManifest = (next: Manifest) => writeOfflineEnvelopeStrict(manifestKey, next, { kind });
  const restoreManifest = (previous: Manifest) => persistManifest(previous).catch(() => undefined);

  const find = (lease: Lease) => serialize(async () => {
    const previous = await readManifest();
    const entry = previous[lease.key];
    if (!entry || !isCurrent(lease)) return null;
    const info = await FileSystem.getInfoAsync(entry.localUri);
    if (!isCurrent(lease)) return null;
    if (!info.exists || info.isDirectory || info.size <= 0) {
      const next = { ...previous };
      delete next[lease.key];
      manifest = next;
      return null;
    }
    if (Date.now() - (entry.savedAt ?? 0) >= TOUCH_INTERVAL_MS) {
      const touched = { ...previous, [lease.key]: { ...entry, savedAt: Date.now() } };
      try {
        await persistManifest(touched);
        if (isCurrent(lease)) manifest = touched;
        else await restoreManifest(previous);
      } catch {
        // Touching LRU metadata is optional for an already committed file.
      }
    }
    return isCurrent(lease) ? entry.localUri : null;
  });

  const extensionFor = (uri: string) => {
    const extension = uri.split(/[?#]/, 1)[0].split('.').pop()?.toLowerCase();
    return extension && /^[a-z0-9]{2,8}$/.test(extension) ? extension : defaultExtension;
  };

  const prune = async (previous: Manifest, entry: CacheEntry, size: number) => {
    const others = Object.values(previous).filter((item) => item.sourceKey !== entry.sourceKey);
    const candidates = await Promise.all(others.map(async (item) => {
      const info = await FileSystem.getInfoAsync(item.localUri);
      return info.exists && !info.isDirectory ? { item, size: info.size ?? 0 } : null;
    }));
    const ordered = candidates.filter((item) => item !== null);
    ordered.sort((left, right) => (right.item.savedAt ?? 0) - (left.item.savedAt ?? 0));
    const retained = [[entry.sourceKey, entry] as const];
    let total = size;
    for (const candidate of ordered) {
      if (retained.length >= maxEntries) break;
      if (total + candidate.size > maxBytes) continue;
      retained.push([candidate.item.sourceKey, candidate.item]);
      total += candidate.size;
    }
    return Object.fromEntries(retained);
  };

  const discardRemoved = async (previous: Manifest, next: Manifest) => {
    const retained = new Set(Object.values(next).map(({ localUri }) => localUri));
    await Promise.all(Object.values(previous)
      .filter(({ localUri }) => !retained.has(localUri))
      .map(({ localUri }) => operations.discard(localUri)));
  };

  const publish = async (
    lease: Lease,
    source: string,
    transfer: (temporaryUri: string) => Promise<boolean>,
  ) => {
    // Recover the previous process's uncommitted files before allocating a new path.
    const prior = await readManifest();
    await operations.recover(Object.values(prior).map(({ localUri }) => localUri));
    if (!isCurrent(lease)) return null;
    const file = await operations.allocatePath(lease.key, extensionFor(source));
    if (!file) return null;
    try {
      if (!isCurrent(lease) || !await transfer(file.temporaryUri) || !isCurrent(lease)) return null;
      const info = await FileSystem.getInfoAsync(file.temporaryUri);
      if (!info.exists || info.isDirectory || info.size <= 0 || info.size > maxBytes) return null;
      return await serialize(async () => {
        const previous = await readManifest();
        if (!isCurrent(lease)) return null;
        // A concurrent read/copy/download can discover and publish the same key.
        // Do not replace its authorized file with a second completion.
        const published = previous[lease.key];
        if (published) {
          const cachedInfo = await FileSystem.getInfoAsync(published.localUri);
          if (!isCurrent(lease)) return null;
          if (cachedInfo.exists && !cachedInfo.isDirectory) return published.localUri;
        }
        const entry = { localUri: file.localUri, sourceKey: lease.key, savedAt: Date.now() };
        const next = await prune(previous, entry, info.size ?? 0);
        if (!isCurrent(lease)) return null;
        // The manifest can survive interruption here, but the new plaintext still
        // has a staging name and cannot be rehydrated unless promotion completes.
        try {
          await persistManifest(next);
        } catch {
          await restoreManifest(previous);
          return null;
        }
        if (!isCurrent(lease)) {
          await restoreManifest(previous);
          return null;
        }
        try {
          file.promote();
        } catch {
          await restoreManifest(previous);
          await operations.discard(file.localUri);
          return null;
        }
        manifest = next;
        await discardRemoved(previous, next);
        return isCurrent(lease) ? file.localUri : null;
      });
    } finally {
      await operations.discard(file.temporaryUri);
    }
  };

  const download = async (lease: Lease, uri: string) => {
    const cached = await find(lease);
    if (cached || !isCurrent(lease)) return cached;
    return publish(lease, uri, async (temporaryUri) => {
      const result = await FileSystem.downloadAsync(uri, temporaryUri, {
        sessionType: FileSystem.FileSystemSessionType.FOREGROUND,
      });
      return result.status >= 200 && result.status < 300;
    });
  };

  const resolveLocalUri = async (lease: Lease, uri: string) => {
    const path = normalizeLocalUri(uri);
    if (path.startsWith('file:') && /(?:[\\]|%2e|%2f|%5c|\/\.{1,2}(?:\/|$))/i.test(path)) return null;
    const relative = cacheRelativePath(path);
    if (relative && /^(viewonce[-/]|chat-view-once\/|chat-document-previews\/)/.test(relative)) return null;
    if (relative && /^offline-(images|videos|attachments)\//.test(relative)) {
      return (await find(lease)) === path ? path : null;
    }
    const staged = relative?.match(/^(offline-chat-uploads)\/([^/]+)\/(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/)?[^/]+$/i)
      ?? relative?.match(/^(chat-attachment-previews)\/([^/]+)\/[^/]+$/);
    if (relative && /^(offline-chat-uploads|chat-attachment-previews)\//.test(relative)) {
      if (!staged) return null;
      const ownerHash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, lease.owner.userId);
      if (staged[2] !== ownerHash) return null;
    }
    return isCurrent(lease) ? path : null;
  };

  const clearMatching = async (matches: KeyMatch) => {
    pendingClears.add(matches);
    operations.invalidate((lease) => matches(lease.key));
    try {
      await serialize(async () => {
        const previous = await readManifest();
        const next = Object.fromEntries(Object.entries(previous).filter(([key]) => !matches(key)));
        // Hide the entries even if AsyncStorage rejects the retirement write.
        manifest = next;
        try {
          await persistManifest(next);
        } finally {
          await discardRemoved(previous, next);
          await operations.recover(Object.values(next).map(({ localUri }) => localUri));
        }
      });
    } finally {
      pendingClears.delete(matches);
    }
  };

  return {
    async prime() { await readManifest().catch(() => undefined); },
    peek(
      ownerUserId: string | null | undefined,
      sourceKey: string | null | undefined,
      suppliedOwner?: PrivateMediaOwner | null,
    ) {
      if (!ownerUserId || !sourceKey) return null;
      const owner = suppliedOwner === undefined ? capturePrivateMediaOwner(ownerUserId) : suppliedOwner;
      if (owner?.userId !== ownerUserId || !owner.isCurrent()) return null;
      const key = owner?.scopeKey(sourceKey);
      return key && !isClearing(key) ? manifest?.[key]?.localUri ?? null : null;
    },
    get(sourceKey?: string | null, owner = capturePrivateMediaOwner()) {
      return sourceKey ? run(sourceKey, owner, 'read', find) : Promise.resolve(null);
    },
    cache(sourceKey: string, uri?: string | null, owner = capturePrivateMediaOwner()) {
      if (!uri) return Promise.resolve(null);
      return run(sourceKey, owner, 'download', (lease) => remoteUrl(uri) ? download(lease, uri) : resolveLocalUri(lease, uri));
    },
    resolve(sourceKey: string, uri?: string | null, owner = capturePrivateMediaOwner()) {
      if (!uri) return Promise.resolve(null);
      return run(sourceKey, owner, 'resolve', async (lease) => {
        if (!remoteUrl(uri)) return resolveLocalUri(lease, uri);
        const cached = await download(lease, uri).catch(() => null);
        // The caller can still render its own live URL after an ordinary cache miss.
        return isCurrent(lease) ? cached ?? uri : null;
      });
    },
    copy(sourceKey: string, localUri?: string | null, uri?: string | null, owner = capturePrivateMediaOwner()) {
      if (!localUri) return Promise.resolve(null);
      return run(sourceKey, owner, 'copy', async (lease) => {
        const src = await resolveLocalUri(lease, localUri);
        if (!src || !/^(file|content):\/\//.test(src)) return null;
        if (src.startsWith(directory) && directory) return src;
        return publish(lease, uri ?? src, async (temporaryUri) => {
          await FileSystem.copyAsync({ from: src, to: temporaryUri });
          return true;
        });
      });
    },
    async remove(sourceKey?: string | null, owner = capturePrivateMediaOwner()) {
      if (owner?.access === 'read-only') return;
      const key = sourceKey && owner?.isCurrent() && owner.scopeKey(sourceKey);
      if (key) await clearMatching((candidate) => candidate === key).catch(() => undefined);
    },
    async clearOwner(ownerUserId: string) {
      if (ownerUserId) await clearMatching((key) => key.startsWith(`owner/${ownerUserId}/`));
    },
    async clearFragment(fragment: string, owner = capturePrivateMediaOwner()) {
      if (!fragment || owner?.access === 'read-only' || !owner?.isCurrent()) return;
      const prefix = `owner/${owner.userId}/`;
      await clearMatching((key) => key.startsWith(prefix) && key.slice(prefix.length).includes(fragment));
    },
  };
};
