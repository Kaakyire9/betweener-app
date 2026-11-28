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
const reserve = 'rpc_service_reserve_chat_staging_push_v1';
const take = 'rpc_service_take_chat_staging_push_v1';
const normalClaim = 'rpc_service_claim_push_notification_event_v1';

const approved = {
  [reserve]: { data: true },
  [take]: { data: targetToken },
};
const acceptedTicket = () => Response.json({ data: [{ status: 'ok', id: 'synthetic-ticket-id' }] });

function fixture({ env: overrides, responses = {}, provider } = {}) {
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
    from(table) { assert.fail(`pilot must not query the general push table ${table}`); },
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
      },
      require(specifier) {
        if (Object.hasOwn(injections, specifier)) return injections[specifier];
        assert.match(specifier, /^\.\.\//, 'unexpected dependency');
        return load(resolve(dirname(file), specifier));
      },
      async fetch(url, input) {
        assert.equal(url, expoUrl, 'all test provider handoff must reach the stub');
        const request = {
          method: input.method,
          redirect: input.redirect,
          headers: Object.fromEntries(new Headers(input.headers)),
          body: JSON.parse(input.body),
        };
        operations.push(['provider', request]);
        assert.ok(provider, 'no provider call is eligible in this fixture');
        return provider(request);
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
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'accepted' });
  assert.deepEqual(worker.operations.slice(0, 2), [
    ['rpc', reserve, { p_event_id: eventId }],
    ['rpc', take, { p_event_id: eventId }],
  ]);
  assert.equal(worker.operations.length, 3);
  const [kind, handoff] = worker.operations[2];
  assert.equal(kind, 'provider');
  assert.equal(handoff.method, 'POST');
  assert.equal(handoff.redirect, 'error');
  assert.equal(handoff.headers.authorization, `Bearer ${senderSecret}`);
  assert.equal(handoff.headers['content-type'], 'application/json');
  assert.deepEqual(handoff.body, [
    { to: targetToken, title: 'Betweener Staging', body: 'Notification delivery test', ttl: 60 },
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
  assert.doesNotMatch(JSON.stringify(worker.logs), /synthetic-pilot-installation|synthetic-expo-sender-secret|synthetic-ticket-id/);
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
