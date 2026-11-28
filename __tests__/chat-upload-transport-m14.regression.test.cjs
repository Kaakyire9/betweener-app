/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const compile = (filename) => ts.transpileModule(
  fs.readFileSync(path.join(__dirname, '..', filename), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } },
).outputText;

const policy = compile('lib/chat/transfer/chat-upload-policy.ts');
const transport = compile('lib/chat/transfer/chat-upload-transport.ts');
const maintenance = compile('lib/chat/chat-maintenance.ts');
const evaluate = (source, dependencies, env = {}) => {
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module, exports: module.exports, URL, process: { env },
    require: (name) => {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected fixture dependency ${name}`);
      return dependencies[name];
    },
  });
  return module.exports;
};

const uploadPolicy = evaluate(policy, {});
const stagingUrl = 'https://fixture-staging.invalid';
const productionUrl = 'https://fixture-production.invalid';
const uploadEndpoint = '/storage/v1/upload/resumable';
const storeKey = 'chat:tus-upload-urls:v1';
const request = {
  bucket: 'chat-media-staging',
  objectPath: 'fixture-owner/fixture-peer/fixture-message/fixture-photo.jpg',
  localUri: 'file:///fixtures/staged-photo.jpg',
  fileName: 'staged-photo.jpg',
  contentType: 'image/jpeg',
  byteSize: 512,
  ownerUserId: 'fixture-owner',
  accessToken: 'fixture-token',
  getAccessToken: () => 'fixture-token',
  anonKey: 'fixture-anon',
  supabaseUrl: stagingUrl,
};

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

const tick = () => new Promise((resolve) => setImmediate(resolve));
const createTransport = ({
  info = { exists: true, isDirectory: false, size: 1024 },
  initialStore = new Map(),
  lookup,
  forcedRequestUrl,
  runtimeUrl = stagingUrl,
} = {}) => {
  const uploads = [];
  const network = [];
  class FixtureUpload {
    constructor(source, options) {
      this.source = source;
      this.options = options;
      this.abortCalls = [];
      this.started = false;
      uploads.push(this);
    }
    async findPreviousUploads() {
      if (lookup) return lookup();
      return this.options.urlStorage.findUploadsByFingerprint(await this.options.fingerprint());
    }
    resumeFromPreviousUpload(previous) {
      this.resumed = previous;
    }
    start() {
      this.started = true;
      const url = forcedRequestUrl ?? this.resumed?.uploadUrl ?? this.options.endpoint;
      const headers = {};
      try {
        this.options.onBeforeRequest({
          getURL: () => url,
          setHeader: (name, value) => { headers[name] = value; },
        });
        network.push({ url, headers, size: this.options.uploadSize });
      } catch (error) {
        this.options.onError(error);
      }
    }
    async abort(terminate) {
      this.abortCalls.push(terminate);
      // The SDK stops its requests without settling its success/error callbacks.
    }
    async checkpoint(url) {
      return this.options.urlStorage.addUpload(await this.options.fingerprint(), {
        uploadUrl: url, creationTime: new Date().toISOString(),
      });
    }
  }

  const result = evaluate(transport, {
    '@react-native-async-storage/async-storage': {
      async getItem(key) { return initialStore.get(key) ?? null; },
      async setItem(key, value) { initialStore.set(key, value); },
    },
    'expo-file-system/legacy': { async getInfoAsync() { return info; } },
    'tus-js-client': { Upload: FixtureUpload, defaultOptions: { onShouldRetry: () => true } },
    '@/lib/chat/transfer/chat-upload-policy': uploadPolicy,
    '@/lib/chat/chat-maintenance': evaluate(maintenance, {}, { EXPO_PUBLIC_SUPABASE_URL: runtimeUrl }),
  }, { EXPO_PUBLIC_SUPABASE_URL: runtimeUrl });
  return { client: result.ChatUploadTransport, uploads, network };
};

test('cancellation settles a pending upload and cannot start it after late checkpoint discovery', async () => {
  const discovery = deferred();
  const { client, uploads, network } = createTransport({ lookup: () => discovery.promise });
  const attempt = client.upload(request);
  const rejected = assert.rejects(attempt, /chat_upload_cancelled/);
  await tick();
  assert.equal(await client.cancel(request), true);
  await rejected;
  discovery.resolve([]);
  await tick();
  assert.equal(uploads[0].started, false);
  assert.deepEqual(uploads[0].abortCalls, [false]);
  assert.equal(network.length, 0);
});

test('duplicate uploads share the same operation and use inspected file size', async () => {
  const { client, uploads, network } = createTransport();
  const first = client.upload(request);
  const second = client.upload(request);
  await tick();
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].options.headers.authorization, undefined);
  assert.equal(network[0].size, 1024);
  assert.equal(network[0].headers.apikey, request.anonKey);
  uploads[0].options.onSuccess();
  assert.equal((await first).objectPath, request.objectPath);
  assert.equal((await second).objectPath, request.objectPath);
});

test('an interrupted upload resumes from the same checkpoint after a fresh transport process', async () => {
  const store = new Map();
  const before = createTransport({ initialStore: store });
  const url = `${stagingUrl}${uploadEndpoint}/fixture-upload`;
  const original = before.client.upload(request);
  const rejected = assert.rejects(original, /fixture connection interrupted/);
  await tick();
  await before.uploads[0].checkpoint(url);
  before.uploads[0].options.onError(new Error('fixture connection interrupted'));
  await rejected;

  const after = createTransport({ initialStore: store });
  const restarted = after.client.upload(request);
  await tick();
  assert.equal(after.network[0].url, url);
  after.uploads[0].options.onSuccess();
  assert.equal((await restarted).resumed, true);
});

test('only the identified staging maintenance response survives TUS error sanitization', async () => {
  const actualStageOrigin = 'https://xsgzxadwuxuziubglvps.supabase.co';
  const serverHold = {
    originalResponse: {
      getStatus: () => 503,
      getBody: () => JSON.stringify({ code: 'PT503', message: 'CHAT_MAINTENANCE_HELD' }),
    },
  };
  for (const [runtimeUrl, expectedCode] of [
    [actualStageOrigin, 'CHAT_MAINTENANCE_HELD'],
    [productionUrl, 'chat_upload_http_503'],
  ]) {
    const { client, uploads } = createTransport({ runtimeUrl });
    const result = client.upload({ ...request, supabaseUrl: runtimeUrl });
    const rejected = assert.rejects(result, { code: expectedCode, status: 503 });
    await tick();
    assert.equal(uploads[0].options.onShouldRetry(serverHold, 0, {}), runtimeUrl === productionUrl);
    uploads[0].options.onError(serverHold);
    await rejected;
  }
});

test('expired and other-environment checkpoints never receive staging authorization', async () => {
  const fingerprint = uploadPolicy.buildChatUploadFingerprint({ ...request, byteSize: 1024 });
  const initialStore = new Map([[storeKey, JSON.stringify({
    expired: {
      fingerprint, uploadUrl: `${stagingUrl}${uploadEndpoint}/expired`,
      creationTime: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
    },
    otherEnvironment: {
      fingerprint, uploadUrl: `${productionUrl}${uploadEndpoint}/other-project`,
      creationTime: new Date().toISOString(),
    },
  })]]);
  const { client, uploads, network } = createTransport({ initialStore });
  const attempt = client.upload(request);
  await tick();
  assert.equal(network[0].url, `${stagingUrl}${uploadEndpoint}`);
  assert.equal(network[0].headers.Authorization, 'Bearer fixture-token');
  uploads[0].options.onSuccess();
  assert.equal((await attempt).resumed, false);
});

test('an unexpected resumable request destination fails closed before transport authorization', async () => {
  const unexpected = `${productionUrl}${uploadEndpoint}/unexpected`;
  const { client, network } = createTransport({ forcedRequestUrl: unexpected });
  await assert.rejects(client.upload(request), /chat_upload_origin_mismatch/);
  assert.deepEqual(network, []);
});

test('a completion for a retired account cannot become an accepted upload', async () => {
  const { client, uploads, network } = createTransport();
  let current = true;
  const attempt = client.upload({
    ...request,
    getAccessToken: () => {
      if (!current) throw new Error('chat_unauthenticated');
      return request.accessToken;
    },
  });
  const rejected = assert.rejects(attempt, /chat_unauthenticated/);
  await tick();
  assert.equal(network.length, 1);
  current = false;
  uploads[0].options.onSuccess();
  await rejected;
});

test('missing or directory sources cannot start an upload using stale declared size', async () => {
  for (const info of [{ exists: false }, { exists: true, isDirectory: true, size: 32 }]) {
    const { client, uploads } = createTransport({ info });
    await assert.rejects(client.upload(request), /chat_upload_source_unavailable/);
    assert.equal(uploads.length, 0);
  }
});

const uploadConflict = (body) => Object.assign(new Error('Upload returned HTTP 409'), {
  originalResponse: { getStatus: () => 409, getBody: () => body },
});

test('a TUS offset conflict leaves the upload incomplete', async () => {
  const { client, uploads } = createTransport();
  const attempt = client.upload(request);
  const rejected = assert.rejects(attempt, { message: 'chat_upload_http_409', status: 409 });
  await tick();
  uploads[0].options.onError(uploadConflict('The submitted offset does not match the upload offset'));
  await rejected;
});

test('an explicit immutable object conflict reuses the same publication path', async () => {
  const { client, uploads } = createTransport();
  const attempt = client.upload(request);
  await tick();
  uploads[0].options.onError(uploadConflict(JSON.stringify({
    error: 'Duplicate', message: 'The resource already exists',
  })));
  const uploaded = await attempt;
  assert.equal(uploaded.objectPath, request.objectPath);
  assert.equal(uploaded.resumed, true);
});

test('storage authorization failures omit the resumable URL and provider response', async () => {
  const { client, uploads } = createTransport();
  const attempt = client.upload(request);
  const rejected = assert.rejects(attempt, (error) => {
    assert.equal(error.code, 'attachment_upload_not_authorized');
    assert.equal(error.status, 403);
    assert.doesNotMatch(error.message, /fixture-upload-capability|private-provider-detail/);
    assert.equal(error.originalRequest, undefined);
    return true;
  });
  await tick();
  uploads[0].options.onError(Object.assign(
    new Error('Upload failed at https://fixture-staging.invalid/fixture-upload-capability'),
    {
      originalRequest: {},
      originalResponse: { getStatus: () => 403, getBody: () => 'private-provider-detail' },
    },
  ));
  await rejected;
});
