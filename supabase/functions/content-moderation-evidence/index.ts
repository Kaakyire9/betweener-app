// @ts-nocheck -- checked by the function-local Deno configuration.
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders } from '../_shared/cors.ts';
import { getSupabaseAdminKey } from '../_shared/supabase-admin-key.ts';
import { getSupabasePublicApiKey } from '../_shared/supabase-public-key.ts';
import { chatRecoveryHoldResponse, readChatRecoveryRouteDecision } from '../_shared/chat-recovery-route-gate.ts';
import { chatMaintenanceHoldResponse, createChatMaintenanceFence, isChatMaintenanceError } from '../_shared/chat-maintenance-route-gate.ts';
import { createChatMaintenanceStorage } from '../_shared/chat-maintenance-storage.ts';

const headers = { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers });
const isUuid = (value: unknown): value is string =>
  typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json({ code: 'METHOD_NOT_ALLOWED' }, 405);

  const authorization = request.headers.get('Authorization') ?? '';
  const bearer = authorization.match(/^Bearer\s+([^\s]+)$/i)?.[1];
  if (!bearer) return json({ code: 'AUTH_REQUIRED' }, 401);

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = getSupabasePublicApiKey();
  const serviceKey = getSupabaseAdminKey();
  if (!url || !anonKey || !serviceKey) return json({ code: 'EVIDENCE_UNAVAILABLE' }, 503);

  const authClient = createClient(url, anonKey, { auth: { persistSession: false } });
  const { data: authData, error: authError } = await authClient.auth.getUser(bearer);
  if (authError || !authData.user) return json({ code: 'AUTH_REQUIRED' }, 401);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const assertMaintenance = createChatMaintenanceFence(url, admin);
  const storage = createChatMaintenanceStorage(url, admin, assertMaintenance, 'content-moderation-evidence');
  const { data: adminRow } = await admin
    .from('internal_admins')
    .select('user_id')
    .eq('user_id', authData.user.id)
    .maybeSingle();
  if (!adminRow) return json({ code: 'ADMIN_REQUIRED' }, 403);

  const body = await request.json().catch(() => null) as { event_id?: unknown } | null;
  if (!isUuid(body?.event_id)) return json({ code: 'INVALID_EVENT_ID' }, 400);
  const eventId = body.event_id.toLowerCase();

  const atLookup = await readChatRecoveryRouteDecision(admin);
  const readEvidence = () => admin.rpc('rpc_service_chat_dr2a_moderation_evidence', {
    p_event_id: eventId,
    p_reviewer_user_id: authData.user.id,
  });
  const { data: event, error } = await readEvidence();
  if (error?.code === '42501' && error.message === 'CHILD_SAFETY_REVIEWER_REQUIRED') {
    return json({ code: 'CHILD_SAFETY_REVIEWER_REQUIRED' }, 403);
  }
  if (error) return json({ code: 'EVIDENCE_UNAVAILABLE' }, 503);
  if (!event || event.id !== eventId || typeof event.chat_evidence !== 'boolean') return json({ code: 'EVIDENCE_NOT_FOUND' }, 404);
  if (!event.storage_bucket || !event.storage_path) {
    return json({ code: 'EVIDENCE_NOT_AVAILABLE' }, 404);
  }
  if (!['chat-media', 'moderation-quarantine'].includes(event.storage_bucket)) {
    return json({ code: 'EVIDENCE_NOT_AVAILABLE' }, 404);
  }

  const chatEvidence = event.chat_evidence;
  const verifyChatGeneration = async () => {
    const current = await readChatRecoveryRouteDecision(admin);
    return atLookup.state === 'normal' && atLookup.generationId && atLookup.targetId &&
      current.state === 'normal' && current.generationId === atLookup.generationId && current.targetId === atLookup.targetId;
  };
  if (chatEvidence && !await verifyChatGeneration()) return chatRecoveryHoldResponse('hold', headers);

  let signed;
  let signedError;
  try {
    ({ data: signed, error: signedError } = await storage
      .from(event.storage_bucket)
      .createSignedUrl(event.storage_path, 300));
  } catch (storageError) {
    if (isChatMaintenanceError(storageError)) return chatMaintenanceHoldResponse(headers);
    throw storageError;
  }
  if (signedError || !signed?.signedUrl) return json({ code: 'EVIDENCE_NOT_AVAILABLE' }, 404);
  const { data: current, error: recheckError } = await readEvidence();
  if (recheckError || current?.id !== event.id || current?.content_type !== event.content_type ||
      current?.chat_evidence !== chatEvidence ||
      current?.storage_bucket !== event.storage_bucket || current?.storage_path !== event.storage_path) {
    return json({ code: 'EVIDENCE_NOT_AVAILABLE' }, 404);
  }
  if (chatEvidence && !await verifyChatGeneration()) return chatRecoveryHoldResponse('hold', headers);

  return json({
    ok: true,
    event_id: event.id,
    content_type: event.content_type,
    status: event.status,
    expires_in: 300,
    signed_url: signed.signedUrl,
  });
});
