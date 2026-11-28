export type ChatRecoveryRouteState = 'normal' | 'upgrade_required' | 'hold';

export type ChatRecoveryRouteDecision = {
  state: ChatRecoveryRouteState;
  generationId: string | null;
  targetId: string | null;
};

type RouteAuthority = {
  rpc(name: 'rpc_service_chat_dr2_route_state'): PromiseLike<{ data: unknown; error: unknown }>;
};

const recoveryUnavailable: ChatRecoveryRouteDecision = { state: 'hold', generationId: null, targetId: null };
const scopeId = (value: unknown) => typeof value === 'string'
  && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value) ? value : null;

export async function readChatRecoveryRouteDecision(authority: RouteAuthority): Promise<ChatRecoveryRouteDecision> {
  try {
    const { data, error } = await authority.rpc('rpc_service_chat_dr2_route_state');
    if (error || !data || Array.isArray(data) || typeof data !== 'object') return recoveryUnavailable;
    const { state, generationId, targetId } = data as Partial<Record<keyof ChatRecoveryRouteDecision, unknown>>;
    if (state !== 'normal' && state !== 'upgrade_required' && state !== 'hold') return recoveryUnavailable;
    return { state, generationId: scopeId(generationId), targetId: scopeId(targetId) };
  } catch {
    return recoveryUnavailable;
  }
}

export class ChatWorkerRecoveryHold extends Error {
  readonly state: Exclude<ChatRecoveryRouteState, 'normal'>;

  constructor(state: Exclude<ChatRecoveryRouteState, 'normal'>) {
    super('chat_recovery_hold');
    this.state = state;
  }
}

// An invocation keeps its first authority. An unavailable or different
// generation retires it even if a later check would succeed.
export function createLegacyChatWorkerFence(authority: RouteAuthority) {
  let admitted: ChatRecoveryRouteDecision | null = null;
  let retired: ChatWorkerRecoveryHold | null = null;
  return async () => {
    if (retired) throw retired;
    const current = await readChatRecoveryRouteDecision(authority);
    if (retired) throw retired;
    if (current.state !== 'normal' || !current.generationId || !current.targetId
      || (admitted && (admitted.generationId !== current.generationId || admitted.targetId !== current.targetId))) {
      retired = new ChatWorkerRecoveryHold(current.state === 'upgrade_required' ? current.state : 'hold');
      throw retired;
    }
    admitted = current;
  };
}

export function chatRecoveryHoldResponse(state: Exclude<ChatRecoveryRouteState, 'normal'>, headers?: HeadersInit) {
  const upgrade = state === 'upgrade_required';
  const code = upgrade ? 'CHAT_CLIENT_UPGRADE_REQUIRED' : 'CHAT_RECOVERY_HOLD';
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Content-Type', 'application/json');
  responseHeaders.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify({
    code, error: code, retryable: false,
    message: upgrade ? 'Update Betweener to access recovered Chat.' : 'Chat is temporarily unavailable during recovery.',
  }), { status: upgrade ? 426 : 503, headers: responseHeaders });
}

// Use canonical database metadata after authentication. Dispatch envelopes and
// app-version headers never select this security policy.
export function isChatNotification(eventType: unknown, data: Record<string, unknown>) {
  const chatType = (value: unknown) => typeof value === 'string'
    && /^(message|chat|private_message)(?:_|$)/.test(value);
  const peerSystemMessage = eventType === 'system_message' &&
    (typeof data.peer_user_id === 'string' && data.peer_user_id.length > 0 ||
      typeof data.event_type === 'string' && /^(request_(?:accepted|expired)|date_plan_)/.test(data.event_type));
  return chatType(eventType) || chatType(data.type) || typeof data.message_id === 'string' || peerSystemMessage;
}
