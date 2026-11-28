import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { Upload, defaultOptions, type PreviousUpload, type UrlStorage } from 'tus-js-client';
import { CHAT_MAINTENANCE_HELD, hasStagingChatMaintenance, isChatMaintenanceBody, isChatMaintenanceError } from '@/lib/chat/chat-maintenance';

import {
  buildChatUploadFingerprint,
  CHAT_RESUMABLE_UPLOAD_CHUNK_BYTES,
  createDirectStorageOrigin,
  isFreshChatUploadCheckpoint,
  resolveChatUploadByteSize,
} from '@/lib/chat/transfer/chat-upload-policy';

const TUS_URL_STORAGE_KEY = 'chat:tus-upload-urls:v1';
const TUS_RETRY_DELAYS_MS = [0, 2_000, 5_000, 10_000, 20_000];
const TUS_ENDPOINT_PATH = '/storage/v1/upload/resumable';

const isUploadUrlForOrigin = (uploadUrl: string | null | undefined, origin: string) => {
  if (!uploadUrl) return false;
  try {
    const url = new URL(uploadUrl);
    return url.origin === origin && !url.username && !url.password &&
      (url.pathname === TUS_ENDPOINT_PATH || url.pathname.startsWith(`${TUS_ENDPOINT_PATH}/`));
  } catch {
    return false;
  }
};

type TusErrorDetails = {
  originalRequest?: unknown;
  originalResponse?: { getStatus?: () => number; getBody?: () => string };
  causingError?: { message?: string };
};

const isImmutableObjectAlreadyPresentError = (error: unknown) => {
  const response = (error as TusErrorDetails | null)?.originalResponse;
  const status = response?.getStatus?.();
  if (status !== 400 && status !== 409) return false;
  const body = response?.getBody?.() ?? '';
  // TUS also returns 409 for an upload offset conflict. Only a Storage
  // response identifying an existing immutable object can skip another upload.
  return /\b(resource|object|asset) already exists\b/i.test(body) ||
    /"(?:error|code)"\s*:\s*"duplicate"/i.test(body);
};

const sanitizeTusError = (error: unknown) => {
  const details = error as TusErrorDetails | null;
  if (!details?.originalRequest && !details?.originalResponse) return error;
  const status = details.originalResponse?.getStatus?.() ?? 0;
  const body = details.originalResponse?.getBody?.() ?? '';
  if (isChatMaintenanceBody(status, body)) {
    return Object.assign(new Error(CHAT_MAINTENANCE_HELD), {
      code: CHAT_MAINTENANCE_HELD, status, retryable: true,
    });
  }
  let code = status >= 400 && status <= 599 ? `chat_upload_http_${status}` : 'chat_upload_network_interrupted';
  const source = details.causingError?.message;
  if (source === 'chat_unauthenticated' || source === 'chat_upload_cancelled' || source === 'chat_upload_origin_mismatch') {
    code = source;
  } else if (status === 401 || status === 403 || /row-level security/i.test(body)) {
    code = 'attachment_upload_not_authorized';
  } else if (status === 413) {
    code = 'attachment_size_invalid';
  } else if (status === 415) {
    code = 'attachment_content_mismatch';
  }
  // DetailedError.message includes the resumable URL and provider response.
  return Object.assign(new Error(code), { code, status });
};

type StoredUploadEntry = PreviousUpload & {
  fingerprint: string;
  ownerUserId?: string;
};

type StoredUploadMap = Record<string, StoredUploadEntry>;

export type ChatUploadProgress = {
  bytesUploaded: number;
  bytesTotal: number;
  fraction: number;
};

export type ChatUploadRequest = {
  bucket: string;
  objectPath: string;
  localUri: string;
  fileName: string;
  contentType: string;
  byteSize?: number | null;
  accessToken: string;
  getAccessToken?: () => string;
  anonKey: string;
  supabaseUrl: string;
  ownerUserId?: string;
  upsert?: boolean;
  onProgress?: (progress: ChatUploadProgress) => void;
};

export type ChatUploadResult = {
  objectPath: string;
  transport: 'tus';
  resumed: boolean;
};

type ActiveUpload = {
  ownerUserId: string;
  origin: string;
  bucket: string;
  objectPath: string;
  promise: Promise<ChatUploadResult>;
  stop: (terminate: boolean) => Promise<void>;
};

const activeUploads = new Map<string, ActiveUpload>();
let storageMutation: Promise<void> = Promise.resolve();

const queueStorageMutation = <T>(operation: () => Promise<T>): Promise<T> => {
  const queued = storageMutation.then(operation, operation);
  storageMutation = queued.then(
    () => undefined,
    () => undefined,
  );
  return queued;
};

