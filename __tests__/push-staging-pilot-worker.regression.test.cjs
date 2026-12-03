const assert = require('node:assert/strict');
const { createHmac, webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');
const { buildNotificationRoute, shouldDeferNotificationNavigation } = require('../lib/notifications/notification-routing.ts');

const workerPath = require.resolve('../supabase/functions/push-notifications/index.ts');
const compiled = new Map();
const eventId = 'a1000000-0000-4000-8000-000000000001';
const stagingProject = 'xsgzxadwuxuziubglvps';
const webhookSecret = 'synthetic-staging-pilot-webhook-secret-used-only-in-tests';
const senderSecret = 'synthetic-expo-sender-secret';
const targetToken = 'ExponentPushToken[synthetic-pilot-installation]';
const expoUrl = 'https://exp.host/--/api/v2/push/send';
const expoReceiptUrl = 'https://exp.host/--/api/v2/push/getReceipts';
const baseEnv = {
  SUPABASE_URL: `https://${stagingProject}.supabase.co`,
  BETWEENER_SUPABASE_SECRET_KEY: 'sb_secret_synthetic_worker_key',
  PUSH_HMAC_CURRENT_KEY_ID: 'synthetic',
  PUSH_HMAC_CURRENT_SECRET: webhookSecret,
  PUSH_APP_ENVIRONMENT: 'staging',
  PUSH_APPLICATION_ID: 'com.aduboffour.betweener.staging',
  PUSH_EXPO_PROJECT_ID: '7f38a835-2da7-419b-a20b-e1a12e021547',
};
const pilotEnv = { PUSH_DELIVERY_MODE: 'staging_pilot', STAGING_EXPO_PUSH_ACCESS_TOKEN: senderSecret };
const persistentStagingEnv = {
  PUSH_DELIVERY_MODE: 'staging_enabled',
  STAGING_EXPO_PUSH_ACCESS_TOKEN: senderSecret,
};
const reserve = 'rpc_service_reserve_chat_staging_push_v1';
const take = 'rpc_service_take_chat_staging_push_v1';
const recordTicket = 'rpc_service_record_chat_staging_push_ticket_v1';
const getTicket = 'rpc_service_get_chat_staging_push_ticket_v1';
const recordReceipt = 'rpc_service_record_chat_staging_push_receipt_v1';
const normalClaim = 'rpc_service_claim_push_notification_event_v1';
const validateCanonical = 'rpc_service_validate_chat_staging_canonical_push_v1';
const getCanonicalToken = 'rpc_service_get_chat_staging_canonical_push_token_v1';
const takeCanonical = 'rpc_service_take_chat_staging_canonical_push_v1';
const validatePersistentStaging = 'rpc_service_validate_chat_staging_delivery_v1';
const revalidatePersistentStaging = 'rpc_service_revalidate_chat_staging_delivery_v1';
const reserveCanonical = 'rpc_service_reserve_push_notification_deliveries_v1';
const recoveryRoute = 'rpc_service_chat_dr2_route_state';
const completeCanonical = 'rpc_service_complete_push_notification_event_v1';
const recipientUserId = 'b1000000-0000-4000-8000-000000000001';
const senderUserId = 'b1000000-0000-4000-8000-000000000002';
const tokenRowId = 'b1000000-0000-4000-8000-000000000003';
const messageId = 'b1000000-0000-4000-8000-000000000004';
const recoveryGeneration = 'b1000000-0000-4000-8000-000000000005';
const recoveryTarget = 'b1000000-0000-4000-8000-000000000006';

const approved = {
  [reserve]: { data: true },
  [take]: { data: targetToken },
  [recordTicket]: { data: true },
};
const acceptedTicket = () => Response.json({ data: [{ status: 'ok', id: 'synthetic-ticket-id' }] });

function fixture({ env: overrides, responses = {}, provider, tables } = {}) {
  const env = { ...baseEnv, ...overrides };
  const operations = [];
  const logs = [];
  const loaded = new Map();
  const service = {
    async rpc(name, args) {
      operations.push(['rpc', name, structuredClone(args)]);
      assert.ok(Object.hasOwn(responses, name), `unexpected RPC ${name}`);
      const result = responses[name];
      return typeof result === 'function' ? result(args) : result;
    },
    from(table) {
      if (!tables) assert.fail(`pilot must not query the general push table ${table}`);
      assert.ok(Object.hasOwn(tables, table), `unexpected table query ${table}`);
      const query = {
        select() { return query; },
        eq() { return query; },
        gt() { return query; },
        order() { return query; },
        limit() { return query; },
        then(resolveResult) { return Promise.resolve(tables[table]).then(resolveResult); },
      };
      return query;
    },
  };
  let handler;
  const injections = {
    'https://deno.land/std@0.168.0/http/server.ts': { serve: (callback) => { handler = callback; } },
    'https://esm.sh/@supabase/supabase-js@2.110.7': {
      createClient(url, key) {
        assert.equal(url, env.SUPABASE_URL);
        assert.equal(key, env.BETWEENER_SUPABASE_SECRET_KEY);
        return service;
      },
    },
  };
  function load(file) {
    if (loaded.has(file)) return loaded.get(file).exports;
    const module = { exports: {} };
    loaded.set(file, module);
    if (!compiled.has(file)) {
      const source = readFileSync(file, 'utf8');
      compiled.set(file, ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText);
    }
    runInNewContext(compiled.get(file), {
      module, exports: module.exports, Response, Headers, URL, TextDecoder, TextEncoder, AbortSignal,
      crypto: webcrypto,
      Deno: { env: { get: (key) => env[key] } },
      console: {
        error(...args) { logs.push(args); },
        warn(...args) { logs.push(args); },
        info(...args) { logs.push(args); },
        log(...args) { logs.push(args); },
      },
      require(specifier) {
        if (Object.hasOwn(injections, specifier)) return injections[specifier];
        assert.match(specifier, /^\.\.\//, 'unexpected dependency');
        return load(resolve(dirname(file), specifier));
      },
      async fetch(url, input) {
        assert.ok([expoUrl, expoReceiptUrl].includes(url), 'all provider calls must reach an approved Expo endpoint');
        const request = {
          method: input.method,
          redirect: input.redirect,
          headers: Object.fromEntries(new Headers(input.headers)),
          body: JSON.parse(input.body),
        };
        operations.push(['provider', request]);
        assert.ok(provider, 'no provider call is eligible in this fixture');
        return provider(request, url);
      },
    }, { filename: file });
    return module.exports;
  }
  load(workerPath);
  assert.equal(typeof handler, 'function');
  return {
    operations,
    logs,
    invoke({ body = { event_id: eventId }, signature, id = 'synthetic' } = {}) {
      const rawBody = JSON.stringify(body);
      const timestamp = String(Math.floor(Date.now() / 1000));
      return handler(new Request('https://push-worker.invalid', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-betweener-key-id': id,
          'x-betweener-timestamp': timestamp,
          'x-betweener-signature': signature ?? createHmac('sha256', webhookSecret).update(`${timestamp}.${rawBody}`).digest('hex'),
        },
        body: rawBody,
      }));
    },
  };
}

