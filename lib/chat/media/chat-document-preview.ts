import { randomUUID } from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';

const PREVIEW_ROOT = FileSystem.cacheDirectory
  ? `${FileSystem.cacheDirectory}chat-document-previews/`
  : null;
const previewDirectoryName = /^(?:\d+-[a-z0-9]{1,8}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const pendingCleanup = new Set<string>();
let startupRecovery: Promise<void> | undefined;

const discardPreview = async (directory: string) => {
  try {
    await FileSystem.deleteAsync(directory, { idempotent: true });
    pendingCleanup.delete(directory);
  } catch {
    pendingCleanup.add(directory);
  }
};

export const recoverChatDocumentPreviews = async () => {
  if (!PREVIEW_ROOT) return;
  const root = PREVIEW_ROOT;
  startupRecovery ??= (async () => {
    if (!(await FileSystem.getInfoAsync(root)).exists) return;
    const names = await FileSystem.readDirectoryAsync(root);
    await Promise.all(names.filter((name) => previewDirectoryName.test(name))
      .map((name) => discardPreview(`${root}${name}/`)));
  })().catch((error) => {
    startupRecovery = undefined;
    throw error;
  });
  await startupRecovery;
  await Promise.all([...pendingCleanup].map(discardPreview));
};

const isLocalDocumentUri = (uri: string) =>
  uri.startsWith('file://') || uri.startsWith('content://');

const safeExtension = (fileName: string) => {
  const extension = fileName.split('?')[0].split('.').pop()?.toLowerCase() ?? '';
  return /^[a-z0-9]{1,10}$/.test(extension) ? extension : 'bin';
};

export type PreparedChatDocumentPreview = {
  uri: string;
  readAccessRoot?: string;
  cleanup: () => Promise<void>;
};

/**
 * Gives WebView access to one isolated local document instead of the shared
 * attachment cache directory. The preview copy is disposable and excluded
 * from device backups because it lives under the cache directory.
 */
export const prepareChatDocumentPreview = async ({
  sourceUri,
  fileName,
  isCurrent,
}: {
  sourceUri: string;
  fileName: string;
  isCurrent: () => boolean;
}): Promise<PreparedChatDocumentPreview> => {
  if (!isCurrent()) throw new Error('chat_document_preview_retired');
  if (!isLocalDocumentUri(sourceUri)) {
    return { uri: sourceUri, cleanup: async () => {} };
  }

  if (!PREVIEW_ROOT) throw new Error('chat_document_preview_unavailable');
  await recoverChatDocumentPreviews();
  if (!isCurrent()) throw new Error('chat_document_preview_retired');
  const directory = `${PREVIEW_ROOT}${randomUUID()}/`;
  const destination = `${directory}document.${safeExtension(fileName)}`;
  try {
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    if (!isCurrent()) throw new Error('chat_document_preview_retired');
    await FileSystem.copyAsync({ from: sourceUri, to: destination });
    if (!isCurrent()) throw new Error('chat_document_preview_retired');
  } catch (error) {
    await discardPreview(directory);
    throw error;
  }

  return {
    uri: destination,
    readAccessRoot: directory,
    cleanup: () => discardPreview(directory),
  };
};
