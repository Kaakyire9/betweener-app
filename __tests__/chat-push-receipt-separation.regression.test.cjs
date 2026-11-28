const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const webhook = require('../supabase/functions/_shared/push-webhook-security.ts');

const workerPath = 'supabase/functions/push-notifications/index.ts';
const worker = ts.transpileModule(readFileSync(workerPath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const eventId = 'c0000001-0000-4000-8000-000000000001';
const receiverId = 'c0000001-0000-4000-8000-000000000002';
const messageId = 'c0000001-0000-4000-8000-000000000003';
const projectId = 'c0000001-0000-4000-8000-000000000004';
const tokenId = 'c0000001-0000-4000-8000-000000000005';
const generationId = 'c0000001-0000-4000-8000-000000000006';
const targetId = 'c0000001-0000-4000-8000-000000000007';
const nextGeneration = 'c0000001-0000-4000-8000-000000000008';
const ticketId = 'synthetic-provider-ticket';
const expoSend = 'https://exp.host/--/api/v2/push/send';
const fixtureTime = 1795000000;
const keyId = 'synthetic-test';
const secret = 'betweener-synthetic-key-only-for-local-receipt-tests';
const claimRpc = 'rpc_service_claim_push_notification_event_v1';
const reserveRpc = 'rpc_service_reserve_push_notification_deliveries_v1';
const completeRpc = 'rpc_service_complete_push_notification_event_v1';
const routeStateRpc = 'rpc_service_chat_dr2_route_state';
const ordinaryDelivery = [claimRpc, routeStateRpc, routeStateRpc, reserveRpc, routeStateRpc, routeStateRpc, completeRpc];

function pushFixture({ httpStatus = 200, routeStates = ['normal'], eventType = 'message', eventData = { type: 'message', message_id: messageId } } = {}) {
  const rpcCalls = [];
  const transportCalls = [];
  const messageWrites = [];
  const token = {
    id: tokenId,
    token: 'ExponentPushToken[synthetic]',
    // Exercise the ordinary sender outside the staging pilot hold.
    app_environment: 'production',
    application_id: 'com.aduboffour.betweener',
    expo_project_id: projectId,
    installation_id: 'synthetic-installation',
    provenance_status: 'verified',
  };
  let routeStateRead = 0;
  const queryResults = {
    push_tokens: { data: [token] },
    messages: { data: [{ sender_id: 'synthetic-sender' }] },
    intent_requests: { count: 0 },
  };
  let status = 'pending';
  let providerReceipt = 'pending';
  const service = {
    from(table) {
      assert.ok(Object.hasOwn(queryResults, table), table);
      const query = {
        select: () => query,
        update(values) {
          messageWrites.push({ table, values });
          return query;
        },
        eq: () => query,
        is: () => query,
        gt: () => query,
        order: () => query,
        limit: () => query,
        then: (resolve, reject) => Promise.resolve(queryResults[table]).then(resolve, reject),
      };
      return query;
    },
    async rpc(name, args) {
      rpcCalls.push([name, structuredClone(args)]);
      if (name === claimRpc) {
        if (status !== 'pending') return { data: { claimStatus: 'duplicate' } };
        status = 'processing';
        return { data: {
          claimStatus: 'claimed',
          deliveryKind: 'unicast',
          recipientUserId: receiverId,
          eventType,
          title: 'Synthetic sender',
          body: 'Synthetic message',
          data: eventData,
        } };
      }
      if (name === routeStateRpc) {
        const decision = routeStates[Math.min(routeStateRead++, routeStates.length - 1)];
        return { data: typeof decision === 'string' ? { state: decision, generationId, targetId } : decision };
      }
      if (name === reserveRpc) return { data: [{ reserved_token_id: tokenId }] };
      assert.equal(name, completeRpc);
      status = args.p_succeeded ? 'completed' : 'failed';
      return { data: true };
    },
  };
  const env = {
    PUSH_DELIVERY_MODE: 'enabled',
    PUSH_APP_ENVIRONMENT: token.app_environment,
    PUSH_APPLICATION_ID: token.application_id,
    PUSH_EXPO_PROJECT_ID: projectId,
    PUSH_HMAC_CURRENT_KEY_ID: keyId,
    PUSH_HMAC_CURRENT_SECRET: secret,
    SUPABASE_URL: 'https://never-used.invalid',
  };
  const imports = {
    'https://deno.land/std@0.168.0/http/server.ts': { serve: (callback) => { handler = callback; } },
    'https://esm.sh/@supabase/supabase-js@2.110.7': { createClient: () => service },
    '../_shared/push-webhook-security.ts': {
      ...webhook,
      verifyPushWebhookRequest: (input) => webhook.verifyPushWebhookRequest({ ...input, nowSeconds: fixtureTime }),
    },
    '../_shared/supabase-admin-key.ts': { getSupabaseAdminKey: () => 'synthetic-admin-key' },
    '../_shared/push-environment-provenance.ts': require('../supabase/functions/_shared/push-environment-provenance.ts'),
    '../_shared/push-notification-compatibility.ts': require('../supabase/functions/_shared/push-notification-compatibility.ts'),
    '../_shared/connect-push-contract.ts': require('../supabase/functions/_shared/connect-push-contract.ts'),
    '../_shared/chat-recovery-route-gate.ts': require('../supabase/functions/_shared/chat-recovery-route-gate.ts'),
  };
  let handler;
  runInNewContext(worker, {
    exports: {},
    Deno: { env: { get: (key) => env[key] } },
    require(name) {
      assert.ok(Object.hasOwn(imports, name), name);
      return imports[name];
    },
    console: { log() {}, warn() {}, error() {} },
    Response,
    TextDecoder,
    TextEncoder,
    async fetch(url, options) {
      const payload = JSON.parse(options.body);
      transportCalls.push({ url, payload });
      if (url === expoSend) {
        return Response.json({ data: [{ status: 'ok', id: ticketId }] }, { status: httpStatus });
      }
      assert.equal(url, 'https://exp.host/--/api/v2/push/getReceipts');
      return Response.json({ data: { [ticketId]: { status: providerReceipt } } });
    },
  }, { filename: workerPath, timeout: 1000 });
  return {
    rpcCalls, transportCalls, messageWrites,
    setProviderReceipt: (status) => { providerReceipt = status; },
    async run() {
      const body = JSON.stringify({ event_id: eventId });
      const timestamp = String(fixtureTime);
      const signature = await webhook.signPushWebhookBody(secret, timestamp, body);
      return handler(new Request('https://never-used.invalid/push-notifications', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Betweener-Key-Id': keyId,
          'X-Betweener-Signature': signature,
          'X-Betweener-Timestamp': timestamp,
        },
        body,
      }));
    },
  };
}