function oneTimeApproval() {
  let reserved = false;
  let taken = false;
  return {
    [reserve]() {
      if (reserved) return { data: false };
      reserved = true;
      return { data: true };
    },
    [take]() {
      if (!reserved || taken) return { data: null };
      taken = true;
      return { data: targetToken };
    },
    [recordTicket]: { data: true },
  };
}

test('missing mode and ordinary staging enabled mode both hold all delivery', async () => {
  const modes = [
    {},
    { PUSH_DELIVERY_MODE: 'enabled' },
    {
      PUSH_DELIVERY_MODE: 'enabled',
      PUSH_APP_ENVIRONMENT: 'production',
      PUSH_APPLICATION_ID: 'com.aduboffour.betweener',
    },
    { PUSH_DELIVERY_MODE: 'enabled', SUPABASE_URL: 'https://unexpected.invalid' },
  ];
  for (const env of modes) {
    const worker = fixture({ env });
    assert.equal((await worker.invoke()).status, 503);
    assert.deepEqual(worker.operations, []);
  }
});

test('pilot cannot hand off with a missing bearer, mismatched Supabase host, app, Expo project, or environment', async () => {
  const mismatches = [
    { STAGING_EXPO_PUSH_ACCESS_TOKEN: '' },
    { SUPABASE_URL: 'https://unrelated-staging.supabase.co' },
    { SUPABASE_URL: 'https://xsgzxadwuxuziubglvps.supabase.co.example.invalid' },
    { PUSH_APPLICATION_ID: 'com.aduboffour.betweener' },
    { PUSH_EXPO_PROJECT_ID: 'a1000000-0000-4000-8000-000000000002' },
    { PUSH_APP_ENVIRONMENT: 'production', PUSH_APPLICATION_ID: 'com.aduboffour.betweener' },
    { PUSH_APP_ENVIRONMENT: 'development' },
  ];
  for (const env of mismatches) {
    const worker = fixture({ env: { ...pilotEnv, ...env } });
    assert.equal((await worker.invoke()).status, 503, JSON.stringify(env));
    assert.deepEqual(worker.operations, []);
  }
});

