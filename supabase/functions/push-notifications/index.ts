// @ts-nocheck
// Server-only Edge Function: deliver canonical push-notification outbox events.
// @deno-types="https://esm.sh/@supabase/functions-js/src/edge-runtime.d.ts"

// eslint-disable-next-line import/no-unresolved -- resolved by the Supabase Deno runtime.
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
// eslint-disable-next-line import/no-unresolved -- resolved by the Supabase Deno runtime.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.110.7'
import { getSupabaseAdminKey } from '../_shared/supabase-admin-key.ts'
import {
  parsePushWebhookBody,
  PUSH_WEBHOOK_MAX_BODY_BYTES,
  PUSH_WEBHOOK_REPLAY_WINDOW_SECONDS,
  type PushWebhookKey,
  verifyPushWebhookRequest,
} from '../_shared/push-webhook-security.ts'
import {
  evaluatePushTokenCompatibility,
  INCOMPATIBLE_APP_VERSION_SUPPRESSION_REASON,
  resolveLiveRoutingMinimumAppVersion,
  selectCompatiblePushTokensForDelivery,
} from '../_shared/push-notification-compatibility.ts'
import {
  evaluatePushTokenProvenance,
  type PushEnvironmentConfig,
} from '../_shared/push-environment-provenance.ts'
import { connectPushDeliveryOptions } from '../_shared/connect-push-contract.ts'
import {
  ChatWorkerRecoveryHold,
  createLegacyChatWorkerFence,
  isChatNotification,
} from '../_shared/chat-recovery-route-gate.ts'

type PushNotificationEventClaim = {
  claimStatus: 'claimed' | 'duplicate' | 'expired' | 'rate_limited' | 'not_authorized'
  eventId?: string
  deliveryKind?: 'unicast' | 'live_campaign'
  recipientUserId?: string
  campaignId?: string
  eventType?: string
  title?: string
  body?: string
  data?: Record<string, unknown>
}

type LiveNotificationCampaign = {
  id: string
  sessionId: string
  kind:
    | 'starting_soon'
    | 'host_backstage_available'
    | 'host_starts_soon'
    | 'host_due'
    | 'host_guests_waiting'
    | 'attendee_starting_soon'
    | 'attendee_delayed'
    | 'live_now'
    | 'missed'
  title: string
  body: string
  data: Record<string, unknown>
  attemptCount: number
}

type ExpoMessageCandidate = {
  tokenId: string
  message: Record<string, unknown>
}

type PushTokenRow = {
  id: string
  user_id?: string
  token: string
  app_version?: string | null
  app_environment?: string | null
  application_id?: string | null
  expo_project_id?: string | null
  installation_id?: string | null
  provenance_status?: string | null
  quarantined_at?: string | null
}

const LIVE_NOTIFICATIONS_MIN_APP_VERSION = resolveLiveRoutingMinimumAppVersion(
  Deno.env.get('LIVE_NOTIFICATIONS_MIN_APP_VERSION'),
)
const MAX_TOKENS_PER_RECIPIENT = 10
const MAX_CAMPAIGN_RECIPIENTS = 10_000
const MAX_CAMPAIGN_TOKENS = 20_000
const CAMPAIGN_PAGE_SIZE = 500
const EXPO_BATCH_SIZE = 100
const EXPO_BATCH_CONCURRENCY = 3
const MINIMUM_SIGNING_SECRET_LENGTH = 43
const STAGING_SUPABASE_URL = 'https://xsgzxadwuxuziubglvps.supabase.co'
const STAGING_APPLICATION_ID = 'com.aduboffour.betweener.staging'
const STAGING_EXPO_PROJECT_ID = '7f38a835-2da7-419b-a20b-e1a12e021547'
const STAGING_PILOT_TIMEOUT_MS = 10_000
const STAGING_PILOT_TICKET_PATTERN = /^[A-Za-z0-9_-]{8,128}$/
const STAGING_PILOT_RECEIPT_ERRORS = new Set([
  'DeviceNotRegistered',
  'InvalidCredentials',
  'MessageRateExceeded',
  'MessageTooBig',
  'MismatchSenderId',
])

const getPushDeliveryMode = () =>
  (Deno.env.get('PUSH_DELIVERY_MODE') || '').trim().toLowerCase()

const loadPushEnvironmentConfig = (): PushEnvironmentConfig | null => {
  const appEnvironment = (Deno.env.get('PUSH_APP_ENVIRONMENT') || '').trim().toLowerCase()
  const applicationId = (Deno.env.get('PUSH_APPLICATION_ID') || '').trim()
  const expoProjectId = (Deno.env.get('PUSH_EXPO_PROJECT_ID') || '').trim().toLowerCase()
  if (
    !['staging', 'production'].includes(appEnvironment)
    || !/^com\.aduboffour\.betweener(?:\.staging)?$/.test(applicationId)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(expoProjectId)
  ) return null
  const expectedApplicationId = appEnvironment === 'staging'
    ? 'com.aduboffour.betweener.staging'
    : 'com.aduboffour.betweener'
  return applicationId === expectedApplicationId
    ? { appEnvironment, applicationId, expoProjectId }
    : null
}

const recordProvenanceRejection = (
  rejectionCounts: Map<string, number>,
  reason: string | null,
) => {
  const key = reason || 'PUSH_ENVIRONMENT_PROVENANCE_MISSING'
  rejectionCounts.set(key, (rejectionCounts.get(key) || 0) + 1)
}

