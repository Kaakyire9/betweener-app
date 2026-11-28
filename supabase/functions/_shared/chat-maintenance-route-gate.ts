const CHAT_MAINTENANCE_HELD = 'CHAT_MAINTENANCE_HELD';
const CHAT_MAINTENANCE_PROJECT_ORIGIN = 'https://xsgzxadwuxuziubglvps.supabase.co';

type MaintenanceAuthority = {
  rpc(name: 'rpc_chat_maintenance_state'): PromiseLike<{ data: unknown; error: unknown }>;
};

export class ChatMaintenanceHeld extends Error {
  constructor() {
    super(CHAT_MAINTENANCE_HELD);
  }
}

export function isChatMaintenanceError(error: unknown): boolean {
  if (error instanceof ChatMaintenanceHeld) return true;
  if (!error || typeof error !== 'object') return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === 'PT503' && message === CHAT_MAINTENANCE_HELD;
}

async function readOpenRevision(authority: MaintenanceAuthority): Promise<string | null> {
  try {
    const { data, error } = await authority.rpc('rpc_chat_maintenance_state');
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    const { held, revision } = data as { held?: unknown; revision?: unknown };
    return held === false && typeof revision === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(revision)
      ? revision
      : null;
  } catch {
    return null;
  }
}

// Keep each invocation bound to its original maintenance revision. Reopening
// admission does not revive work that started before the hold.
export function createChatMaintenanceFence(projectUrl: string, authority: MaintenanceAuthority) {
  // Supabase supplies this URL in the runtime environment. Request headers do
  // not choose the project or make the maintenance RPC mandatory elsewhere.
  if (new URL(projectUrl).origin !== CHAT_MAINTENANCE_PROJECT_ORIGIN) return async () => undefined;
  let admittedRevision: string | null = null;
  let retired = false;
  return async (): Promise<string> => {
    if (retired) throw new ChatMaintenanceHeld();
    const revision = await readOpenRevision(authority);
    if (retired || revision === null || (admittedRevision !== null && admittedRevision !== revision)) {
      retired = true;
      throw new ChatMaintenanceHeld();
    }
    admittedRevision = revision;
    return revision;
  };
}

export function chatMaintenanceHoldResponse(headers?: HeadersInit) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Content-Type', 'application/json');
  responseHeaders.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify({
    code: CHAT_MAINTENANCE_HELD,
    error: CHAT_MAINTENANCE_HELD,
    retryable: true,
  }), { status: 503, headers: responseHeaders });
}
