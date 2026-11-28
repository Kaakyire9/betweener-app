import { ChatMaintenanceHeld } from './chat-maintenance-route-gate.ts';

const CHAT_MAINTENANCE_PROJECT_ORIGIN = 'https://xsgzxadwuxuziubglvps.supabase.co';
const CHAT_STORAGE_BUCKETS = new Set([
  'chat-media',
  'voice-messages',
  'chat-attachment-staging-v1-2',
  'view-once-moderation',
  'moderation-quarantine',
]);

type StorageResult = { data?: unknown; error?: unknown };
type StorageBucket = {
  createSignedUrl(path: string, expiresIn: number, options?: unknown): PromiseLike<StorageResult>;
  download(path: string, options?: unknown): PromiseLike<StorageResult>;
  getPublicUrl(path: string, options?: unknown): StorageResult;
  upload(path: string, body: unknown, options?: unknown): PromiseLike<StorageResult>;
  remove(paths: string[]): PromiseLike<StorageResult>;
};
type StorageAuthority = {
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<StorageResult>;
  storage: { from(bucket: string): StorageBucket };
};
type AssertMaintenance = () => Promise<string | undefined>;
type Outcome = 'succeeded' | 'failed_definite' | 'uncertain' | 'grant_issued';

function isStaging(projectUrl: string): boolean {
  try {
    return new URL(projectUrl).origin === CHAT_MAINTENANCE_PROJECT_ORIGIN;
  } catch {
    return false;
  }
}

function uuid(): string {
  return crypto.randomUUID();
}

async function sha256(value: unknown): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify(value));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoded));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function requireRpc(authority: StorageAuthority, name: string, args: Record<string, unknown>) {
  const { data, error } = await authority.rpc(name, args);
  if (error || data !== true) throw new ChatMaintenanceHeld();
}

export function createChatMaintenanceStorage(
  projectUrl: string,
  authority: StorageAuthority,
  assertMaintenance: AssertMaintenance,
  route: string,
) {
  const guarded = isStaging(projectUrl);

  const finish = async (
    operationId: string,
    leaseToken: string,
    outcome: Outcome,
    safeAfter?: string,
  ) => requireRpc(authority, 'rpc_service_chat_storage_finish', {
    p_operation_id: operationId,
    p_lease_token: leaseToken,
    p_outcome: outcome,
    p_safe_after: safeAfter ?? null,
  });

  const run = async (
    kind: 'upload' | 'remove' | 'signed_read',
    bucket: string,
    paths: string[],
    operation: () => PromiseLike<StorageResult>,
    grantSeconds?: number,
  ): Promise<StorageResult> => {
    if (!guarded || !CHAT_STORAGE_BUCKETS.has(bucket)) {
      await assertMaintenance();
      return operation();
    }

    const revision = await assertMaintenance();
    if (!revision) throw new ChatMaintenanceHeld();
    const operationId = uuid();
    const leaseToken = uuid();
    const targetHash = await sha256({ bucket, kind, paths: [...paths].sort() });
    await requireRpc(authority, 'rpc_service_chat_storage_begin', {
      p_operation_id: operationId,
      p_lease_token: leaseToken,
      p_expected_revision: revision,
      p_route: route,
      p_operation_kind: kind,
      p_bucket_id: bucket,
      p_target_sha256: targetHash,
      p_lease_seconds: 900,
    });

    try {
      const result = await operation();
      if (result?.error) {
        await finish(operationId, leaseToken, kind === 'signed_read' ? 'failed_definite' : 'uncertain');
        return result;
      }
      if (kind === 'signed_read') {
        if (!Number.isSafeInteger(grantSeconds) || grantSeconds! < 1 || grantSeconds! > 86_400) {
          await finish(operationId, leaseToken, 'uncertain');
          throw new ChatMaintenanceHeld();
        }
        await finish(
          operationId,
          leaseToken,
          'grant_issued',
          new Date(Date.now() + grantSeconds! * 1000).toISOString(),
        );
      } else {
        await finish(operationId, leaseToken, 'succeeded');
      }
      return result;
    } catch (error) {
      try {
        await finish(operationId, leaseToken, 'uncertain');
      } catch {
        // The active row remains a drain blocker when completion is unavailable.
      }
      throw error;
    }
  };

  return {
    from(bucket: string) {
      const objects = authority.storage.from(bucket);
      return {
        createSignedUrl: (path: string, expiresIn: number, options?: unknown) => run(
          'signed_read', bucket, [path], () => objects.createSignedUrl(path, expiresIn, options), expiresIn,
        ),
        async download(path: string, options?: unknown) {
          await assertMaintenance();
          return objects.download(path, options);
        },
        getPublicUrl: (path: string, options?: unknown) => objects.getPublicUrl(path, options),
        upload: (path: string, body: unknown, options?: unknown) => run(
          'upload', bucket, [path], () => objects.upload(path, body, options),
        ),
        remove: (paths: string[]) => run(
          'remove', bucket, paths, () => objects.remove(paths),
        ),
      };
    },
  };
}