test('pilot uses the release worker HMAC and rejects extra recipient, content, and project claims', async () => {
  const worker = fixture({ env: pilotEnv });
  assert.equal((await worker.invoke({ signature: '0'.repeat(64) })).status, 401);
  assert.equal((await worker.invoke({ id: 'unknown' })).status, 401);
  for (const extra of [
    { token: targetToken },
    { body: 'private text' },
    { projectId: baseEnv.PUSH_EXPO_PROJECT_ID },
  ]) {
    assert.equal((await worker.invoke({ body: { event_id: eventId, ...extra } })).status, 400);
  }
  assert.deepEqual(worker.operations, []);
});

test('unapproved, expired, mismatched, or revoked reservation cannot reach Expo', async () => {
  const unapproved = fixture({ env: pilotEnv, responses: { [reserve]: { data: false } } });
  assert.deepEqual(await (await unapproved.invoke()).json(), { status: 'suppressed' });
  assert.deepEqual(unapproved.operations, [['rpc', reserve, { p_event_id: eventId }]]);

  const revoked = fixture({ env: pilotEnv, responses: { ...approved, [take]: { data: null } } });
  assert.deepEqual(await (await revoked.invoke()).json(), { status: 'suppressed' });
  assert.deepEqual(revoked.operations, [
    ['rpc', reserve, { p_event_id: eventId }],
    ['rpc', take, { p_event_id: eventId }],
  ]);
});

test('malformed recipients and unavailable authority cannot reach Expo', async () => {
  for (const invalid of ['', 'foreign-token', [targetToken], { token: targetToken }]) {
    const worker = fixture({ env: pilotEnv, responses: { ...approved, [take]: { data: invalid } } });
    const response = await worker.invoke();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'suppressed' });
    assert.deepEqual(worker.operations.map(([type, name]) => [type, name]), [['rpc', reserve], ['rpc', take]]);
  }
  for (const rpc of [reserve, take]) {
    const worker = fixture({
      env: pilotEnv, responses: { ...approved, [rpc]: { error: { message: `private ${targetToken}` } } },
    });
    const response = await worker.invoke();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'indeterminate' });
    assert.ok(worker.operations.every(([type]) => type === 'rpc'));
    assert.doesNotMatch(JSON.stringify(worker.logs), /synthetic-pilot-installation/);
  }
});

test('the actual worker makes one credentialed handoff with an inert body after the final authority check', async () => {
  const worker = fixture({ env: pilotEnv, responses: approved, provider: acceptedTicket });
  const response = await worker.invoke();
  assert.equal(response.status, 200, JSON.stringify(worker.logs));
  assert.deepEqual(await response.json(), { status: 'accepted' });
  assert.deepEqual(worker.operations.slice(0, 2), [
    ['rpc', reserve, { p_event_id: eventId }],
    ['rpc', take, { p_event_id: eventId }],
  ]);
  assert.equal(worker.operations.length, 4);
  const [kind, handoff] = worker.operations[2];
  assert.equal(kind, 'provider');
  assert.equal(handoff.method, 'POST');
  assert.equal(handoff.redirect, 'error');
  assert.equal(handoff.headers.authorization, `Bearer ${senderSecret}`);
  assert.equal(handoff.headers['content-type'], 'application/json');
  assert.deepEqual(handoff.body, [
    {
      to: targetToken,
      title: 'Betweener Staging',
      body: 'Notification delivery test',
      ttl: 60,
      priority: 'high',
    },
  ]);
  const now = Date.UTC(2026, 10, 21, 12);
  for (const actionIdentifier of ['expo.notifications.actions.DEFAULT', 'OPEN_CHAT']) {
    const staleTap = {
      actionIdentifier,
      date: now - 11 * 60_000,
      data: handoff.body[0].data,
    };
    assert.equal(buildNotificationRoute(staleTap), null);
    assert.equal(shouldDeferNotificationNavigation(staleTap, now), false);
  }
  assert.deepEqual(worker.operations[3], [
    'rpc',
    recordTicket,
    { p_event_id: eventId, p_ticket_id: 'synthetic-ticket-id' },
  ]);
  assert.doesNotMatch(JSON.stringify(worker.logs), /synthetic-pilot-installation|synthetic-expo-sender-secret|synthetic-ticket-id/);
});

