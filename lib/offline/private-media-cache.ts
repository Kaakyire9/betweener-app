import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from 'expo-crypto';
import { File } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';

import { getApplicationChatSession } from '@/lib/auth/application-chat-owner';

export type PrivateMediaOwner = {
  userId: string;
  generation: string;
  access?: 'read-write' | 'read-only';
  isCurrent(): boolean;
  scopeKey(sourceKey: string): string | null;
};

const createScopedOwner = (
  userId: string,
  generation: string,
  access: 'read-write' | 'read-only',
  isCurrent: () => boolean,
): PrivateMediaOwner => {
  const prefix = `owner/${userId}/`;
  return {
    userId,
    generation,
    access,
    isCurrent,
    scopeKey(sourceKey: string) {
      if (!sourceKey.trim()) return null;
      if (!sourceKey.startsWith('owner/')) return `${prefix}${sourceKey}`;
      return sourceKey.startsWith(prefix) && sourceKey.length > prefix.length ? sourceKey : null;
    },
  };
};

export const capturePrivateMediaOwner = (expectedOwnerId?: string | null): PrivateMediaOwner | null => {
  const owner = getApplicationChatSession().owner;
  const session = owner.snapshot();
  if (!session || (expectedOwnerId != null && session.userId !== expectedOwnerId)) return null;
  return createScopedOwner(
    session.userId,
    session.generation,
    'read-write',
    () => owner.snapshot()?.generation === session.generation,
  );
};

export const createPrivateMediaReadOwner = (
  ownerUserId: string,
  binding: string,
  isCurrent: () => boolean,
) => createScopedOwner(ownerUserId, `offline:${binding}`, 'read-only', isCurrent);

type CacheLease<Tag> = {
  owner: PrivateMediaOwner;
  key: string;
  tag: Tag;
  isCurrent: () => boolean;
};

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const managedName = new RegExp(`^[0-9a-f]{64}\\.${uuid}(?:\\.part|\\.[a-z0-9]{2,8})$`);
const legacyName = /^[0-9a-f]{64}\.[a-z0-9]{2,8}$/;

export const createPrivateMediaCacheOperations = <Tag extends string | undefined>(directory: string) => {
  const managedDirectory = `${directory}private-media-v1/`;
  const active = new Map<string, { lease: CacheLease<Tag>; result: Promise<string | null> }>();
  const pendingDeletes = new Set<string>();
  let recovered: Promise<void> | undefined;

  const discard = async (uri: string) => {
    if (!directory.startsWith('file:')) return;
    const managed = uri.startsWith(managedDirectory) && managedName.test(uri.slice(managedDirectory.length));
    const legacy = uri.startsWith(directory) && legacyName.test(uri.slice(directory.length));
    if (!managed && !legacy) return;
    try {
      await FileSystem.deleteAsync(uri, { idempotent: true });
      pendingDeletes.delete(uri);
    } catch {
      pendingDeletes.add(uri);
    }
  };

  return {
    run(
      owner: PrivateMediaOwner,
      key: string,
      tag: Tag,
      work: (lease: CacheLease<Tag>) => Promise<string | null>,
    ): Promise<string | null> {
      if (owner.access === 'read-only' && tag !== 'read') return Promise.resolve(null);
      if (!owner.isCurrent() || owner.scopeKey(key) !== key) return Promise.resolve(null);
      const slot = JSON.stringify([key, tag]);
      const existing = active.get(slot);
      if (existing?.lease.isCurrent() && existing.lease.owner.generation === owner.generation) {
        return existing.result;
      }
      const lease: CacheLease<Tag> = {
        owner,
        key,
        tag,
        isCurrent: () => active.get(slot)?.lease === lease && owner.isCurrent(),
      };
      const result = Promise.resolve().then(async () => {
        const uri = lease.isCurrent() ? await work(lease) : null;
        return lease.isCurrent() ? uri : null;
      }).catch(() => null).finally(() => {
        if (active.get(slot)?.lease === lease) active.delete(slot);
      });
      active.set(slot, { lease, result });
      return result;
    },
    invalidate(matches: (lease: CacheLease<Tag>) => boolean) {
      for (const [key, { lease }] of active) if (matches(lease)) active.delete(key);
    },
    async recover(retainedUris: Iterable<string>) {
      if (!directory.startsWith('file:')) return;
      recovered ??= (async () => {
        const retained = new Set(retainedUris);
        if (!(await FileSystem.getInfoAsync(managedDirectory)).exists) return;
        const files = await FileSystem.readDirectoryAsync(managedDirectory);
        for (const name of files) {
          if (managedName.test(name) && (name.endsWith('.part') || !retained.has(managedDirectory + name))) {
            await discard(managedDirectory + name);
          }
        }
      })().catch((error) => {
        recovered = undefined;
        throw error;
      });
      await recovered;
      await Promise.all([...pendingDeletes].map(discard));
    },
    async allocatePath(key: string, extension: string) {
      if (!directory.startsWith('file:')) return null;
      if (!(await FileSystem.getInfoAsync(managedDirectory)).exists) {
        try {
          await FileSystem.makeDirectoryAsync(managedDirectory, { intermediates: true });
        } catch (error) {
          if (!(await FileSystem.getInfoAsync(managedDirectory)).exists) throw error;
        }
      }
      const hash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, key);
      const base = `${managedDirectory}${hash}.${randomUUID()}`;
      const localUri = `${base}.${/^[a-z0-9]{2,8}$/.test(extension) && extension !== 'part' ? extension : 'bin'}`;
      const temporaryUri = `${base}.part`;
      return {
        temporaryUri,
        localUri,
        // The authorization check and same-directory promotion share one JS turn.
        promote: () => new File(temporaryUri).moveSync(new File(localUri)),
      };
    },
    async ownsPath(key: string, uri: string) {
      if (!directory.startsWith('file:')) return false;
      const managed = uri.startsWith(managedDirectory);
      const name = managed ? uri.slice(managedDirectory.length) : uri.slice(directory.length);
      if (
        !uri.startsWith(directory) ||
        (managed ? !managedName.test(name) || name.endsWith('.part') : !legacyName.test(name)) ||
        pendingDeletes.has(uri)
      ) return false;
      const hash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, key);
      return name.startsWith(`${hash}.`);
    },
    discard,
  };
};