const logProvenanceRejections = (
  context: Record<string, unknown>,
  rejectionCounts: Map<string, number>,
) => {
  if (rejectionCounts.size === 0) return
  console.warn('push-notifications destinations denied', {
    event: 'push_environment_provenance_denied',
    ...context,
    rejection_counts: Object.fromEntries(rejectionCounts),
  })
}

const jsonResponse = (status: number, payload: Record<string, unknown>, extraHeaders = {}) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  })

const asString = (value: unknown): string | null =>
  typeof value === 'string' ? value : null

const getRichImageUrl = (data?: Record<string, unknown>): string | null => {
  if (!data) return null
  const avatar = asString(data.avatar_url) || asString(data.avatarUrl)
  if (avatar && /^https?:\/\//i.test(avatar)) return avatar
  return null
}

const countAcceptedExpoTickets = (result: unknown): number => {
  const data = (result as any)?.data
  if (Array.isArray(data)) return data.filter((ticket) => ticket?.status === 'ok').length
  return data && typeof data === 'object' && data.status === 'ok' ? 1 : 0
}

const getAcceptedExpoTicketIds = (result: unknown): string[] => {
  const data = (result as any)?.data
  const tickets = Array.isArray(data) ? data : data ? [data] : []
  return tickets
    .filter((ticket) => ticket?.status === 'ok'
      && typeof ticket.id === 'string'
      && STAGING_PILOT_TICKET_PATTERN.test(ticket.id))
    .map((ticket) => ticket.id)
}

const getCompatibilityAwareDeliveryOutcome = (
  reservedTokenCount: number,
  consideredTokenCount: number,
  compatibleTokenCount: number,
  suppressedIncompatibleCount: number,
): string => {
  if (reservedTokenCount > 0) {
    return suppressedIncompatibleCount > 0
      ? 'delivered_with_incompatible_tokens_suppressed'
      : 'delivered'
  }
  if (
    consideredTokenCount > 0
    && compatibleTokenCount === 0
    && suppressedIncompatibleCount > 0
  ) {
    return 'incompatible_app_version_suppressed'
  }
  return 'no_tokens_or_already_reserved'
}

const loadSigningKeys = (): PushWebhookKey[] => {
  const current = {
    keyId: (Deno.env.get('PUSH_HMAC_CURRENT_KEY_ID') || '').trim(),
    secret: (Deno.env.get('PUSH_HMAC_CURRENT_SECRET') || '').trim(),
  }
  const keys = current.keyId && current.secret.length >= MINIMUM_SIGNING_SECRET_LENGTH
    ? [current]
    : []

  const previous = {
    keyId: (Deno.env.get('PUSH_HMAC_PREVIOUS_KEY_ID') || '').trim(),
    secret: (Deno.env.get('PUSH_HMAC_PREVIOUS_SECRET') || '').trim(),
  }
  const previousValidUntil = Number(Deno.env.get('PUSH_HMAC_PREVIOUS_VALID_UNTIL') || '0')
  if (
    previous.keyId
    && previous.secret.length >= MINIMUM_SIGNING_SECRET_LENGTH
    && Number.isSafeInteger(previousValidUntil)
    && previousValidUntil >= Math.floor(Date.now() / 1000)
  ) {
    keys.push(previous)
  }
  return keys
}

const readRequestBody = async (request: Request): Promise<string> => {
  const declaredLength = Number(request.headers.get('content-length') || '0')
  if (Number.isFinite(declaredLength) && declaredLength > PUSH_WEBHOOK_MAX_BODY_BYTES) {
    throw new Error('body_too_large')
  }
  if (!request.body) return ''

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let byteLength = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    byteLength += value.byteLength
    if (byteLength > PUSH_WEBHOOK_MAX_BODY_BYTES) {
      await reader.cancel('body_too_large')
      throw new Error('body_too_large')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(byteLength)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

const getUserBadgeCount = async (
  service: ReturnType<typeof createClient>,
  userId: string,
  includeChatUnread: boolean,
): Promise<number> => {
  const unreadChatSenders = new Set<string>()
  if (includeChatUnread) {
    const unreadMessages = await service
      .from('messages')
      .select('sender_id')
      .eq('receiver_id', userId)
      .eq('is_read', false)
      .limit(500)
    if (!unreadMessages.error && Array.isArray(unreadMessages.data)) {
      unreadMessages.data.forEach((row) => {
        if (typeof row?.sender_id === 'string') unreadChatSenders.add(row.sender_id)
      })
    }
  }

  const pendingIntents = await service
    .from('intent_requests')
    .select('id', { count: 'exact', head: true })
    .eq('recipient_id', userId)
    .eq('status', 'pending')
    .gt('expires_at', new Date().toISOString())

  return Math.max(0, unreadChatSenders.size + (pendingIntents.count ?? 0))
}

const postExpoMessages = (
  messages: Record<string, unknown>[],
  pilotAccessToken?: string,
) => fetch('https://exp.host/--/api/v2/push/send', {
  method: 'POST',
  headers: pilotAccessToken
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${pilotAccessToken}` }
    : { 'Content-Type': 'application/json' },
  body: JSON.stringify(messages),
  ...(pilotAccessToken && {
    redirect: 'error',
    signal: AbortSignal.timeout(STAGING_PILOT_TIMEOUT_MS),
  }),
})

const postExpoReceipts = (
  ticketIds: string[],
  pilotAccessToken: string,
) => fetch('https://exp.host/--/api/v2/push/getReceipts', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${pilotAccessToken}`,
  },
  body: JSON.stringify({ ids: ticketIds }),
  redirect: 'error',
  signal: AbortSignal.timeout(STAGING_PILOT_TIMEOUT_MS),
})

const sendStagingPilotEvent = async (
  service: ReturnType<typeof createClient>,
  eventId: string,
  accessToken: string,
): Promise<'suppressed' | 'accepted' | 'rejected' | 'indeterminate'> => {
  try {
    const args = { p_event_id: eventId }
    const { data: reserved, error: reserveError } = await service.rpc(
      'rpc_service_reserve_chat_staging_push_v1', args,
    )
    if (reserveError) return 'indeterminate'
    if (reserved !== true) return 'suppressed'

    // This transaction rechecks the binding and consumes the one-time handoff.
    const { data: token, error: takeError } = await service.rpc(
      'rpc_service_take_chat_staging_push_v1', args,
    )
    if (takeError) return 'indeterminate'
    if (typeof token !== 'string' || !/^(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$/.test(token)) {
      return 'suppressed'
    }

    // The worker makes one attempt. A lost response still consumes the reservation.
    const response = await postExpoMessages([{
      to: token,
      title: 'Betweener Staging',
      body: 'Notification delivery test',
      ttl: 60,
      priority: 'high',
    }], accessToken)
    if (!response.ok) return response.status >= 500 ? 'indeterminate' : 'rejected'
    const { data: tickets } = await response.json()
    if (!Array.isArray(tickets) || tickets.length !== 1) return 'indeterminate'
    const [ticket] = tickets
    if (ticket?.status === 'error') return 'rejected'
    if (ticket?.status !== 'ok'
      || typeof ticket.id !== 'string'
      || !STAGING_PILOT_TICKET_PATTERN.test(ticket.id)) return 'indeterminate'
    const { data: recorded, error: recordError } = await service.rpc(
      'rpc_service_record_chat_staging_push_ticket_v1',
      { p_event_id: eventId, p_ticket_id: ticket.id },
    )
    return !recordError && recorded === true ? 'accepted' : 'indeterminate'
  } catch {
    return 'indeterminate'
  }
}

type StagingPilotReceiptOutcome = {
  status: 'suppressed' | 'pending' | 'provider_accepted' | 'rejected' | 'indeterminate'
  errorCode?: string
}

const inspectStagingPilotReceipt = async (
  service: ReturnType<typeof createClient>,
  eventId: string,
  accessToken: string,
): Promise<StagingPilotReceiptOutcome> => {
  try {
    const { data: ticketId, error: ticketError } = await service.rpc(
      'rpc_service_get_chat_staging_push_ticket_v1',
      { p_event_id: eventId },
    )
    if (ticketError) return { status: 'indeterminate' }
    if (typeof ticketId !== 'string' || !STAGING_PILOT_TICKET_PATTERN.test(ticketId)) {
      return { status: 'suppressed' }
    }

    const response = await postExpoReceipts([ticketId], accessToken)
    if (!response.ok) return { status: 'indeterminate' }
    const result = await response.json()
    const receipt = result?.data?.[ticketId]
    let outcome: StagingPilotReceiptOutcome
    if (!receipt) {
      outcome = { status: 'pending' }
    } else if (receipt.status === 'ok') {
      outcome = { status: 'provider_accepted' }
    } else if (receipt.status === 'error') {
      const rawError = typeof receipt?.details?.error === 'string'
        ? receipt.details.error
        : 'UnknownProviderError'
      outcome = {
        status: 'rejected',
        errorCode: STAGING_PILOT_RECEIPT_ERRORS.has(rawError)
          ? rawError
          : 'UnknownProviderError',
      }
    } else {
      outcome = { status: 'indeterminate' }
    }

    const { data: recorded, error: recordError } = await service.rpc(
      'rpc_service_record_chat_staging_push_receipt_v1',
      {
        p_event_id: eventId,
        p_status: outcome.status,
        p_error_code: outcome.errorCode || null,
      },
    )
    return !recordError && recorded === true ? outcome : { status: 'indeterminate' }
  } catch {
    return { status: 'indeterminate' }
  }
}

const sendExpoBatches = async (
  service: ReturnType<typeof createClient>,
  eventId: string,
  candidates: ExpoMessageCandidate[],
  beforeTransport?: (messages: Record<string, unknown>[]) => Promise<void>,
  accessToken?: string,
): Promise<{ acceptedTicketIds: string[]; acceptedTickets: number; reservedTokens: number }> => {
  const batches: ExpoMessageCandidate[][] = []
  for (let index = 0; index < candidates.length; index += EXPO_BATCH_SIZE) {
    batches.push(candidates.slice(index, index + EXPO_BATCH_SIZE))
  }

  let acceptedTickets = 0
  const acceptedTicketIds: string[] = []
  let reservedTokens = 0
  for (let index = 0; index < batches.length; index += EXPO_BATCH_CONCURRENCY) {
    const results = await Promise.all(
      batches.slice(index, index + EXPO_BATCH_CONCURRENCY).map(async (batch) => {
        const { data: reservedRows, error: reservationError } = await service.rpc(
          'rpc_service_reserve_push_notification_deliveries_v1',
          {
            p_event_id: eventId,
            p_token_ids: batch.map((candidate) => candidate.tokenId),
          },
        )
        if (reservationError) {
          throw new Error(`delivery_reservation_failed:${reservationError.code || 'unknown'}`)
        }
        const reservedIds = new Set((reservedRows || []).map((row) => row.reserved_token_id))
        const messages = batch
          .filter((candidate) => reservedIds.has(candidate.tokenId))
          .map((candidate) => candidate.message)
        if (messages.length === 0) {
          return { acceptedTicketIds: [], acceptedTickets: 0, reservedTokens: 0 }
        }
        if (beforeTransport) await beforeTransport(messages)

        const response = await postExpoMessages(messages, accessToken)
        if (!response.ok) throw new Error(`expo_http_${response.status}`)
        const result = await response.json()
        return {
          acceptedTicketIds: getAcceptedExpoTicketIds(result),
          acceptedTickets: countAcceptedExpoTickets(result),
          reservedTokens: messages.length,
        }
      }),
    )
    acceptedTicketIds.push(...results.flatMap((result) => result.acceptedTicketIds))
    acceptedTickets += results.reduce((total, result) => total + result.acceptedTickets, 0)
    reservedTokens += results.reduce((total, result) => total + result.reservedTokens, 0)
  }
  return { acceptedTicketIds, acceptedTickets, reservedTokens }
}

const sendLiveNotificationCampaign = async (
  service: ReturnType<typeof createClient>,
  campaignId: string,
  eventId: string,
  pushEnvironment: PushEnvironmentConfig,
) => {
  const { data: claimed, error: claimError } = await service.rpc(
    'rpc_service_claim_live_notification_campaign_v1',
    { p_campaign_id: campaignId },
  )
  if (claimError) throw new Error(`campaign_claim_failed:${claimError.code || 'unknown'}`)
  if (!claimed) {
    return {
      skipped: true,
      recipients: 0,
      acceptedTickets: 0,
      suppressedIncompatibleTokens: 0,
      suppressedProvenanceTokens: 0,
    }
  }

  const campaign = claimed as LiveNotificationCampaign
  const countResult = await service
    .from('live_notification_campaign_recipients')
    .select('recipient_user_id', { count: 'exact', head: true })
    .eq('campaign_id', campaign.id)
  if (countResult.error) throw new Error(`campaign_recipient_count_failed:${countResult.error.code || 'unknown'}`)
  if ((countResult.count ?? 0) > MAX_CAMPAIGN_RECIPIENTS) {
    console.warn('push-notifications anomalous campaign volume rejected', {
      event: 'campaign_volume_rejected',
      campaign_id: campaign.id,
      recipient_count: countResult.count,
      limit: MAX_CAMPAIGN_RECIPIENTS,
    })
    throw new Error('campaign_recipient_limit_exceeded')
  }

  let lastTokenId: string | null = null
  const recipientUserIds = new Set<string>()
  let acceptedTickets = 0
  let scannedTokens = 0
  let suppressedIncompatibleTokens = 0
  let suppressedProvenanceTokens = 0
  const provenanceRejections = new Map<string, number>()
  const notificationType = typeof campaign.data?.type === 'string'
    ? campaign.data.type
    : campaign.kind === 'live_now' ? 'live_now' : 'live_starting_soon'

  try {
    while (true) {
      const { data: tokenRows, error: tokenError } = await service.rpc(
        'rpc_service_list_live_campaign_tokens_v1',
        {
          p_campaign_id: campaign.id,
          p_after_token_id: lastTokenId,
          p_limit: CAMPAIGN_PAGE_SIZE,
        },
      )
      if (tokenError) throw new Error(`campaign_tokens_failed:${tokenError.code || 'unknown'}`)
      if (!tokenRows?.length) break
      scannedTokens += tokenRows.length
      if (scannedTokens > MAX_CAMPAIGN_TOKENS) throw new Error('campaign_token_limit_exceeded')

      const userIds = [...new Set(tokenRows.map((row) => row.user_id).filter(Boolean))]
      const { data: preferenceRows, error: preferenceError } = await service
        .from('notification_prefs')
        .select('user_id,push_enabled,live_reminders,live_started')
        .in('user_id', userIds)
      if (preferenceError) throw new Error(`campaign_preferences_failed:${preferenceError.code || 'unknown'}`)

      const preferences = new Map((preferenceRows || []).map((row) => [row.user_id, row]))
      const seenTokens = new Set<string>()
      const messages = tokenRows.flatMap((row) => {
        const provenance = evaluatePushTokenProvenance(row, pushEnvironment)
        if (!provenance.allowed) {
          suppressedProvenanceTokens += 1
          recordProvenanceRejection(provenanceRejections, provenance.reason)
          return []
        }
        const token = String(row.token || '').trim()
        if (!token || seenTokens.has(token)) return []
        seenTokens.add(token)
        const compatibility = evaluatePushTokenCompatibility(
          notificationType,
          row.app_version,
          LIVE_NOTIFICATIONS_MIN_APP_VERSION,
        )
        if (!compatibility.compatible) {
          suppressedIncompatibleTokens += 1
          return []
        }
        const preference = preferences.get(row.user_id)
        if (preference?.push_enabled === false) return []
        const allowed = campaign.kind === 'live_now'
          ? preference?.live_started !== false
          : preference?.live_reminders !== false
        if (!allowed) return []
        recipientUserIds.add(row.user_id)
        return [{
          tokenId: row.id,
          message: {
            to: token,
            sound: 'default',
            title: campaign.title,
            body: campaign.body,
            channelId: 'default',
            categoryId: `bt_live_${campaign.kind}`,
            data: campaign.data || {},
          },
        }]
      })

      const delivery = await sendExpoBatches(service, eventId, messages)
      acceptedTickets += delivery.acceptedTickets
      lastTokenId = tokenRows[tokenRows.length - 1].id
      if (tokenRows.length < CAMPAIGN_PAGE_SIZE) break
    }

    if (suppressedIncompatibleTokens > 0) {
      console.info('push-notifications incompatible tokens suppressed', {
        event: 'notification_tokens_suppressed',
        reason: INCOMPATIBLE_APP_VERSION_SUPPRESSION_REASON,
        notification_type: notificationType,
        suppressed_token_count: suppressedIncompatibleTokens,
        minimum_app_version: LIVE_NOTIFICATIONS_MIN_APP_VERSION,
      })
    }
    logProvenanceRejections({ campaign_id: campaign.id }, provenanceRejections)

    const { error: completeError } = await service.rpc(
      'rpc_service_complete_live_notification_campaign_v1',
      {
        p_campaign_id: campaign.id,
        p_succeeded: true,
        p_recipient_count: recipientUserIds.size,
        p_accepted_ticket_count: acceptedTickets,
        p_failure_reason: null,
      },
    )
    if (completeError) throw new Error(`campaign_complete_failed:${completeError.code || 'unknown'}`)
    console.log('push-notifications campaign delivered', {
      event: 'campaign_delivered',
      campaign_id: campaign.id,
      scanned_tokens: scannedTokens,
      recipients: recipientUserIds.size,
      accepted_tickets: acceptedTickets,
    })
    return {
      skipped: false,
      recipients: recipientUserIds.size,
      acceptedTickets,
      suppressedIncompatibleTokens,
      suppressedProvenanceTokens,
    }
  } catch (error) {
    await service.rpc('rpc_service_complete_live_notification_campaign_v1', {
      p_campaign_id: campaign.id,
      p_succeeded: false,
      p_recipient_count: recipientUserIds.size,
      p_accepted_ticket_count: acceptedTickets,
      p_failure_reason: String((error as Error)?.message || 'campaign_delivery_failed'),
    })
    throw error
  }
}

serve(async (request) => {
  if (request.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' }, { Allow: 'POST' })
  }

  const pushDeliveryMode = getPushDeliveryMode()
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim()
  const isStagingProject = supabaseUrl.replace(/\/$/, '') === STAGING_SUPABASE_URL
  const isStagingEnvironment = (Deno.env.get('PUSH_APP_ENVIRONMENT') || '')
    .trim().toLowerCase() === 'staging'
  const isStagingPilot = pushDeliveryMode === 'staging_pilot'
  const isStagingReceiptInspection = pushDeliveryMode === 'staging_pilot_receipt'
  const isStagingChatPilot = pushDeliveryMode === 'staging_chat_pilot'
  const isStagingEnabled = pushDeliveryMode === 'staging_enabled'
  const isStagingPilotOperation = isStagingPilot
    || isStagingReceiptInspection
    || isStagingChatPilot
  const isStagingDeliveryOperation = isStagingPilotOperation || isStagingEnabled
  if (!isStagingDeliveryOperation
    && (pushDeliveryMode !== 'enabled' || isStagingProject || isStagingEnvironment)) {
    console.error('push-notifications delivery unavailable', {
      event: 'push_delivery_disabled',
    })
    return jsonResponse(503, { error: 'Service unavailable' })
  }

  const pushEnvironment = loadPushEnvironmentConfig()
  const stagingAccessToken = isStagingDeliveryOperation
    ? (Deno.env.get('STAGING_EXPO_PUSH_ACCESS_TOKEN') || '').trim()
    : ''
  if (!pushEnvironment || (isStagingDeliveryOperation && (
    !isStagingProject || !isStagingEnvironment
    || pushEnvironment.applicationId !== STAGING_APPLICATION_ID
    || pushEnvironment.expoProjectId !== STAGING_EXPO_PROJECT_ID
    || !stagingAccessToken
  ))) {
    console.error('push-notifications environment configuration unavailable', {
      event: 'push_environment_configuration_unavailable',
    })
    return jsonResponse(503, { error: 'Service unavailable' })
  }

  let rawBody = ''
  try {
    rawBody = await readRequestBody(request)
  } catch (error) {
    const reason = (error as Error)?.message === 'body_too_large'
      ? 'body_too_large'
      : 'invalid_body_encoding'
    console.warn('push-notifications request rejected', {
      event: 'authentication_failure',
      reason,
    })
    return jsonResponse(reason === 'body_too_large' ? 413 : 400, { error: 'Request rejected' })
  }

  const signingKeys = loadSigningKeys()
  if (signingKeys.length === 0) {
    console.error('push-notifications signing configuration unavailable', {
      event: 'signing_configuration_unavailable',
    })
    return jsonResponse(503, { error: 'Service unavailable' })
  }

  const verification = await verifyPushWebhookRequest({
    contentType: request.headers.get('content-type'),
    keyId: request.headers.get('x-betweener-key-id'),
    signature: request.headers.get('x-betweener-signature'),
    timestamp: request.headers.get('x-betweener-timestamp'),
    rawBody,
    keys: signingKeys,
    replayWindowSeconds: PUSH_WEBHOOK_REPLAY_WINDOW_SECONDS,
  })
  if (!verification.ok) {
    console.warn('push-notifications request rejected', {
      event: 'authentication_failure',
      reason: verification.reason,
      body_bytes: new TextEncoder().encode(rawBody).byteLength,
    })
    return jsonResponse(verification.reason === 'body_too_large' ? 413 : 401, {
      error: 'Unauthorized',
    })
  }

  const payload = parsePushWebhookBody(rawBody)
  if (!payload) {
    console.warn('push-notifications malformed envelope rejected', {
      event: 'malformed_request',
      key_id: verification.keyId,
      body_bytes: new TextEncoder().encode(rawBody).byteLength,
    })
    return jsonResponse(400, { error: 'Malformed request' })
  }

  const supabaseServiceKey = getSupabaseAdminKey()
  if (!supabaseUrl || !supabaseServiceKey) {
    console.error('push-notifications database configuration unavailable', {
      event: 'database_configuration_unavailable',
    })
    return jsonResponse(503, { error: 'Service unavailable' })
  }

  const service = createClient(supabaseUrl, supabaseServiceKey)
  if (isStagingReceiptInspection) {
    if (payload.operation !== 'receipt') {
      return jsonResponse(400, { error: 'Malformed request' })
    }
    const outcome = await inspectStagingPilotReceipt(
      service,
      payload.event_id,
      stagingAccessToken,
    )
    console.info('push-notifications staging pilot receipt', {
      event: 'staging_push_pilot_receipt_outcome',
      event_id: payload.event_id,
      status: outcome.status,
      error_code: outcome.errorCode || null,
    })
    return jsonResponse(200, outcome)
  }
  if (isStagingPilot) {
    if (payload.operation) {
      return jsonResponse(400, { error: 'Malformed request' })
    }
    const status = await sendStagingPilotEvent(service, payload.event_id, stagingAccessToken)
    console.info('push-notifications staging pilot', {
      event: 'staging_push_pilot_outcome',
      event_id: payload.event_id,
      status,
    })
    return jsonResponse(200, { status })
  }

  if (payload.operation) {
    return jsonResponse(400, { error: 'Malformed request' })
  }

  if (isStagingChatPilot) {
    const { data: approved, error: approvalError } = await service.rpc(
      'rpc_service_validate_chat_staging_canonical_push_v1',
      { p_event_id: payload.event_id },
    )
    if (approvalError || approved !== true) {
      return jsonResponse(409, { error: 'Event unavailable' })
    }
  }
  if (isStagingEnabled) {
    const { data: allowed, error: validationError } = await service.rpc(
      'rpc_service_validate_chat_staging_delivery_v1',
      { p_event_id: payload.event_id },
    )
    if (validationError || allowed !== true) {
      return jsonResponse(409, { error: 'Event unavailable' })
    }
  }

  const { data: claimData, error: claimError } = await service.rpc(
    'rpc_service_claim_push_notification_event_v1',
    { p_event_id: payload.event_id },
  )
  if (claimError) {
    console.warn('push-notifications event claim rejected', {
      event: 'event_claim_failed',
      event_id: payload.event_id,
      error_code: claimError.code || null,
    })
    return jsonResponse(claimError.code === 'P0002' ? 404 : 500, { error: 'Event unavailable' })
  }

  const claim = claimData as PushNotificationEventClaim
  if (claim?.claimStatus !== 'claimed') {
    const rateLimited = claim?.claimStatus === 'rate_limited'
    console.warn('push-notifications event rejected', {
      event: rateLimited ? 'notification_volume_anomaly' : 'duplicate_or_replay',
      event_id: payload.event_id,
      claim_status: claim?.claimStatus || 'unavailable',
    })
    return jsonResponse(rateLimited ? 429 : 409, {
      error: rateLimited ? 'Rate limit exceeded' : 'Event already handled',
    })
  }

  const completeEvent = async (
    succeeded: boolean,
    recipientCount: number,
    acceptedTicketCount: number,
    outcome: string,
  ) => {
    const result = await service.rpc('rpc_service_complete_push_notification_event_v1', {
      p_event_id: payload.event_id,
      p_succeeded: succeeded,
      p_recipient_count: recipientCount,
      p_accepted_ticket_count: acceptedTicketCount,
      p_outcome: outcome,
    })
    if (result.error || result.data !== true) {
      throw new Error(`event_completion_failed:${result.error?.code || 'not_updated'}`)
    }
  }

  let assertClaimedChatScope: (() => Promise<void>) | undefined
  const recoveryHold = () => jsonResponse(503, { code: 'CHAT_RECOVERY_HOLD', error: 'Event unavailable' })
  try {
    if (claim.deliveryKind === 'live_campaign' && claim.campaignId) {
      const result = await sendLiveNotificationCampaign(
        service,
        claim.campaignId,
        payload.event_id,
        pushEnvironment,
      )
      let campaignOutcome = 'delivered'
      if (result.skipped) campaignOutcome = 'superseded'
      else if (result.suppressedProvenanceTokens > 0 && result.acceptedTickets === 0) {
        campaignOutcome = 'push_environment_provenance_suppressed'
      }
      else if (result.suppressedIncompatibleTokens > 0) {
        campaignOutcome = result.acceptedTickets === 0
          ? 'incompatible_app_version_suppressed'
          : 'delivered_with_incompatible_tokens_suppressed'
      }
      await completeEvent(
        true,
        result.recipients,
        result.acceptedTickets,
        campaignOutcome,
      )
      return jsonResponse(200, { ok: true, ...result })
    }

    if (
      claim.deliveryKind !== 'unicast'
      || !claim.recipientUserId
      || !claim.title
      || !claim.body
    ) {
      throw new Error('invalid_canonical_event')
    }

    const data = { ...(claim.data || {}) }
    const type = claim.eventType || asString(data.type) || 'system_message'
    const isChat = isChatNotification(type, data)
    if ((isStagingChatPilot || isStagingEnabled) && (type !== 'message' || !isChat)) {
      throw new Error(isStagingChatPilot
        ? 'invalid_staging_chat_pilot_event'
        : 'invalid_staging_chat_event')
    }
    const assertChatScope = createLegacyChatWorkerFence(service)
    if (isChat) assertClaimedChatScope = assertChatScope
    let includeChatUnread = false
    try {
      await assertChatScope()
      includeChatUnread = true
    } catch (error) {
      if (isChat || !(error instanceof ChatWorkerRecoveryHold)) throw error
    }
    const connectOptions = type.startsWith('connect_') ? connectPushDeliveryOptions(data, {
      enabled: Deno.env.get('CONNECT_NOTIFICATIONS_ENABLED') === 'true',
      environment: pushEnvironment.appEnvironment, applicationId: pushEnvironment.applicationId,
    }) : null
    if (type.startsWith('connect_') && (!connectOptions || connectOptions.data.recipient_user_id !== claim.recipientUserId)) {
      await completeEvent(true, 0, 0, 'connect_delivery_disabled_or_invalid')
      return jsonResponse(200, { ok: true, skipped: true })
    }
    let tokenRows: PushTokenRow[] = []
    if (isStagingChatPilot) {
      const { data: pilotToken, error: pilotTokenError } = await service.rpc(
        'rpc_service_get_chat_staging_canonical_push_token_v1',
        {
          p_event_id: payload.event_id,
          p_recipient_user_id: claim.recipientUserId,
        },
      )
      if (pilotTokenError || !pilotToken || typeof pilotToken !== 'object') {
        throw new Error('staging_chat_pilot_token_unavailable')
      }
      tokenRows = [pilotToken as PushTokenRow]
    } else {
      const tokenResult = await service
        .from('push_tokens')
        .select('id,token,last_seen_at,app_version,app_environment,application_id,expo_project_id,installation_id,provenance_status,quarantined_at')
        .eq('user_id', claim.recipientUserId)
        .order('last_seen_at', { ascending: false, nullsFirst: false })
        .order('id', { ascending: true })
        .limit(MAX_TOKENS_PER_RECIPIENT + 1)
      if (tokenResult.error) throw new Error(`token_query_failed:${tokenResult.error.code || 'unknown'}`)
      tokenRows = (tokenResult.data || []) as PushTokenRow[]
    }
    if (tokenRows.length > MAX_TOKENS_PER_RECIPIENT) {
      console.warn('push-notifications anomalous recipient token volume capped', {
        event: 'recipient_token_volume_capped',
        event_id: payload.event_id,
        recipient_user_id: claim.recipientUserId,
        token_count: tokenRows.length,
        limit: MAX_TOKENS_PER_RECIPIENT,
      })
    }

    const richImageUrl = getRichImageUrl(data)
    const badge = await getUserBadgeCount(service, claim.recipientUserId, includeChatUnread).catch(() => null)
    if (richImageUrl && !data.image) data.image = richImageUrl

    const provenanceRejections = new Map<string, number>()
    const provenanceEligibleTokens = tokenRows.filter((row: PushTokenRow) => {
      const provenance = evaluatePushTokenProvenance(row, pushEnvironment)
      if (!provenance.allowed) recordProvenanceRejection(provenanceRejections, provenance.reason)
      return provenance.allowed
    })
    logProvenanceRejections({
      event_id: payload.event_id,
      recipient_user_id: claim.recipientUserId,
    }, provenanceRejections)

    const tokenSelection = selectCompatiblePushTokensForDelivery(
      provenanceEligibleTokens,
      MAX_TOKENS_PER_RECIPIENT,
      type,
      LIVE_NOTIFICATIONS_MIN_APP_VERSION,
    )
    if (tokenSelection.suppressedIncompatibleCount > 0) {
      console.info('push-notifications incompatible tokens suppressed', {
        event: 'notification_tokens_suppressed',
        reason: INCOMPATIBLE_APP_VERSION_SUPPRESSION_REASON,
        notification_type: type,
        suppressed_token_count: tokenSelection.suppressedIncompatibleCount,
        minimum_app_version: LIVE_NOTIFICATIONS_MIN_APP_VERSION,
      })
    }

    const messages = tokenSelection.compatibleTokens
      .map((row) => {
        const message: Record<string, unknown> = {
          to: row.token,
          sound: 'default',
          title: claim.title,
          body: claim.body,
          channelId: type === 'message' || type === 'message_reaction' ? 'messages' : 'default',
          categoryId: `bt_${type}`,
          data,
          ...(connectOptions ? { ttl: connectOptions.ttl, priority: connectOptions.priority } : {}),
        }
        if (typeof badge === 'number') message.badge = badge
        if (richImageUrl) {
          message.richContent = { image: richImageUrl }
          message.mutableContent = true
        }
        return { tokenId: row.id, message }
      })

    if (isChat) await assertChatScope()
    const beforeTransport = includeChatUnread || isStagingChatPilot || isStagingEnabled
      ? async (batch: Record<string, unknown>[]) => {
        if (includeChatUnread) {
          try {
            // The reservation is asynchronous. Recheck before handing any data to Expo.
            await assertChatScope()
          } catch (error) {
            if (isChat || !(error instanceof ChatWorkerRecoveryHold)) throw error
            // A non-Chat delivery may continue without a badge derived from old Chat rows.
            batch.forEach((message) => { delete message.badge })
          }
        }
        if (isStagingChatPilot) {
          if (batch.length !== 1 || typeof batch[0]?.to !== 'string') {
            throw new Error('staging_chat_pilot_batch_invalid')
          }
          const { data: currentToken, error: handoffError } = await service.rpc(
            'rpc_service_take_chat_staging_canonical_push_v1',
            {
              p_event_id: payload.event_id,
              p_recipient_user_id: claim.recipientUserId,
            },
          )
          if (handoffError || currentToken !== batch[0].to) {
            throw new Error('staging_chat_pilot_handoff_denied')
          }
        }
        if (isStagingEnabled) {
          const { data: allowed, error: validationError } = await service.rpc(
            'rpc_service_revalidate_chat_staging_delivery_v1',
            {
              p_event_id: payload.event_id,
              p_recipient_user_id: claim.recipientUserId,
            },
          )
          if (validationError || allowed !== true) {
            throw new Error('staging_chat_delivery_revalidation_denied')
          }
        }
      }
      : undefined
    const delivery = await sendExpoBatches(
      service,
      payload.event_id,
      messages,
      beforeTransport,
      isStagingChatPilot || isStagingEnabled ? stagingAccessToken : undefined,
    )
    if (isChat) await assertChatScope()
    let pilotTicketRecorded = !isStagingChatPilot
    if (isStagingChatPilot && delivery.acceptedTicketIds.length === 1) {
      const { data: recorded, error: recordError } = await service.rpc(
        'rpc_service_record_chat_staging_push_ticket_v1',
        {
          p_event_id: payload.event_id,
          p_ticket_id: delivery.acceptedTicketIds[0],
        },
      )
      pilotTicketRecorded = !recordError && recorded === true
    }
    // Expo tickets and provider receipts describe notification transport only.
    const acceptedTickets = delivery.acceptedTickets
    const deliveryOutcome = isStagingChatPilot && !pilotTicketRecorded
      ? 'staging_chat_pilot_ticket_indeterminate'
      : provenanceEligibleTokens.length === 0 && provenanceRejections.size > 0
      ? 'push_environment_provenance_suppressed'
      : getCompatibilityAwareDeliveryOutcome(
      delivery.reservedTokens,
      tokenSelection.consideredTokens.length,
      tokenSelection.compatibleTokens.length,
      tokenSelection.suppressedIncompatibleCount,
      )
    await completeEvent(
      true,
      delivery.reservedTokens > 0 ? 1 : 0,
      acceptedTickets,
      deliveryOutcome,
    )

    console.log('push-notifications transport event processed', {
      event: 'notification_event_delivered',
      event_id: payload.event_id,
      event_type: type,
      recipient_count: delivery.reservedTokens > 0 ? 1 : 0,
      accepted_tickets: acceptedTickets,
      suppressed_incompatible_tokens: tokenSelection.suppressedIncompatibleCount,
    })
    return jsonResponse(200, {
      ok: true,
      recipients: delivery.reservedTokens > 0 ? 1 : 0,
      acceptedTickets,
    })
  } catch (error) {
    if (error instanceof ChatWorkerRecoveryHold) {
      // Leave the old claim and receipt authority untouched. Expiry/reconciliation owns it.
      return recoveryHold()
    }
    if (assertClaimedChatScope) {
      try {
        await assertClaimedChatScope()
      } catch (recoveryError) {
        if (recoveryError instanceof ChatWorkerRecoveryHold) return recoveryHold()
        throw recoveryError
      }
    }
    const reason = String((error as Error)?.message || 'delivery_failed').slice(0, 160)
    await service.rpc('rpc_service_complete_push_notification_event_v1', {
      p_event_id: payload.event_id,
      p_succeeded: false,
      p_recipient_count: 0,
      p_accepted_ticket_count: 0,
      p_outcome: reason,
    })
    console.error('push-notifications delivery failed', {
      event: 'notification_event_failed',
      event_id: payload.event_id,
      reason,
    })
    return jsonResponse(502, { error: 'Delivery failed' })
  }
})