test('delivery and receipt envelopes are isolated by staging mode', async () => {
  const receiptMode = fixture({ env: { ...pilotEnv, PUSH_DELIVERY_MODE: 'staging_pilot_receipt' } });
  assert.equal((await receiptMode.invoke()).status, 400);
  assert.deepEqual(receiptMode.operations, []);

  const deliveryMode = fixture({ env: pilotEnv });
  assert.equal((await deliveryMode.invoke({ body: { event_id: eventId, operation: 'receipt' } })).status, 400);
  assert.deepEqual(deliveryMode.operations, []);
});

test('receipt-only mode records provider acceptance without a notification send', async () => {
  const worker = fixture({
    env: { ...pilotEnv, PUSH_DELIVERY_MODE: 'staging_pilot_receipt' },
    responses: {
      [getTicket]: { data: 'synthetic-ticket-id' },
      [recordReceipt]: { data: true },
    },
    provider(request, url) {
      assert.equal(url, expoReceiptUrl);
      assert.equal(request.headers.authorization, `Bearer ${senderSecret}`);
      assert.deepEqual(request.body, { ids: ['synthetic-ticket-id'] });
      return Response.json({ data: { 'synthetic-ticket-id': { status: 'ok' } } });
    },
  });
  const response = await worker.invoke({ body: { event_id: eventId, operation: 'receipt' } });
  assert.deepEqual(await response.json(), { status: 'provider_accepted' });
  assert.deepEqual(worker.operations.map(([type]) => type), ['rpc', 'provider', 'rpc']);
  assert.equal(worker.operations[0][1], getTicket);
  assert.equal(worker.operations[2][1], recordReceipt);
  assert.deepEqual(worker.operations[2][2], {
    p_event_id: eventId,
    p_status: 'provider_accepted',
    p_error_code: null,
  });
  assert.doesNotMatch(JSON.stringify(worker.logs), /synthetic-ticket-id|synthetic-expo-sender-secret/);
});

test('receipt-only mode records pending and allowlisted provider failures without sending', async () => {
  const cases = [
    [{ data: {} }, { status: 'pending' }, { p_status: 'pending', p_error_code: null }],
    [
      { data: { 'synthetic-ticket-id': { status: 'error', details: { error: 'DeviceNotRegistered' } } } },
      { status: 'rejected', errorCode: 'DeviceNotRegistered' },
      { p_status: 'rejected', p_error_code: 'DeviceNotRegistered' },
    ],
    [
      { data: { 'synthetic-ticket-id': { status: 'error', details: { error: 'PrivateProviderDetail' } } } },
      { status: 'rejected', errorCode: 'UnknownProviderError' },
      { p_status: 'rejected', p_error_code: 'UnknownProviderError' },
    ],
  ];
  for (const [providerBody, expectedBody, expectedRecord] of cases) {
    const worker = fixture({
      env: { ...pilotEnv, PUSH_DELIVERY_MODE: 'staging_pilot_receipt' },
      responses: {
        [getTicket]: { data: 'synthetic-ticket-id' },
        [recordReceipt]: { data: true },
      },
      provider: () => Response.json(providerBody),
    });
    const response = await worker.invoke({ body: { event_id: eventId, operation: 'receipt' } });
    assert.deepEqual(await response.json(), expectedBody);
    assert.deepEqual(worker.operations[2][2], { p_event_id: eventId, ...expectedRecord });
    assert.equal(worker.operations.filter(([type]) => type === 'provider').length, 1);
    assert.doesNotMatch(JSON.stringify(worker.logs), /synthetic-ticket-id|PrivateProviderDetail/);
  }
});

