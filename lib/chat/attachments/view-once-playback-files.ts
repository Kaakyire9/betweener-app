import { randomUUID } from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';

const cacheRoot = FileSystem.cacheDirectory;
const directory = cacheRoot ? `${cacheRoot}chat-view-once/` : null;
const pendingOrVisible = new Set<string>();
const attachmentName = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|mp4)$/i;
const legacyPrefix = 'viewonce-';
let sweepPending: Promise<void> | undefined;

const discardFile = async (uri: string) => {
  const options = { idempotent: true };
  try {
    await FileSystem.deleteAsync(uri, options);
  } catch {
    // A retired output is never returned. Try removing the plaintext even if native deletion fails.
    try {
      if ((await FileSystem.getInfoAsync(uri)).exists) await FileSystem.writeAsStringAsync(uri, '');
    } catch { /* A later sweep retries this isolated file. */ }
    await FileSystem.deleteAsync(uri, options).catch(() => undefined);
  }
};

/** Recover abandoned private playback files from a killed process or interrupted cleanup. */
export const sweepViewOncePlaybackFiles = () => {
  if (sweepPending) return sweepPending;
  const sweep = async () => {
    if (!cacheRoot || !directory) return;
    const [legacy, current] = await Promise.all([
      FileSystem.readDirectoryAsync(cacheRoot).catch((): string[] => []),
      FileSystem.readDirectoryAsync(directory).catch((): string[] => []),
    ]);
    const abandoned = [
      ...legacy
        .filter((name) => name.startsWith(legacyPrefix) && attachmentName.test(name.slice(legacyPrefix.length)))
        .map((name) => `${cacheRoot}${name}`),
      ...current.filter((name) => attachmentName.test(name)).map((name) => `${directory}${name}`),
    ];
    for (const path of abandoned) {
      if (!pendingOrVisible.has(path)) await discardFile(path);
    }
  };
  sweepPending = sweep().finally(() => { sweepPending = undefined; });
  return sweepPending;
};

export const reserveViewOncePlaybackFile = async (extension: 'jpg' | 'mp4') => {
  if (!directory) throw new Error('view_once_cache_unavailable');
  await sweepViewOncePlaybackFiles();
  if (!(await FileSystem.getInfoAsync(directory)).exists) {
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
  }
  const uri = `${directory}${randomUUID()}.${extension}`;
  pendingOrVisible.add(uri);
  return {
    uri,
    async discard() {
      pendingOrVisible.delete(uri);
      await discardFile(uri);
    },
  };
};