const readStoredUploads = async (): Promise<StoredUploadMap> => {
  try {
    const raw = await AsyncStorage.getItem(TUS_URL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as StoredUploadMap).filter(([, entry]) =>
        isFreshChatUploadCheckpoint(entry.creationTime)),
    );
  } catch {
    return {};
  }
};

const writeStoredUploads = async (entries: StoredUploadMap) => {
  await AsyncStorage.setItem(TUS_URL_STORAGE_KEY, JSON.stringify(entries));
};

class ChatTusUrlStorage implements UrlStorage {
  constructor(
    private readonly ownerUserId?: string,
    private readonly origin?: string,
  ) {}
  async findAllUploads(): Promise<PreviousUpload[]> {
    const entries = await readStoredUploads();
    return Object.values(entries);
  }

  async findUploadsByFingerprint(fingerprint: string): Promise<PreviousUpload[]> {
    const entries = await readStoredUploads();
    return Object.values(entries).filter((entry) => entry.fingerprint === fingerprint);
  }

  async removeUpload(urlStorageKey: string): Promise<void> {
    await queueStorageMutation(async () => {
      const entries = await readStoredUploads();
      if (!entries[urlStorageKey]) return;
      delete entries[urlStorageKey];
      await writeStoredUploads(entries);
    });
  }

  async addUpload(fingerprint: string, upload: PreviousUpload): Promise<string> {
    const urlStorageKey = `chat-tus:${this.origin ?? ''}:${fingerprint}`;
    await queueStorageMutation(async () => {
      const entries = await readStoredUploads();
      entries[urlStorageKey] = {
        ...upload,
        fingerprint,
        urlStorageKey,
        ownerUserId: this.ownerUserId,
      };
      await writeStoredUploads(entries);
    });
    return urlStorageKey;
  }

  async clearForOwner(ownerUserId: string): Promise<void> {
    await queueStorageMutation(async () => {
      const entries = await readStoredUploads();
      const retained = Object.fromEntries(Object.entries(entries).filter(([, entry]) =>
        entry.ownerUserId !== ownerUserId &&
        !entry.fingerprint.includes(`:${ownerUserId}/`),
      ));
      await writeStoredUploads(retained);
    });
  }
}

const tusUrlStorage = new ChatTusUrlStorage();

const resolveByteSize = async (request: ChatUploadRequest) => {
  const info = await FileSystem.getInfoAsync(request.localUri);
  if (!info.exists || info.isDirectory) return null;
  return resolveChatUploadByteSize({
    stagedFileSize:
      'size' in info && typeof info.size === 'number'
        ? info.size
        : null,
    declaredByteSize: request.byteSize,
  });
};