test('receipt-only mode suppresses missing or terminal tickets before provider access', async () => {
  const worker = fixture({
    env: { ...pilotEnv, PUSH_DELIVERY_MODE: 'staging_pilot_receipt' },
    responses: { [getTicket]: { data: null } },
  });
  const response = await worker.invoke({ body: { event_id: eventId, operation: 'receipt' } });
  assert.deepEqual(await response.json(), { status: 'suppressed' });
  assert.deepEqual(worker.operations, [['rpc', getTicket, { p_event_id: eventId }]]);
});

test('simultaneous requests and a later replay cannot trigger a second provider handoff', async () => {
  const worker = fixture({ env: pilotEnv, responses: oneTimeApproval(), provider: acceptedTicket });
  const pair = await Promise.all([worker.invoke(), worker.invoke()]);
  assert.ok(pair.every(({ status }) => status === 200));
  const outcomes = await Promise.all(pair.map((response) => response.json()));
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), ['accepted', 'suppressed']);
  assert.deepEqual(await (await worker.invoke()).json(), { status: 'suppressed' });
  assert.equal(worker.operations.filter(([type]) => type === 'provider').length, 1);
});

test('provider errors, invalid results and uncertain outcomes are redacted and never retried', async () => {
  const cases = [
    ['rejected', () => new Response(`private ${targetToken}`, { status: 401 })],
    ['rejected', () => new Response(`private ${targetToken}`, { status: 429 })],
    ['indeterminate', () => new Response(`private ${targetToken}`, { status: 500 })],
    ['rejected', () => Response.json({ data: [{ status: 'error', message: `private ${targetToken}` }] })],
    ['indeterminate', () => { throw Error(`connection reset ${targetToken}`); }],
    ['indeterminate', () => new Response(`malformed ${targetToken}`)],
    ['indeterminate', () => Response.json({ data: [] })],
    ['indeterminate', () => Response.json({ data: [{ status: 'ok' }] })],
    ['indeterminate', () => Response.json({ data: [{ status: 'ok', id: 'valid' }, { status: 'ok', id: 'extra' }] })],
  ];
  for (const [status, provider] of cases) {
    const worker = fixture({ env: pilotEnv, responses: oneTimeApproval(), provider });
    const response = await worker.invoke();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status });
    assert.deepEqual(await (await worker.invoke()).json(), { status: 'suppressed' });
    assert.equal(worker.operations.filter(([type]) => type === 'provider').length, 1);
    assert.doesNotMatch(JSON.stringify(worker.logs), /synthetic-pilot-installation|synthetic-expo-sender-secret/);
  }
});

function canonicalResponses(overrides = {}) {
  return {
    [validateCanonical]: { data: true },
    [normalClaim]: {
      data: {
        claimStatus: 'claimed',
        eventId,
        deliveryKind: 'unicast',
        recipientUserId,
        eventType: 'message',
        title: 'Synthetic sender',
        body: 'Bounded canonical message',
        data: {
          type: 'message',
          message_id: messageId,
          peer_user_id: senderUserId,
        },
      },
    },
    [recoveryRoute]: {
      data: {
        state: 'normal',
        generationId: recoveryGeneration,
        targetId: recoveryTarget,
      },
    },
    [getCanonicalToken]: {
      data: {
        id: tokenRowId,
        user_id: recipientUserId,
        token: targetToken,
        app_version: '1.2.0',
        app_environment: 'staging',
        application_id: baseEnv.PUSH_APPLICATION_ID,
        expo_project_id: baseEnv.PUSH_EXPO_PROJECT_ID,
        installation_id: 'b1000000-0000-4000-8000-000000000007',
        provenance_status: 'verified',
        quarantined_at: null,
      },
    },
    [reserveCanonical]: { data: [{ reserved_token_id: tokenRowId }] },
    [takeCanonical]: { data: targetToken },
    [recordTicket]: { data: true },
    [completeCanonical]: { data: true },
    ...overrides,
  };
}

function persistentStagingResponses(overrides = {}) {
  return {
    [validatePersistentStaging]: { data: true },
    [normalClaim]: {
      data: {
        claimStatus: 'claimed',
        eventId,
        deliveryKind: 'unicast',
        recipientUserId,
        eventType: 'message',
        title: 'Synthetic sender',
        body: 'Persistent staging message',
        data: {
          type: 'message',
          message_id: messageId,
          peer_user_id: senderUserId,
        },
      },
    },
    [recoveryRoute]: {
      data: {
        state: 'normal',
        generationId: recoveryGeneration,
        targetId: recoveryTarget,
      },
    },
    [reserveCanonical]: { data: [{ reserved_token_id: tokenRowId }] },
    [revalidatePersistentStaging]: { data: true },
    [completeCanonical]: { data: true },
    ...overrides,
  };
}