test('an accepted Expo ticket completes the push event and leaves chat receipts untouched', async () => {
  const fixture = pushFixture();
  const response = await fixture.run();
  assert.equal(response.status, 200);
  assert.deepEqual(fixture.messageWrites, []);
  assert.deepEqual(await response.json(), { ok: true, recipients: 1, acceptedTickets: 1 });
  assert.deepEqual(fixture.rpcCalls.map(([name]) => name), ordinaryDelivery);
  assert.deepEqual(fixture.rpcCalls.at(-1)[1], {
    p_event_id: eventId,
    p_succeeded: true,
    p_recipient_count: 1,
    p_accepted_ticket_count: 1,
    p_outcome: 'delivered',
  });
  assert.equal(fixture.transportCalls[0].payload[0].data.message_id, messageId);
});

test('a later provider receipt cannot change message state or resend a completed push event', async () => {
  const fixture = pushFixture();
  assert.equal((await fixture.run()).status, 200);
  fixture.setProviderReceipt('ok');
  assert.equal((await fixture.run()).status, 409);
  assert.deepEqual(fixture.transportCalls.map(({ url }) => url), [expoSend]);
  assert.deepEqual(fixture.rpcCalls.map(([name]) => name), [...ordinaryDelivery, claimRpc]);
  assert.deepEqual(fixture.messageWrites, []);
});

