/* global __dirname */
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const directory = 'file:///fixture-cache/';
const at = 'https://synthetic.invalid/private-media';
const clone = (value) => structuredClone(value);

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

function fixture({ files = new Map(), manifests = new Map() } = {}) {
  let session = { userId: 'alice', generation: 'auth-epoch-1', authenticated: true };
  let epoch = 1;
  const writes = [];
  const hooks = {};
  const auth = { snapshot: () => session, subscribe: () => () => {} };
  const fileSystem = {
    cacheDirectory: directory,
    FileSystemSessionType: { FOREGROUND: 1 },
    async getInfoAsync(uri) {
      return files.has(uri) ? { exists: true, size: 64, isDirectory: files.get(uri) === 'dir' } : { exists: false };
    },
    async makeDirectoryAsync(uri) { files.set(uri, 'dir'); },
    async readDirectoryAsync(uri) {
      return [...files.keys()].filter((entry) => entry.startsWith(uri) && entry !== uri)
        .map((entry) => entry.slice(uri.length)).filter((name) => !name.includes('/'));
    },
    async deleteAsync(uri) {
      await hooks.delete?.(uri);
      files.delete(uri);
    },
    async moveAsync({ from, to }) {
      if (!files.has(from)) throw new Error('missing synthetic file');
      files.set(to, files.get(from));
      files.delete(from);
    },
    async copyAsync({ from, to }) {
      if (!files.has(from)) throw new Error('missing synthetic file');
      await hooks.copy?.(from, to);
      files.set(to, files.get(from));
    },
    async downloadAsync(uri, target) {
      assert.equal(uri, at);
      const status = (await hooks.download?.(target)) ?? 200;
      files.set(target, 'synthetic media');
      return { status, uri: target };
    },
  };
  const persist = async (key, data) => {
    await hooks.write?.(key, data);
    writes.push(clone(data));
    manifests.set(key, clone(data));
  };
  const modules = new Map();
  const mocks = {
    'expo-file-system/legacy': fileSystem,
    'expo-file-system': {
      File: class FixtureFile {
        constructor(uri) { this.uri = uri; }
        moveSync(target) {
          hooks.promote?.(this.uri, target.uri);
          if (!files.has(this.uri)) throw new Error('missing synthetic file');
          files.set(target.uri, files.get(this.uri));
          files.delete(this.uri);
        }
      },
    },
    'expo-crypto': {
      randomUUID,
      CryptoDigestAlgorithm: { SHA256: 'sha256' },
      async digestStringAsync(algo, value) { return createHash(algo).update(value).digest('hex'); },
    },
    '@/lib/offline/core': {
      readOfflineData: async (key) => clone(manifests.get(key) ?? null),
      async readOfflineDataStrict(key) {
        await hooks.read?.(key);
        return clone(manifests.get(key) ?? null);
      },
      writeOfflineEnvelope: async (...args) => { try { await persist(...args); } catch { /* best effort */ } },
      writeOfflineEnvelopeStrict: persist,
    },
    '@/lib/supabase': {
      supabase: { auth: { async getSession() { return { data: { session: session ? { user: { id: session.userId } } : null } }; } } },
    },
    '@/lib/auth/application-chat-owner': { getApplicationChatSession: () => ({ owner: auth }) },
  };
  function load(file) {
    const absolute = path.resolve(root, file.endsWith('.ts') ? file : file + '.ts');
    if (modules.has(absolute)) return modules.get(absolute).exports;
    const { outputText } = ts.transpileModule(readFileSync(absolute, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const module = { exports: {} };
    modules.set(absolute, module);
    compileFunction(outputText, ['require', 'module', 'exports'], { filename: absolute })((request) => {
      if (Object.hasOwn(mocks, request)) return mocks[request];
      if (request.startsWith('@/')) return load(request.slice(2));
      if (request.startsWith('.')) return load(path.join(path.dirname(absolute), request));
      throw new Error('Unexpected synthetic fixture dependency: ' + request);
    }, module, module.exports);
    return module.exports;
  }
  return {
    load, files, manifests, writes, hooks,
    switchOwner(owner) {
      session = owner ? { userId: owner, generation: 'auth-epoch-' + ++epoch, authenticated: true } : null;
    },
  };
}

const startAttachment = (store, extras = {}) => store.cacheOfflineAttachment({
  sourceKey: 'photo-or-voice', remoteUri: at, category: 'audio', fileName: 'clip.m4a', ...extras,
});
const countEntries = (env) => [...env.manifests.values()].flatMap(Object.values).length;
const mediaFiles = (env) => [...env.files.values()].filter((entry) => entry !== 'dir');

test('R1: an in-flight attachment must leave no file, manifest entry, or usable URI after owner cleanup', async () => {
  const env = fixture();
  const store = env.load('lib/offline/attachment-file-store');
  const downloading = deferred(), release = deferred();
  env.hooks.download = async () => { downloading.resolve(); await release.promise; };
  const pending = startAttachment(store);
  await downloading.promise;
  env.switchOwner(null);
  await store.clearOfflineAttachmentsForOwner('alice');
  assert.equal(countEntries(env), 0);
  release.resolve();
  const result = await pending;
  assert.deepEqual({ result, manifestEntries: countEntries(env), files: mediaFiles(env) }, {
    result: null, manifestEntries: 0, files: [],
  });
});

test('authorized attachment survives restart and another account cannot resolve its key', async () => {
  const env = fixture();
  const store = env.load('lib/offline/attachment-file-store');
  const uri = await startAttachment(store);
  assert.ok(uri?.endsWith('.m4a'));
  const restarted = fixture(env);
  const reopened = restarted.load('lib/offline/attachment-file-store');
  assert.equal(await reopened.findOfflineAttachment('photo-or-voice'), uri);
  restarted.switchOwner('bob');
  assert.equal(await reopened.findOfflineAttachment('owner/alice/photo-or-voice'), null);
  assert.equal(await startAttachment(reopened, { sourceKey: 'owner/alice/photo-or-voice' }), null);
  await reopened.clearOfflineAttachmentsForOwner('bob');
  assert.equal(restarted.files.get(uri), 'synthetic media');
});

test('A → B → A never shares a retired transfer or lets it remove a new completion', async () => {
  const env = fixture();
  const store = env.load('lib/offline/attachment-file-store');
  const downloading = deferred(), release = deferred();
  env.hooks.download = async () => { downloading.resolve(); await release.promise; };
  const old = startAttachment(store);
  await downloading.promise;
  env.switchOwner('bob');
  await store.clearOfflineAttachmentsForOwner('alice');
  env.switchOwner('alice');
  env.hooks.download = undefined;
  const fresh = await startAttachment(store);
  assert.ok(fresh);
  release.resolve();
  assert.equal(await old, null);
  assert.equal(await store.findOfflineAttachment('photo-or-voice'), fresh);
  assert.deepEqual(mediaFiles(env), ['synthetic media']);
});

test('invalidation during a manifest commit rejects publication even when index rollback is unavailable', async () => {
  const env = fixture();
  const store = env.load('lib/offline/attachment-file-store');
  const committing = deferred(), release = deferred();
  env.hooks.write = async () => { committing.resolve(); await release.promise; };
  const old = startAttachment(store);
  await committing.promise;
  env.switchOwner('bob');
  env.hooks.write = async () => { throw new Error('synthetic index unavailable'); };
  release.resolve();
  assert.equal(await old, null);
  assert.deepEqual(mediaFiles(env), []);
  const restarted = fixture(env);
  const reopened = restarted.load('lib/offline/attachment-file-store');
  assert.equal(await reopened.findOfflineAttachment('photo-or-voice'), null);
});

test('failed stage deletion stays inaccessible, then startup sweeps the orphan without deleting other files', async () => {
  const env = fixture();
  const store = env.load('lib/offline/attachment-file-store');
  const downloading = deferred(), release = deferred();
  env.hooks.download = async () => { downloading.resolve(); await release.promise; };
  env.hooks.delete = async () => { throw new Error('synthetic file busy'); };
  const pending = startAttachment(store);
  await downloading.promise;
  env.switchOwner(null);
  await store.clearOfflineAttachmentsForOwner('alice');
  release.resolve();
  assert.equal(await pending, null);
  assert.equal(countEntries(env), 0);
  const abandoned = [...env.files.keys()].find((file) => file.endsWith('.part'));
  assert.ok(abandoned);
  const unrelated = directory + 'other-app-owned-file.txt';
  env.files.set(unrelated, 'other');
  const restarted = fixture(env);
  await restarted.load('lib/offline/attachment-file-store').recoverOfflineAttachmentFiles();
  assert.equal(restarted.files.has(abandoned), false);
  assert.equal(restarted.files.get(unrelated), 'other');
});

test('expired HTTP response, failed writes, and failed promotion never report a committed attachment', async () => {
  for (const failure of ['HTTP', 'manifest', 'native file']) {
    const env = fixture();
    const store = env.load('lib/offline/attachment-file-store');
    if (failure === 'HTTP') env.hooks.download = async () => 403;
    if (failure === 'manifest') env.hooks.write = async () => { throw new Error('ENOSPC'); };
    if (failure === 'native file') env.hooks.promote = () => { throw new Error('ENOSPC'); };
    assert.equal(await startAttachment(store), null, failure);
    assert.equal(await store.findOfflineAttachment('photo-or-voice'), null, failure);
    assert.equal(countEntries(env), 0, failure);
    assert.deepEqual(mediaFiles(env), [], failure);
  }
});

test('category cleanup invalidates in-flight writes and preserves an unrelated committed attachment', async () => {
  const env = fixture();
  const store = env.load('lib/offline/attachment-file-store');
  const document = await startAttachment(store, { sourceKey: 'document', category: 'document' });
  const copying = deferred(), release = deferred();
  const source = directory + 'retained-send-draft';
  env.files.set(source, 'retained send draft');
  env.hooks.copy = async () => { copying.resolve(); await release.promise; };
  const audio = store.persistOfflineAttachmentCopy({
    sourceKey: 'voice', localUri: source, ownerUserId: 'alice', category: 'audio',
  });
  await copying.promise;
  await store.clearOfflineAttachments('audio');
  await store.clearOfflineAttachments('audio');
  release.resolve();
  assert.equal(await audio, null);
  assert.equal(await store.findOfflineAttachment('voice'), null);
  assert.equal(await store.findOfflineAttachment('document'), document);
  assert.equal(env.files.get(source), 'retained send draft');
});

test('unknown historical attachment paths are never adopted or physically deleted', async () => {
  const strangerPath = directory + 'cloud-imported-document.pdf';
  const key = 'owner/alice/history';
  const env = fixture({
    files: new Map([[strangerPath, 'unverified media']]),
    manifests: new Map([['offline:attachment-file-store:v1', {
      [key]: { localUri: strangerPath, category: 'document', sourceKey: key },
    }]]),
  });
  const store = env.load('lib/offline/attachment-file-store');
  assert.equal(await store.findOfflineAttachment('history'), null);
  await store.clearOfflineAttachmentsForOwner('alice');
  assert.equal(countEntries(env), 0);
  assert.equal(env.files.get(strangerPath), 'unverified media');
});

for (const family of ['Image', 'Video']) {
  test(`${family}: cached bytes are session-scoped, and late native completion is retired`, async () => {
    const env = fixture();
    const store = env.load(`lib/offline/${family.toLowerCase()}-store`);
    const cache = store[`cacheOffline${family}`], find = store[`getOffline${family}Uri`];
    const downloading = deferred(), release = deferred();
    env.hooks.download = async () => { downloading.resolve(); await release.promise; };
    const old = cache('legacy', at);
    await downloading.promise;
    assert.equal(await find('legacy'), null);
    env.switchOwner('bob');
    await store[`clearOffline${family}sForOwner`]('alice');
    assert.equal(await cache('owner/alice/legacy', at), null);
    env.hooks.download = undefined;
    const current = await cache('legacy', at);
    assert.ok(current);
    release.resolve();
    assert.equal(await old, null);
    assert.equal(await find('legacy'), current);
    assert.equal(countEntries(env), 1);
    assert.deepEqual(mediaFiles(env), ['synthetic media']);
  });
}

test('documents shared image resolver withholding a remote avatar while the chat session is suspended', async () => {
  const env = fixture();
  const images = env.load('lib/offline/image-store');
  env.hooks.download = async () => 403;

  // Explore and Circle consumers also use this shared resolver. This records
  // the current behavior; it does not decide the desired non-Chat policy.
  assert.equal(await images.resolveOfflineImageUri('circle-pick:fixture', at), at);
  env.switchOwner(null);
  assert.equal(await images.resolveOfflineImageUri('circle-pick:fixture', at), null);
});

test('an image read and subsequent local copy cannot cancel or replace a concurrent valid download', async () => {
  const env = fixture();
  const store = env.load('lib/offline/image-store');
  const downloading = deferred(), release = deferred();
  env.hooks.download = async () => { downloading.resolve(); await release.promise; };
  const downloader = store.cacheOfflineImage('same-photo', at);
  await downloading.promise;
  assert.equal(await store.getOfflineImageUri('same-photo'), null);

  const source = directory + 'synthetic-picker.jpg';
  env.files.set(source, 'authorized original');
  const copied = await store.persistOfflineImageCopy('same-photo', source, at);
  assert.ok(copied);
  release.resolve();
  assert.equal(await downloader, copied);
  assert.equal(await store.getOfflineImageUri('same-photo'), copied);
  assert.equal(countEntries(env), 1);
  assert.equal(env.files.get(copied), 'authorized original');
  assert.equal(env.files.get(source), 'authorized original');
  assert.equal([...env.files.keys()].filter((file) => file.endsWith('.part')).length, 0);
});

test('a historical video is readable only by its real owner and mismatched aliases cannot be adopted', async () => {
  const bobKey = 'owner/bob/older-video';
  const digest = createHash('sha256').update(bobKey).digest('hex');
  const bobPath = directory + 'offline-videos/' + digest + '.mp4';
  const aliceKey = 'owner/alice/older-video';
  const unrelated = directory + 'unverified-legacy.mp4';
  const interruptedKey = 'owner/alice/interrupted';
  const interruptedHash = createHash('sha256').update(interruptedKey).digest('hex');
  const interruptedPath = directory + 'offline-videos/private-media-v1/' + interruptedHash + '.' + randomUUID() + '.mp4';
  const env = fixture({
    files: new Map([[bobPath, 'legitimate legacy bytes'], [unrelated, 'unproven bytes']]),
    manifests: new Map([['offline:video-store:v1', {
      [bobKey]: bobPath,
      [aliceKey]: { sourceKey: aliceKey, localUri: bobPath },
      [interruptedKey]: { sourceKey: interruptedKey, localUri: interruptedPath },
      'owner/alice/unknown': { sourceKey: 'owner/alice/unknown', localUri: unrelated },
    }]]),
  });
  const store = env.load('lib/offline/video-store');
  await store.primeOfflineVideoStore();
  assert.equal(store.peekOfflineVideoUri('alice', 'interrupted'), null);
  assert.equal(await store.getOfflineVideoUri('older-video'), null);
  assert.equal(await store.getOfflineVideoUri(bobKey), null);
  assert.equal(await store.persistOfflineVideoCopy('alternate', bobPath), null);
  assert.equal(await store.getOfflineVideoUri('unknown'), null);
  await store.clearOfflineVideosForOwner('alice');
  assert.equal(env.files.get(unrelated), 'unproven bytes');

  env.switchOwner('bob');
  assert.equal(await store.getOfflineVideoUri('older-video'), bobPath);
  assert.equal(env.files.get(bobPath), 'legitimate legacy bytes');
  assert.equal(countEntries(env), 1);
});