const persistentStagingTables = () => ({
  push_tokens: {
    data: [{
      id: tokenRowId,
      token: targetToken,
      app_version: '1.2.0',
      app_environment: 'staging',
      application_id: baseEnv.PUSH_APPLICATION_ID,
      expo_project_id: baseEnv.PUSH_EXPO_PROJECT_ID,
      installation_id: 'b1000000-0000-4000-8000-000000000007',
      provenance_status: 'verified',
      quarantined_at: null,
    }],
    error: null,
  },
  messages: { data: [{ sender_id: senderUserId }], error: null },
  intent_requests: { count: 0, error: null },
});

test('canonical staging pilot rejects an unapproved event before claim, token access, or provider handoff', async () => {
  const worker = fixture({
    env: { ...pilotEnv, PUSH_DELIVERY_MODE: 'staging_chat_pilot' },
    responses: { [validateCanonical]: { data: false } },
  });
  assert.equal((await worker.invoke()).status, 409);
  assert.deepEqual(worker.operations, [
    ['rpc', validateCanonical, { p_event_id: eventId }],
  ]);
});

test('canonical staging pilot uses the normal Chat claim, recovery fence, reservation and exact enrolled token', async () => {
  const worker = fixture({
    env: { ...pilotEnv, PUSH_DELIVERY_MODE: 'staging_chat_pilot' },
    responses: canonicalResponses(),
    tables: {
      messages: { data: [{ sender_id: senderUserId }], error: null },
      intent_requests: { count: 0, error: null },
    },
    provider: acceptedTicket,
  });
  const response = await worker.invoke();
  assert.equal(response.status, 200, JSON.stringify(worker.logs));
  assert.deepEqual(await response.json(), { ok: true, recipients: 1, acceptedTickets: 1 });

  const rpcNames = worker.operations
    .filter(([kind]) => kind === 'rpc')
    .map(([, name]) => name);
  assert.deepEqual(rpcNames, [
    validateCanonical,
    normalClaim,
    recoveryRoute,
    getCanonicalToken,
    recoveryRoute,
    reserveCanonical,
    recoveryRoute,
    takeCanonical,
    recoveryRoute,
    recordTicket,
    completeCanonical,
  ]);
  const providerIndex = worker.operations.findIndex(([kind]) => kind === 'provider');
  const takeIndex = worker.operations.findIndex(([, name]) => name === takeCanonical);
  assert.ok(takeIndex >= 0 && takeIndex < providerIndex, 'one-time handoff must precede provider access');
  const handoff = worker.operations[providerIndex][1];
  assert.equal(handoff.headers.authorization, `Bearer ${senderSecret}`);
  assert.equal(handoff.body.length, 1);
  assert.deepEqual(handoff.body[0], {
    to: targetToken,
    sound: 'default',
    title: 'Synthetic sender',
    body: 'Bounded canonical message',
    channelId: 'messages',
    categoryId: 'bt_message',
    data: {
      type: 'message',
      message_id: messageId,
      peer_user_id: senderUserId,
    },
    badge: 1,
  });
  assert.doesNotMatch(
    JSON.stringify(worker.logs),
    /synthetic-pilot-installation|synthetic-expo-sender-secret|synthetic-ticket-id/,
  );
});

test('canonical staging pilot cannot hand off a mismatched or already consumed enrolled token', async () => {
  for (const result of [null, 'ExponentPushToken[other-installation]']) {
    const worker = fixture({
      env: { ...pilotEnv, PUSH_DELIVERY_MODE: 'staging_chat_pilot' },
      responses: canonicalResponses({ [takeCanonical]: { data: result } }),
      tables: {
        messages: { data: [], error: null },
        intent_requests: { count: 0, error: null },
      },
    });
    assert.equal((await worker.invoke()).status, 502);
    assert.equal(worker.operations.filter(([kind]) => kind === 'provider').length, 0);
    assert.ok(worker.operations.some(([, name]) => name === reserveCanonical));
    assert.ok(worker.operations.some(([, name]) => name === takeCanonical));
    const completion = worker.operations.find(([, name]) => name === completeCanonical);
    assert.equal(completion?.[2]?.p_succeeded, false);
    assert.doesNotMatch(JSON.stringify(worker.logs), /other-installation|synthetic-pilot-installation/);
  }
});

