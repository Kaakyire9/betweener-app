import {
  chatRecoveryHoldResponse,
  type ChatRecoveryRouteDecision,
} from './chat-recovery-route-gate.ts';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_LEASE_SECONDS = 30;

type Scope = Readonly<{ generationId: string; targetId: string; permit: string; messageId: string; attachmentId: string }>;
type MediaGrant = Readonly<{ bucket: 'chat-media' | 'voice-messages'; path: string; leaseSeconds: number }>;
type RecoverySigner = Readonly<{
  projectUrl: string;
  routeDecision: () => Promise<ChatRecoveryRouteDecision>;
  readGrant: (scope: Scope) => Promise<unknown>;
  sign: (bucket: MediaGrant['bucket'], path: string, expiresIn: number) => Promise<string | null>;
  now?: () => number;
}>;

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

function readGrant(value: unknown, scope: Scope): MediaGrant | null {
  const response = asRecord(value);
  if (response.generationId !== scope.generationId || response.targetId !== scope.targetId ||
    response.messageId !== scope.messageId || !Array.isArray(response.attachments) || response.attachments.length !== 1) return null;
  const { id, kind, bucket, path, leaseSeconds } = asRecord(response.attachments[0]);
  const expectedBucket = kind === 'audio' ? 'voice-messages' : 'chat-media';
  if (id !== scope.attachmentId || (kind !== 'audio' && kind !== 'video' && kind !== 'image') ||
    bucket !== expectedBucket || typeof path !== 'string' || path.length < 10 || path.length > 500 ||
    !/^[A-Za-z0-9._/-]+$/.test(path) || path.split('/').some((segment) => !segment || segment === '.' || segment === '..') ||
    typeof leaseSeconds !== 'number' || !Number.isInteger(leaseSeconds) || leaseSeconds < 2 || leaseSeconds > MAX_LEASE_SECONDS) return null;
  return { bucket: expectedBucket, path, leaseSeconds };
}

function isScopedSignedUrl(url: string | null, projectUrl: string, grant: MediaGrant): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const project = new URL(projectUrl);
    return parsed.protocol === 'https:' && parsed.origin === project.origin &&
      !parsed.username && !parsed.password && !parsed.hash &&
      parsed.pathname === `/storage/v1/object/sign/${grant.bucket}/${grant.path}` &&
      parsed.searchParams.getAll('token').length === 1 && Boolean(parsed.searchParams.get('token'));
  } catch {
    return false;
  }
}

export async function serveRecoveredChatMedia(
  body: unknown, signer: RecoverySigner, responseHeaders: HeadersInit,
): Promise<Response> {
  const { generationId, targetId, permit, messageId, attachmentId, maxLeaseSeconds } = asRecord(body);
  const headers = new Headers(responseHeaders);
  headers.set('Content-Type', 'application/json');
  headers.set('Cache-Control', 'no-store');
  const json = (status: number, output: Record<string, unknown>) =>
    new Response(JSON.stringify(output), { status, headers });
  const unavailable = () => json(403, { code: 'CHAT_RECOVERED_MEDIA_UNAVAILABLE', retryable: false });
  if (typeof generationId !== 'string' || !UUID.test(generationId) || typeof targetId !== 'string' || !UUID.test(targetId) ||
    typeof permit !== 'string' || !UUID.test(permit) || typeof messageId !== 'string' || !UUID.test(messageId) ||
    typeof attachmentId !== 'string' || !UUID.test(attachmentId) || typeof maxLeaseSeconds !== 'number' ||
    !Number.isInteger(maxLeaseSeconds) || maxLeaseSeconds < 2 || maxLeaseSeconds > MAX_LEASE_SECONDS) {
    return json(400, { code: 'CHAT_RECOVERED_MEDIA_REQUEST_INVALID', retryable: false });
  }
  const scope = { generationId, targetId, permit, messageId, attachmentId };
  const now = signer.now ?? (() => performance.now());
  const currentRoute = async () => {
    const decision = await signer.routeDecision();
    return decision.state === 'upgrade_required' && decision.generationId === generationId && decision.targetId === targetId;
  };
  try {
    if (!await currentRoute()) return chatRecoveryHoldResponse('hold', headers);
    const checkedAt = now();
    const grant = readGrant(await signer.readGrant(scope), scope);
    if (!grant) return unavailable();
    const deadline = checkedAt + Math.min(grant.leaseSeconds, maxLeaseSeconds) * 1000;
    if (!await currentRoute()) return chatRecoveryHoldResponse('hold', headers);
    const expiresIn = Math.floor((deadline - now()) / 1000);
    if (expiresIn < 2) return unavailable();
    const url = await signer.sign(grant.bucket, grant.path, expiresIn);
    if (!isScopedSignedUrl(url, signer.projectUrl, grant)) return unavailable();

    const current = readGrant(await signer.readGrant(scope), scope);
    if (!current || grant.bucket !== current.bucket || grant.path !== current.path || now() >= deadline) return unavailable();
    if (!await currentRoute()) return chatRecoveryHoldResponse('hold', headers);
    const expiresInSeconds = Math.min(expiresIn, Math.floor((deadline - now()) / 1000));
    // Storage cannot recall a signed bearer. If revalidation gives a shorter
    // window, withhold the URL instead of reporting an artificial earlier expiry.
    if (expiresInSeconds < 1 || current.leaseSeconds < expiresIn) return unavailable();
    return json(200, { generationId, targetId, messageId, attachmentId, signedUrl: url, expiresInSeconds });
  } catch {
    return unavailable();
  }
}
