import * as FileSystem from 'expo-file-system/legacy';

import { capturePrivateMediaOwner } from '@/lib/offline/private-media-cache';
import { createVisualCacheStore } from '@/lib/offline/visual-cache-store';

const store = createVisualCacheStore({
  manifestKey: 'offline:image-store:v1',
  directory: FileSystem.cacheDirectory ? FileSystem.cacheDirectory + 'offline-images/' : '',
  kind: 'image-manifest',
  defaultExtension: 'jpg',
  maxBytes: 120 * 1024 * 1024,
  maxEntries: 250,
});

export const primeOfflineImageStore = store.prime;
export const peekOfflineImageUri = store.peek;
export const getOfflineImageUri = store.get;
export const cacheOfflineImage = store.cache;
export const resolveOfflineImageUri = store.resolve;
export const persistOfflineImageCopy = store.copy;
export const rememberOfflineImageUri = store.copy;
export const removeOfflineImage = store.remove;
export const clearOfflineImagesForOwner = store.clearOwner;
export const clearOfflineImagesMatchingSourceKey = store.clearFragment;

export const getOfflineImageUriForOwner = (ownerUserId: string, sourceKey?: string | null) =>
  ownerUserId ? store.get(sourceKey, capturePrivateMediaOwner(ownerUserId)) : Promise.resolve(null);

export const resolveOfflineImageUriForOwner = (
  ownerUserId: string,
  sourceKey: string,
  remoteUri?: string | null,
) => ownerUserId
  ? store.resolve(sourceKey, remoteUri, capturePrivateMediaOwner(ownerUserId))
  : Promise.resolve(null);
