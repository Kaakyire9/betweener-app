import type { ChatOutboxDispatch } from '@/lib/chat/outbox/chat-outbox-dispatch';

export const CHAT_MAINTENANCE_HELD = 'CHAT_MAINTENANCE_HELD';
export const CHAT_MAINTENANCE_RETRY_MS = 30_000;

const STAGING_ORIGIN = 'https://xsgzxadwuxuziubglvps.supabase.co';
const CHECK_TIMEOUT_MS = 5_000;
const MAX_ERROR_BODY_LENGTH = 1024;

export const hasStagingChatMaintenance = () =>
  process.env.EXPO_PUBLIC_SUPABASE_URL?.trim().replace(/\/$/, '') === STAGING_ORIGIN;

// Temporary opt-in for the staging development client while the custom
// maintenance bootstrap is not deployed. Server rejections still apply.
export function skipStagingTextMaintenancePreflight(payload: { kind?: string; messageType?: string } | null): boolean {
  return typeof __DEV__ !== 'undefined' && __DEV__ === true && hasStagingChatMaintenance() &&
    process.env.EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP === 'true' &&
    payload?.kind === 'chat_text_send' && (payload.messageType === undefined || payload.messageType === 'text');
}

export async function isStagingChatWriteHeld(
  dispatch: ChatOutboxDispatch,
  options?: { allowMissingForText?: boolean },
): Promise<boolean> {
  if (!hasStagingChatMaintenance()) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    const { data, error } = await dispatch.client.rpc('rpc_chat_maintenance_state').abortSignal(controller.signal);
    if (options?.allowMissingForText && error?.code === 'PGRST202') return false;
    return Boolean(error) || !data || data.held !== false ||
      typeof data.revision !== 'string' || data.revision.length === 0;
  } catch {
    // Until staging has the bootstrap, leave the durable work untouched.
    return true;
  } finally {
    clearTimeout(timer);
  }
}

export function isChatMaintenanceError(error: unknown): boolean {
  if (!hasStagingChatMaintenance() || !error || typeof error !== 'object') return false;
  const { code, message, status, retryable } = error as Record<string, unknown>;
  return (code === CHAT_MAINTENANCE_HELD && status === 503 && retryable === true) ||
    (code === 'PT503' && message === CHAT_MAINTENANCE_HELD);
}

export function isChatMaintenanceBody(status: number, body: string): boolean {
  if (!hasStagingChatMaintenance() || status !== 503 || body.length > MAX_ERROR_BODY_LENGTH) return false;
  try {
    const payload: unknown = JSON.parse(body);
    if (!payload || typeof payload !== 'object') return false;
    const { code, error, message, retryable } = payload as Record<string, unknown>;
    return isChatMaintenanceError({ code: code ?? error, message, status, retryable });
  } catch {
    return false;
  }
}

export async function isChatMaintenanceResponse(response: Response): Promise<boolean> {
  if (!hasStagingChatMaintenance() || response.status !== 503 ||
    Number(response.headers.get('content-length')) > MAX_ERROR_BODY_LENGTH) return false;
  try {
    return isChatMaintenanceBody(response.status, await response.clone().text());
  } catch {
    return false;
  }
}