const uploadTus = async (
  request: ChatUploadRequest,
  byteSize: number,
): Promise<ChatUploadResult> => {
  const directOrigin = createDirectStorageOrigin(request.supabaseUrl);
  const fingerprint = buildChatUploadFingerprint({
    bucket: request.bucket,
    objectPath: request.objectPath,
    byteSize,
    contentType: request.contentType,
  });
  const activeKey = `${directOrigin}:${fingerprint}`;
  let resumed = false;
  // Attachment paths are deterministic idempotency keys and staging is
  // intentionally immutable. Never request UPDATE permission by default.
  const upsert = request.upsert ?? false;
  const existing = activeUploads.get(activeKey);
  if (existing) return existing.promise;

  const ownerUserId = request.ownerUserId ?? request.objectPath.split('/')[0];
  const requestUrlStorage = new ChatTusUrlStorage(ownerUserId, directOrigin);
  let cancelled = false;
  let allowTermination = false;
  let stop!: ActiveUpload['stop'];
  const operation = new Promise<ChatUploadResult>((resolve, reject) => {
    const upload = new Upload(
      {
        uri: request.localUri,
        name: request.fileName,
        type: request.contentType,
      } as unknown as File,
      {
        endpoint: `${directOrigin}${TUS_ENDPOINT_PATH}`,
        chunkSize: CHAT_RESUMABLE_UPLOAD_CHUNK_BYTES,
        retryDelays: TUS_RETRY_DELAYS_MS,
        uploadSize: byteSize,
        headers: upsert ? { 'x-upsert': 'true' } : {},
        onBeforeRequest: (httpRequest) => {
          if (cancelled && !(allowTermination && httpRequest.getMethod() === 'DELETE')) {
            throw new Error('chat_upload_cancelled');
          }
          if (!isUploadUrlForOrigin(httpRequest.getURL(), directOrigin)) {
            throw new Error('chat_upload_origin_mismatch');
          }
          const accessToken = request.getAccessToken?.() ?? request.accessToken;
          httpRequest.setHeader('Authorization', `Bearer ${accessToken}`);
          httpRequest.setHeader('apikey', request.anonKey);
        },
        ...(request.getAccessToken ? {
          onShouldRetry: (error, attempt, options) => {
            if (hasStagingChatMaintenance() && isChatMaintenanceError(sanitizeTusError(error))) return false;
            try {
              request.getAccessToken?.();
            } catch {
              return false;
            }
            return defaultOptions.onShouldRetry?.(error, attempt, options) ?? false;
          },
        } : {}),
        metadata: {
          bucketName: request.bucket,
          objectName: request.objectPath,
          contentType: request.contentType,
          cacheControl: '3600',
        },
        fingerprint: async () => fingerprint,
        urlStorage: requestUrlStorage,
        storeFingerprintForResuming: true,
        removeFingerprintOnSuccess: true,
        uploadDataDuringCreation: false,
        onProgress: (bytesUploaded, bytesTotal) => {
          if (cancelled) return;
          request.onProgress?.({
            bytesUploaded,
            bytesTotal,
            fraction: bytesTotal > 0 ? Math.min(1, bytesUploaded / bytesTotal) : 0,
          });
        },
        onError: (error) => {
          if (cancelled) return;
          if (!upsert && isImmutableObjectAlreadyPresentError(error)) {
            // A prior attempt completed the immutable upload but lost the
            // response or failed during finalisation. Reuse that exact path;
            // the server still downloads and validates the authoritative bytes.
            resumed = true;
            resolve({ objectPath: request.objectPath, transport: 'tus', resumed });
            return;
          }
          reject(sanitizeTusError(error));
        },
        onSuccess: () => {
          if (cancelled) return;
          resolve({ objectPath: request.objectPath, transport: 'tus', resumed });
        },
      },
    );

    stop = (terminate) => {
      // tus abort does not call onError or onSuccess. Retire the promise first
      // so caller cancellation can release the owner's outbox flush.
      cancelled = true;
      allowTermination = terminate;
      reject(new Error('chat_upload_cancelled'));
      return upload.abort(terminate);
    };
    void upload.findPreviousUploads()
      .then((previousUploads) => {
        if (cancelled) return;
        const previous = previousUploads.find((item) =>
          isUploadUrlForOrigin(item.uploadUrl, directOrigin));
        if (previous) {
          resumed = true;
          upload.resumeFromPreviousUpload(previous);
        }
        upload.start();
      })
      .catch(reject);
  });
  const active = {
    ownerUserId,
    origin: directOrigin,
    bucket: request.bucket,
    objectPath: request.objectPath,
    promise: operation,
    stop,
  };
  activeUploads.set(activeKey, active);
  const forget = () => {
    if (activeUploads.get(activeKey) === active) activeUploads.delete(activeKey);
  };
  void operation.then(forget, forget);
  return operation;
};

export const ChatUploadTransport = {
  async upload(request: ChatUploadRequest): Promise<ChatUploadResult> {
    const byteSize = await resolveByteSize(request);
    request.getAccessToken?.();
    if (byteSize == null || byteSize <= 0) {
      throw new Error('chat_upload_source_unavailable');
    }
    // Expo FileSystem's legacy background uploader can raise an uncaught
    // NSURLSession Objective-C exception on iOS. Keep every attachment on the
    // same resumable transport so failures remain recoverable in JavaScript.
    const result = await uploadTus(request, byteSize);
    request.getAccessToken?.();
    return result;
  },

  async cancel(request: Pick<ChatUploadRequest, 'bucket' | 'objectPath' | 'byteSize' | 'contentType'>) {
    const origin = process.env.EXPO_PUBLIC_SUPABASE_URL;
    const directOrigin = origin ? createDirectStorageOrigin(origin) : null;
    const matching = [...activeUploads.values()].filter((active) =>
      active.bucket === request.bucket && active.objectPath === request.objectPath &&
      (!directOrigin || active.origin === directOrigin));
    await Promise.all(matching.map((active) => active.stop(false)));
    return matching.length > 0;
  },

  async clearForOwner(ownerUserId: string) {
    if (!ownerUserId) return;
    const matching = [...activeUploads.values()].filter((active) => active.ownerUserId === ownerUserId);
    await Promise.all(matching.map(async (active) => {
      await active.stop(true).catch(() => undefined);
    }));
    await tusUrlStorage.clearForOwner(ownerUserId);
  },
};
