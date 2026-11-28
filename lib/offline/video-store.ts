import * as FileSystem from 'expo-file-system/legacy';

import { createVisualCacheStore } from '@/lib/offline/visual-cache-store';

const store = createVisualCacheStore({
  manifestKey: 'offline:video-store:v1',
  directory: FileSystem.cacheDirectory ? FileSystem.cacheDirectory + 'offline-videos/' : '',
  kind: 'video-manifest',
  defaultExtension: 'mp4',
  maxBytes: 450 * 1024 * 1024,
  maxEntries: 80,
  acceptLegacyString: true,
});

export const primeOfflineVideoStore = store.prime;
export const peekOfflineVideoUri = store.peek;
export const getOfflineVideoUri = store.get;
export const cacheOfflineVideo = store.cache;
export const persistOfflineVideoCopy = store.copy;
export const rememberOfflineVideoUri = store.copy;
export const removeOfflineVideo = store.remove;
export const clearOfflineVideosForOwner = store.clearOwner;
