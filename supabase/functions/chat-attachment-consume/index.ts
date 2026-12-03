// @ts-nocheck
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.110.7'
import { corsHeaders } from '../_shared/cors.ts'
import { getSupabaseAdminKey } from '../_shared/supabase-admin-key.ts'
import { getSupabasePublicApiKey } from '../_shared/supabase-public-key.ts'
import { ChatWorkerRecoveryHold, chatRecoveryHoldResponse, createLegacyChatWorkerFence, readChatRecoveryRouteDecision } from '../_shared/chat-recovery-route-gate.ts'
import { chatMaintenanceHoldResponse, createChatMaintenanceFence, isChatMaintenanceError } from '../_shared/chat-maintenance-route-gate.ts'
import { createChatMaintenanceStorage } from '../_shared/chat-maintenance-storage.ts'
import { serveRecoveredChatMedia } from '../_shared/chat-recovered-media-handler.ts'

const json = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
})

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
  try {
    const url = Deno.env.get('SUPABASE_URL') || ''
    const anonKey = getSupabasePublicApiKey()
    const serviceKey = getSupabaseAdminKey()
    const authHeader = req.headers.get('Authorization') || ''
    if (!url || !anonKey || !serviceKey) return json(500, { error: 'server_configuration_incomplete' })
    const authClient = createClient(url, anonKey, { global: { headers: { Authorization: authHeader } } })
    const { data: { user }, error: authError } = await authClient.auth.getUser()
    if (authError || !user) return json(401, { error: 'unauthorized' })
    const body = await req.json()
    const { messageId, attemptId, mode: rawMode } = body
    const mode = rawMode === 'prepare' || rawMode === 'consume' ? 'consume' : rawMode
    if (!messageId) return json(400, { error: 'message_id_required' })
    const service = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
    const assertMaintenance = createChatMaintenanceFence(url, service)
    const storage = createChatMaintenanceStorage(url, service, assertMaintenance, 'chat-attachment-consume')

    if (mode === 'recovered-media') {
      await assertMaintenance()
      const response = await serveRecoveredChatMedia(body, {
        projectUrl: url,
        routeDecision: () => readChatRecoveryRouteDecision(service),
        async readGrant(scope) {
          // The authenticated client proves the owner and Auth session. A
          // service credential is used only to sign the resulting locator.
          const { data, error } = await authClient.rpc('rpc_chat_recovered_media', {
            p_generation_id: scope.generationId, p_target_id: scope.targetId,
            p_permit: scope.permit, p_message_id: scope.messageId, p_attachment_id: scope.attachmentId,
          })
          if (error) throw error
          return data
        },
        async sign(bucket, path, expiresIn) {
          await assertMaintenance()
          const { data, error } = await storage.from(bucket).createSignedUrl(path, expiresIn)
          return error ? null : data?.signedUrl ?? null
        },
      }, corsHeaders)
      await assertMaintenance()
      return response
    }
    const assertRecovery = createLegacyChatWorkerFence(service)
    const assertScope = async () => {
      await assertRecovery()
      await assertMaintenance()
    }
    await assertScope()
    console.log('[chat-attachment-consume] request', {
      userId: user.id,
      messageId,
      mode,
    })
    if (mode !== 'consume') return json(400, { error: 'invalid_consume_mode' })
    if (typeof attemptId !== 'string' || !UUID_PATTERN.test(attemptId)) {
      return json(400, { error: 'view_once_attempt_required' })
    }

    // The database writes the unique view receipt before a signed URL is
    // released. Only this exact persisted attempt may resume briefly after a
    // lost response or failed download; a second attempt remains denied.
    const { data, error } = await authClient.rpc('rpc_claim_view_once_attachment_v2', {
      p_message_id: messageId,
      p_attempt_id: attemptId,
    })
    if (error) {
      if (isChatMaintenanceError(error)) return chatMaintenanceHoldResponse(corsHeaders)
      console.log('[chat-attachment-consume] prepare-rpc-error', {
        userId: user.id,
        messageId,
        code: error.code ?? null,
        message: error.message || 'view_once_unavailable',
      })
      return json(409, { error: error.message || 'view_once_unavailable' })
    }
    const row = Array.isArray(data) ? data[0] : data
    if (!row?.attachment_id || !row?.bucket_id || !row?.storage_path) {
      console.log('[chat-attachment-consume] prepare-rpc-empty', {
        userId: user.id,
        messageId,
      })
      return json(404, { error: 'view_once_unavailable' })
    }

    await assertScope()
    const { data: signed, error: signedError } = await storage
      .from(row.bucket_id)
      .createSignedUrl(row.storage_path, 30)
    if (signedError || !signed?.signedUrl) {
      console.log('[chat-attachment-consume] signed-url-error', {
        userId: user.id,
        messageId,
        attachmentId: row.attachment_id,
        message: signedError?.message ?? 'view_once_object_unavailable',
      })
      return json(410, { error: 'view_once_object_unavailable' })
    }

    await assertScope()
    console.log('[chat-attachment-consume] prepare-success', {
      userId: user.id,
      messageId,
      attachmentId: row.attachment_id,
      hasSenderPublicKey: Boolean(row.sender_public_key),
      mimeType: row.mime_type,
      byteSize: row.byte_size,
    })
    return json(200, {
      attachmentId: row.attachment_id,
      signedUrl: signed.signedUrl,
      attachmentType: row.attachment_type,
      mimeType: row.mime_type,
      byteSize: row.byte_size,
      encryptedKeyReceiver: row.encrypted_key_receiver,
      encryptedKeyNonce: row.encrypted_key_nonce,
      encryptedMediaNonce: row.encrypted_media_nonce,
      encryptedMediaAlg: row.encrypted_media_alg,
      senderPublicKey: row.sender_public_key,
      resumeUntil: row.resume_until,
    })
  } catch (error) {
    if (error instanceof ChatWorkerRecoveryHold) return chatRecoveryHoldResponse(error.state, corsHeaders)
    if (isChatMaintenanceError(error)) return chatMaintenanceHoldResponse(corsHeaders)
    console.error('chat attachment consume failed', error)
    return json(500, { error: 'view_once_consume_failed' })
  }
})