test('an Expo HTTP failure continues to record a failed transport event', async () => {
  const fixture = pushFixture({ httpStatus: 503 });
  assert.equal((await fixture.run()).status, 502);
  assert.deepEqual(fixture.rpcCalls.map(([name]) => name), ordinaryDelivery);
  assert.deepEqual(fixture.rpcCalls.at(-1)[1], {
    p_event_id: eventId,
    p_succeeded: false,
    p_recipient_count: 0,
    p_accepted_ticket_count: 0,
    p_outcome: 'expo_http_503',
  });
  assert.deepEqual(fixture.messageWrites, []);
});

test('Chat push is held before provider egress when the route closes after a healthy claim', async () => {
  const fixture = pushFixture({ routeStates: ['normal', 'hold'] });
  assert.equal((await fixture.run()).status, 503);
  assert.deepEqual(fixture.transportCalls, []);
  assert.deepEqual(fixture.rpcCalls.map(([name]) => name), [claimRpc, routeStateRpc, routeStateRpc]);
  assert.deepEqual(fixture.messageWrites, []);
});

test('retired Chat push cannot dispatch or settle an old claim after reservation', async () => {
  const decision = { state: 'normal', generationId: nextGeneration, targetId };
  const fixture = pushFixture({ routeStates: ['normal', 'normal', decision] });
  assert.equal((await fixture.run()).status, 503);
  assert.deepEqual(fixture.rpcCalls.map(([name]) => name), ordinaryDelivery.slice(0, 5));
  assert.deepEqual(fixture.transportCalls, []);
  assert.equal((await fixture.run()).status, 409);
  assert.deepEqual(fixture.transportCalls, []);
});

test('a provider handoff already started cannot settle the restored push claim or a message receipt', async () => {
  const fixture = pushFixture({ routeStates: ['normal', 'normal', 'normal', 'hold'] });
  assert.equal((await fixture.run()).status, 503);
  assert.deepEqual(fixture.rpcCalls.map(([name]) => name), ordinaryDelivery.slice(0, 6));
  assert.equal(fixture.transportCalls.length, 1);
  assert.deepEqual(fixture.messageWrites, []);
  assert.equal((await fixture.run()).status, 409);
  assert.equal(fixture.transportCalls.length, 1);
});

test('unrelated unicast can continue without a retired Chat badge', async () => {
  const fixture = pushFixture({ routeStates: ['normal', 'hold'], eventType: 'system_message', eventData: {
    type: 'system_message', event_type: 'admin_queue_item',
  } });
  assert.equal((await fixture.run()).status, 200);
  assert.equal(fixture.transportCalls.length, 1);
  assert.equal(fixture.transportCalls[0].payload[0].badge, undefined);
});

test('peer-bound system push is held and unrelated admin push retains delivery during recovery', async () => {
  const held = pushFixture({ routeStates: ['upgrade_required'], eventType: 'system_message', eventData: {
    type: 'system_message', event_type: 'request_accepted', peer_user_id: receiverId,
  } });
  assert.equal((await held.run()).status, 503);
  assert.deepEqual(held.transportCalls, []);
  const admin = pushFixture({ routeStates: ['upgrade_required'], eventType: 'system_message', eventData: {
    type: 'system_message', event_type: 'admin_queue_item',
  } });
  assert.equal((await admin.run()).status, 200);
  assert.equal(admin.transportCalls.length, 1);
  assert.deepEqual(admin.rpcCalls.map(([name]) => name), [claimRpc, routeStateRpc, reserveRpc, completeRpc]);
});