test('persistent staging mode remains bound to the exact staging project and sender credential', async () => {
  for (const env of [
    { STAGING_EXPO_PUSH_ACCESS_TOKEN: '' },
    { SUPABASE_URL: 'https://unrelated-staging.supabase.co' },
    { PUSH_APPLICATION_ID: 'com.aduboffour.betweener' },
    { PUSH_EXPO_PROJECT_ID: 'a1000000-0000-4000-8000-000000000002' },
    { PUSH_APP_ENVIRONMENT: 'production', PUSH_APPLICATION_ID: 'com.aduboffour.betweener' },
  ]) {
    const worker = fixture({ env: { ...persistentStagingEnv, ...env } });
    assert.equal((await worker.invoke()).status, 503, JSON.stringify(env));
    assert.deepEqual(worker.operations, []);
  }
});

test('persistent staging mode rejects a non-canonical event before claim or provider access', async () => {
  const worker = fixture({
    env: persistentStagingEnv,
    responses: { [validatePersistentStaging]: { data: false } },
  });
  assert.equal((await worker.invoke()).status, 409);
  assert.deepEqual(worker.operations, [
    ['rpc', validatePersistentStaging, { p_event_id: eventId }],
  ]);
});

test('persistent staging mode delivers canonical Chat through normal claim and final revalidation', async () => {
  const worker = fixture({
    env: persistentStagingEnv,
    responses: persistentStagingResponses(),
    tables: persistentStagingTables(),
    provider: acceptedTicket,
  });
  const response = await worker.invoke();
  assert.equal(response.status, 200, JSON.stringify(worker.logs));
  assert.deepEqual(await response.json(), { ok: true, recipients: 1, acceptedTickets: 1 });

  const validationIndex = worker.operations.findIndex(([, name]) => name === validatePersistentStaging);
  const claimIndex = worker.operations.findIndex(([, name]) => name === normalClaim);
  const reserveIndex = worker.operations.findIndex(([, name]) => name === reserveCanonical);
  const revalidationIndex = worker.operations.findIndex(([, name]) => name === revalidatePersistentStaging);
  const providerIndex = worker.operations.findIndex(([kind]) => kind === 'provider');
  assert.ok(validationIndex >= 0 && validationIndex < claimIndex);
  assert.ok(reserveIndex > claimIndex && reserveIndex < revalidationIndex);
  assert.ok(revalidationIndex < providerIndex);
  assert.equal(worker.operations[providerIndex][1].headers.authorization, `Bearer ${senderSecret}`);
  assert.ok(!worker.operations.some(([, name]) => [
    validateCanonical,
    getCanonicalToken,
    takeCanonical,
    recordTicket,
  ].includes(name)));
});

test('persistent staging mode cannot reach Expo after final authority is withdrawn', async () => {
  const worker = fixture({
    env: persistentStagingEnv,
    responses: persistentStagingResponses({ [revalidatePersistentStaging]: { data: false } }),
    tables: persistentStagingTables(),
  });
  assert.equal((await worker.invoke()).status, 502);
  assert.equal(worker.operations.filter(([kind]) => kind === 'provider').length, 0);
  const completion = worker.operations.find(([, name]) => name === completeCanonical);
  assert.equal(completion?.[2]?.p_succeeded, false);
});

test('ordinary production enabled mode still enters the existing event claim contract', async () => {
  const worker = fixture({
    env: {
      PUSH_DELIVERY_MODE: 'enabled',
      PUSH_APP_ENVIRONMENT: 'production',
      PUSH_APPLICATION_ID: 'com.aduboffour.betweener',
      PUSH_EXPO_PROJECT_ID: 'a1000000-0000-4000-8000-000000000002',
      SUPABASE_URL: 'https://synthetic-production.invalid',
    },
    responses: { [normalClaim]: { data: { claimStatus: 'duplicate' } } },
  });
  assert.equal((await worker.invoke()).status, 409);
  assert.deepEqual(worker.operations, [['rpc', normalClaim, { p_event_id: eventId }]]);
});
