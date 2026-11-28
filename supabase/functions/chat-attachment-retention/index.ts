// @ts-nocheck
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.110.7'
import { getSupabaseAdminKey } from '../_shared/supabase-admin-key.ts'
import { ChatWorkerRecoveryHold, chatRecoveryHoldResponse, createLegacyChatWorkerFence } from '../_shared/chat-recovery-route-gate.ts'
import { chatMaintenanceHoldResponse, createChatMaintenanceFence, isChatMaintenanceError } from '../_shared/chat-maintenance-route-gate.ts'
import { createChatMaintenanceStorage } from '../_shared/chat-maintenance-storage.ts'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
})

function validateCleanupClaims(rows: unknown): asserts rows is Array<{
  queue_id: number | string, claim_token: string, bucket_id: string, storage_path: string,
}> {
  if (!Array.isArray(rows)) throw new Error('invalid_cleanup_claim_response')
  for (const row of rows) {
    const validQueueId = (typeof row?.queue_id === 'number' && Number.isSafeInteger(row.queue_id) && row.queue_id > 0)
      || (typeof row?.queue_id === 'string' && /^[1-9][0-9]*$/.test(row.queue_id))
    if (!validQueueId || typeof row.claim_token !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.claim_token)
      || typeof row.bucket_id !== 'string' || !row.bucket_id.trim()
      || typeof row.storage_path !== 'string' || !row.storage_path.trim()) {
      throw new Error('invalid_cleanup_claim_response')
    }
  }
}

serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
  const expected = (Deno.env.get('CHAT_ATTACHMENT_RETENTION_SECRET') || '').trim()
  if (!expected) return json({ error: 'worker_not_configured' }, 503)
  if ((req.headers.get('x-cron-secret') || '').trim() !== expected) return json({ error: 'unauthorized' }, 401)
  const url = Deno.env.get('SUPABASE_URL') || ''
  const serviceKey = getSupabaseAdminKey()
  if (!url || !serviceKey) return json({ error: 'server_configuration_incomplete' }, 500)
  const service = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const assertRecovery = createLegacyChatWorkerFence(service)
  const assertMaintenance = createChatMaintenanceFence(url, service)
  const assertScope = async () => {
    await assertRecovery()
    await assertMaintenance()
  }
  const storage = createChatMaintenanceStorage(url, service, assertScope, 'chat-attachment-retention')
  try {
    await assertScope()
  } catch (error) {
    if (error instanceof ChatWorkerRecoveryHold) return chatRecoveryHoldResponse(error.state)
    if (isChatMaintenanceError(error)) return chatMaintenanceHoldResponse()
    throw error
  }
  const { data: run, error: runError } = await service
    .from('chat_attachment_retention_runs')
    .insert({ status: 'running' })
    .select('id')
    .single()
  if (runError || !run?.id) return json({ error: 'retention_observability_unavailable' }, 500)
  const failRun = async (error: unknown) => {
    await service.from('chat_attachment_retention_runs').update({
      status: 'failed',
      completed_at: new Date().toISOString(),
      error: String((error as { message?: unknown } | null)?.message || error || 'retention_worker_failed').slice(0, 500),
    }).eq('id', run.id)
  }
  try {
    await assertScope()
    const { data: abandonedData, error: abandonError } = await service.rpc(
      'rpc_abandon_stale_chat_attachment_finalizations',
      { p_limit: 250 },
    )
    if (abandonError) throw abandonError
    await assertScope()
    const { data: scheduledData, error: scheduleError } = await service.rpc('rpc_schedule_orphaned_chat_attachments', { p_limit: 250 })
    if (scheduleError) throw scheduleError
    await assertScope()
    const { data: rows, error } = await service.rpc('rpc_claim_chat_attachment_cleanup_fenced', { p_limit: 100 })
    if (error) throw error
    validateCleanupClaims(rows)
    await assertScope()
    const { data: staleModerationRows, error: staleModerationError } = await service.rpc(
      'rpc_service_list_stale_view_once_moderation_objects',
      { p_limit: 250 },
    )
    if (staleModerationError) throw staleModerationError
    await assertScope()
    const { data: expiredModerationReceipts, error: receiptPurgeError } = await service.rpc(
      'rpc_service_purge_expired_chat_image_moderation_receipts',
      { p_limit: 2000 },
    )
    if (receiptPurgeError) throw receiptPurgeError
    let moderationStagingDeleted = 0
    for (const row of staleModerationRows || []) {
      const storagePath = String(row.storage_path || '')
      if (!storagePath) continue
      await assertScope()
      const { error: removeError } = await storage
        .from('view-once-moderation')
        .remove([storagePath])
      if (!removeError) moderationStagingDeleted += 1
    }
    let deleted = 0
    let failed = 0
    let deadLetter = 0
    let unsettledClaims = 0
    for (const row of rows) {
      await assertScope()
      const { data: current, error: currentError } = await service.rpc('rpc_chat_attachment_cleanup_claim_is_current_fenced', {
        p_queue_id: row.queue_id,
        p_claim_token: row.claim_token,
      })
      if (currentError) throw currentError
      if (typeof current !== 'boolean') throw new Error('invalid_cleanup_claim_validation_response')
      if (!current) {
        failed += 1
        unsettledClaims += 1
        continue
      }
      // Storage removal is not atomic with this check. Paths must remain safe to
      // delete even if this worker's lease expires while the request is in flight.
      await assertScope()
      const { error: removeError } = await storage.from(row.bucket_id).remove([row.storage_path])
      await assertScope()
      if (removeError) {
        failed += 1
        const { data: failureStatus, error: failureError } = await service.rpc('rpc_fail_chat_attachment_cleanup_fenced', {
          p_queue_id: row.queue_id,
          p_claim_token: row.claim_token,
          p_error: String(removeError.message || 'delete_failed'),
        })
        if (failureError) throw failureError
        if (!['failed', 'dead_letter', 'stale'].includes(failureStatus)) throw new Error('invalid_cleanup_failure_response')
        if (failureStatus === 'dead_letter') deadLetter += 1
        if (failureStatus === 'stale') unsettledClaims += 1
        continue
      }
      const { data: completed, error: completionError } = await service.rpc('rpc_complete_chat_attachment_cleanup_fenced', {
        p_queue_id: row.queue_id,
        p_claim_token: row.claim_token,
      })
      if (completionError) throw completionError
      if (typeof completed !== 'boolean') throw new Error('invalid_cleanup_completion_response')
      if (completed) deleted += 1
      else {
        failed += 1
        unsettledClaims += 1
      }
    }
    await assertScope()
    const { error: runUpdateError } = await service.from('chat_attachment_retention_runs').update({
      status: 'succeeded', completed_at: new Date().toISOString(),
      scheduled_count: Number(scheduledData || 0), claimed_count: (rows || []).length,
      deleted_count: deleted, failed_count: failed, dead_letter_count: deadLetter,
      abandoned_finalization_count: Number(abandonedData || 0),
    }).eq('id', run.id)
    if (runUpdateError) throw runUpdateError
    return json({
      processed: (rows || []).length,
      deleted,
      failed,
      deadLetter,
      unsettledClaims,
      abandonedFinalizations: Number(abandonedData || 0),
      moderationStagingDeleted,
      expiredModerationReceipts: Number(expiredModerationReceipts || 0),
    })
  } catch (error) {
    if (error instanceof ChatWorkerRecoveryHold) return chatRecoveryHoldResponse(error.state)
    try {
      await assertScope()
    } catch (recoveryError) {
      if (recoveryError instanceof ChatWorkerRecoveryHold) return chatRecoveryHoldResponse(recoveryError.state)
      if (isChatMaintenanceError(recoveryError)) return chatMaintenanceHoldResponse()
      throw recoveryError
    }
    await failRun(error)
    return json({ error: 'retention_worker_failed' }, 500)
  }
})
