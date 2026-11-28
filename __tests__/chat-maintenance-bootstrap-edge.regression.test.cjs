const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const stageOrigin = 'https://xsgzxadwuxuziubglvps.supabase.co';
const source = readFileSync('supabase/operations/chat-maintenance-edge-hold/index.ts', 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function createHandler(projectUrl) {
  let handler;
  vm.runInNewContext(compiled, {
    exports: {}, URL, Response,
    Deno: {
      env: { get(name) { assert.equal(name, 'SUPABASE_URL'); return projectUrl; } },
      serve(callback) { handler = callback; },
    },
    fetch() { assert.fail('Bootstrap maintenance hold attempted a network request'); },
    require() { assert.fail('Bootstrap maintenance hold imported a module'); },
  });
  return (method) => handler(new Proxy({ method }, {
    get(request, property) {
      assert.equal(property, 'method', 'Bootstrap maintenance hold read client data');
      return request.method;
    },
  }));
}

test('each canonical staging POST is held before body, credentials or network', async () => {
  for (const origin of [stageOrigin, `${stageOrigin}/`]) {
    const response = createHandler(origin)('POST');
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      code: 'CHAT_MAINTENANCE_HELD', error: 'CHAT_MAINTENANCE_HELD', retryable: true,
    });
  }
});

test('only OPTIONS and POST have explicit native ingress behavior', async () => {
  const invoke = createHandler(stageOrigin);
  const preflight = invoke('OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
  assert.equal(await preflight.text(), '');
  const response = invoke('GET');
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'POST, OPTIONS');
  assert.equal((await response.json()).code, 'METHOD_NOT_ALLOWED');
});

test('unattested target fails closed without revealing runtime values', async () => {
  for (const origin of [undefined, 'not-a-url', 'https://other-project.supabase.co',
    `${stageOrigin}.other.invalid`, `${stageOrigin}/functions/v1`, `${stageOrigin}?client=spoof`,
    'http://xsgzxadwuxuziubglvps.supabase.co', 'https://caller@xsgzxadwuxuziubglvps.supabase.co']) {
    const response = createHandler(origin)('POST');
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      code: 'CHAT_MAINTENANCE_TARGET_UNVERIFIED', error: 'CHAT_MAINTENANCE_TARGET_UNVERIFIED', retryable: false,
    });
  }
});
