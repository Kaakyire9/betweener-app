/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const compiled = new Map();
const ownerId = 'owner', peerId = 'peer';
const message = {
  id: '16100000-0000-4000-8000-000000000001',
  senderId: peerId,
  type: 'image',
  isViewOnce: true,
  encryptedMedia: true,
};
const anotherMessage = { ...message, id: '16100000-0000-4000-8000-000000000002' };
const cacheRoot = 'file:///chat-private-fixture/';
const available = (data = [1, 2, 3]) => new Response(new Uint8Array(data));
const claim = { signedUrl: 'https://synthetic.invalid/view-once', senderPublicKey: 'sender-pk', mimeType: 'image/jpeg' };

function deferred() {
  let resolve;
  const promise = new Promise((finish) => { resolve = finish; });
  return { promise, resolve };
}

function createFixture({
  fetchMedia = async () => available(),
  writeMedia = async () => {},
  decryptMedia = async () => new Uint8Array([4, 5, 6]),
  claimMedia,
  files = new Map(),
  failDelete = () => false,
} = {}) {
  const state = [];
  const effects = [];
  let cursor = 0;
  let pendingEffects = [];
  const useEffect = (setup, deps) => {
    const index = cursor++;
    const previous = effects[index];
    if (previous?.deps && deps && deps.every((dep, at) => dep === previous.deps[at])) return;
    pendingEffects.push(() => {
      previous?.cleanup?.();
      effects[index] = { deps, cleanup: setup() };
    });
  };
  const useMemo = (compute, deps) => {
    const index = cursor++;
    const previous = state[index];
    if (previous?.deps && deps?.every((dep, at) => dep === previous.deps[at])) return previous.value;
    const value = compute();
    state[index] = { deps, value };
    return value;
  };
  const appListeners = new Set();
  const appState = {
    currentState: 'active',
    addEventListener(_event, listener) {
      appListeners.add(listener);
      return { remove: () => appListeners.delete(listener) };
    },
  };
  let session = { userId: ownerId, generation: 'A-1' };
  const sessionListeners = new Set();
  const owner = {
    snapshot: () => session,
    subscribe(listener) {
      sessionListeners.add(listener);
      return () => sessionListeners.delete(listener);
    },
    accessToken(expected) {
      if (expected !== session) throw new Error('retired');
      return 'synthetic-token';
    },
  };
  const reads = [], alerts = [], writes = [], viewed = {}, claims = [], directories = new Set([cacheRoot]);
  const attempts = new Map();
  const result = { data: { public_key: 'peer-pk' }, error: null };
  const query = {
    select: () => query, eq: () => query, update: () => query,
    maybeSingle: async () => result,
  };
  const dataClient = { from: () => query };
  let props = {
    currentUserId: ownerId, conversationId: peerId,
    renderedMessages: [message], pinnedMessageIds: [],
    setShowReactions() {}, viewOnceStatusRef: { current: viewed },
    setViewOnceStatus() {}, _chatMediaBucket: 'fixture',
  };
  const mocks = {
    react: {
      useEffect, useLayoutEffect: useEffect,
      useCallback: (callback, deps) => useMemo(() => callback, deps),
      useMemo,
      useRef: (value) => {
        const index = cursor++;
        return state[index] ??= { current: value };
      },
      useState: (initial) => {
        const index = cursor++;
        const entry = state[index] ??= { value: initial };
        return [entry.value, (next) => {
          entry.value = typeof next === 'function' ? next(entry.value) : next;
        }];
      },
    },
    'react-native': {
      AppState: appState,
      Alert: { alert: (...args) => alerts.push(args) },
      Keyboard: { dismiss() {} },
      Platform: { OS: 'ios' },
    },
    'expo-haptics': { selectionAsync: async () => {} },
    'expo-screen-capture': {
      isAvailableAsync: async () => true,
      preventScreenCaptureAsync: async () => {},
      allowScreenCaptureAsync: async () => {},
      enableAppSwitcherProtectionAsync: async () => {},
      disableAppSwitcherProtectionAsync: async () => {},
    },
    'expo-crypto': { randomUUID },
    'expo-file-system/legacy': {
      cacheDirectory: cacheRoot,
      EncodingType: { Base64: 'base64' },
      getInfoAsync: async (uri) => ({ exists: directories.has(uri) || files.has(uri) }),
      makeDirectoryAsync: async (uri) => { directories.add(uri); },
      readDirectoryAsync: async (uri) => [...files.keys()]
        .filter((entry) => entry.startsWith(uri)).map((entry) => entry.slice(uri.length).split('/')[0]),
      deleteAsync: async (uri) => {
        if (failDelete(uri)) throw new Error('synthetic delete failure');
        for (const entry of files.keys()) {
          if (entry === uri || (uri.endsWith('/') && entry.startsWith(uri))) files.delete(entry);
        }
        directories.delete(uri);
      },
      writeAsStringAsync: async (uri, data) => {
        writes.push(uri);
        await writeMedia(uri);
        files.set(uri, data);
      },
    },
    'tweetnacl-util': { encodeBase64: (bytes) => Buffer.from(bytes).toString('base64') },
    '@/lib/supabase': { supabase: dataClient, createSessionBoundDataClient: (accessToken) => {
      accessToken();
      return dataClient;
    } },
    '@/lib/auth/application-chat-owner': { getApplicationChatSession: () => ({ owner }) },
    '@/lib/chat/attachment-lifecycle': {
      createViewOnceOpenAttemptId: randomUUID,
      prepareViewOnceAttachment: async (id) => {
        claims.push(id);
        return claimMedia ? claimMedia(id) : claim;
      },
    },
    '@/lib/chat/local/chat-db': { ChatRepository: {
      async getViewOnceStatuses(_owner, ids) {
        return ids.flatMap((id) => {
          const attempt = attempts.get(id);
          if (!attempt && !viewed[id]) return [];
          return [{
            message_id: id,
            viewed_by_me: viewed[id]?.viewedByMe ? 1 : 0,
            viewed_by_peer: viewed[id]?.viewedByPeer ? 1 : 0,
            open_attempt_id: attempt?.attemptId ?? null,
            open_attempt_expires_at: attempt?.expiresAt ?? null,
          }];
        });
      },
      async getOrCreateViewOnceOpenAttempt(_owner, _thread, id, attemptId, expiresAt) {
        const existing = attempts.get(id);
        if (existing && Date.parse(existing.expiresAt) > Date.now()) return existing;
        const attempt = { attemptId, expiresAt };
        attempts.set(id, attempt);
        return attempt;
      },
      async completeViewOnceOpenAttempt(_owner, _thread, id, attemptId) {
        if (attempts.get(id)?.attemptId !== attemptId) return false;
        attempts.delete(id);
        return true;
      },
      async upsertViewOnceStatuses(...args) { reads.push(args); },
    } },
    '@/lib/e2ee': {
      getOrCreateDeviceKeypair: async () => ({ publicKeyB64: 'device-pk', secretKeyB64: 'fixture', secretKey: new Uint8Array() }),
      decryptMediaBytes: decryptMedia,
    },
  };
  const modules = new Map();
  function load(file) {
    const filename = path.resolve(root, file.endsWith('.ts') ? file : `${file}.ts`);
    if (modules.has(filename)) return modules.get(filename).exports;
    if (!compiled.has(filename)) {
      const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      });
      compiled.set(filename, compileFunction(outputText, ['require', 'module', 'exports', 'fetch'], { filename }));
    }
    const module = { exports: {} };
    modules.set(filename, module);
    const requireFixture = (id) => {
      if (Object.hasOwn(mocks, id)) return mocks[id];
      if (id.startsWith('@/')) return load(id.slice(2));
      if (id.startsWith('.')) return load(path.resolve(path.dirname(filename), id));
      throw new Error(`Unexpected view-once dependency ${id}`);
    };
    compiled.get(filename)(requireFixture, module, module.exports, fetchMedia);
    return module.exports;
  }
  const { useChatThreadMessageUi: invokeThreadUi } = load('lib/chat/hooks/use-chat-thread-message-ui');
  return {
    alerts, claims, files, reads, viewed, writes,
    sweep: () => load('lib/chat/attachments/view-once-playback-files').sweepViewOncePlaybackFiles(),
    render(next = {}) {
      props = { ...props, ...next };
      cursor = 0;
      pendingEffects = [];
      const ui = invokeThreadUi(props);
      pendingEffects.forEach((effect) => effect());
      return ui;
    },
    setSession(next) {
      session = next;
      sessionListeners.forEach((listener) => listener());
    },
    setAppState(next) {
      appState.currentState = next;
      appListeners.forEach((listener) => listener(next));
    },
    unmount() {
      effects.forEach((effect) => effect.cleanup?.());
    },
  };
}

test('closing during a synthetic view-once fetch without unmounting prevents plaintext creation', async () => {
  const started = deferred();
  const finish = deferred();
  const fixture = createFixture({
    fetchMedia: (_uri, options) => { started.resolve(options?.signal); return finish.promise; },
  });
  const open = fixture.render().openViewOnceMessage(message);
  const signal = await started.promise;
  assert.notEqual(fixture.viewed[message.id]?.viewedByMe, true);
  await fixture.render().closeViewOnceMessage();
  finish.resolve(available());
  await open;
  assert.equal(fixture.render().viewOnceModalMessage, null);
  assert.equal(fixture.render().viewOnceMediaUri, null);
  assert.deepEqual(fixture.writes, []);
  assert.equal(fixture.files.size, 0);
  assert.equal(signal?.aborted, true);
});

test('authorized playback publishes a unique file and removes it on backgrounding', async () => {
  const fixture = createFixture();
  await fixture.render().openViewOnceMessage(message);
  const ui = fixture.render();
  assert.equal(ui.viewOnceModalMessage, message);
  assert.equal(ui.viewOnceDecrypting, false);
  assert.match(ui.viewOnceMediaUri, /chat-view-once\/[a-f0-9-]+\.jpg$/);
  assert.equal(fixture.files.get(ui.viewOnceMediaUri), 'BAUG');
  await fixture.sweep();
  assert.equal(fixture.files.has(ui.viewOnceMediaUri), true);
  fixture.setAppState('background');
  assert.equal(fixture.render().viewOnceMediaUri, null);
  assert.equal(fixture.files.has(ui.viewOnceMediaUri), false);
  assert.equal(fixture.viewed[message.id]?.viewedByMe, true);
});

test('late writes only dispose their old reserved file and leave a newly opened viewer intact', async () => {
  const started = deferred();
  const finish = deferred();
  let writeCount = 0;
  const fixture = createFixture({
    async writeMedia(uri) {
      if (++writeCount === 1) { started.resolve(uri); await finish.promise; }
    },
  });
  const oldOpen = fixture.render().openViewOnceMessage(message);
  const retired = await started.promise;
  assert.equal(fixture.render().viewOnceMediaUri, null);
  await fixture.render().openViewOnceMessage(anotherMessage);
  assert.deepEqual(fixture.claims, [message.id]);
  await fixture.render().closeViewOnceMessage();

  await fixture.render().openViewOnceMessage(anotherMessage);
  const active = fixture.render().viewOnceMediaUri;
  assert.ok(active);
  finish.resolve();
  await oldOpen;

  assert.notEqual(retired, active);
  assert.equal(fixture.files.has(retired), false);
  assert.equal(fixture.files.has(active), true);
  assert.equal(fixture.render().viewOnceModalMessage, anotherMessage);
  assert.equal(fixture.render().viewOnceMediaUri, active);
  await fixture.render().closeViewOnceMessage();
  assert.equal(fixture.files.size, 0);
});

test('A to B to A during decryption leaves no stale plaintext and wipes temporary bytes', async () => {
  const started = deferred();
  const finish = deferred();
  const plain = new Uint8Array([4, 5, 6]);
  const fixture = createFixture({
    decryptMedia({ cipherBytes }) { started.resolve(cipherBytes); return finish.promise; },
  });
  const open = fixture.render().openViewOnceMessage(message);
  const cipher = await started.promise;
  fixture.setSession({ userId: 'another-owner', generation: 'B-1' });
  fixture.render({ currentUserId: 'another-owner' });
  fixture.setSession({ userId: ownerId, generation: 'A-2' });
  fixture.render({ currentUserId: ownerId });
  finish.resolve(plain);
  await open;
  assert.deepEqual([...cipher], [0, 0, 0]);
  assert.deepEqual([...plain], [0, 0, 0]);
  assert.equal(fixture.render().viewOnceModalMessage, null);
  assert.deepEqual(fixture.writes, []);
  assert.equal(fixture.files.size, 0);
  assert.equal(fixture.alerts.length, 0);
});

test('a late claim stays resumable without projecting plaintext or a false completed view', async () => {
  for (const departure of ['dismiss', 'thread-change', 'logout', 'unmount']) {
    const started = deferred();
    const finish = deferred();
    const fixture = createFixture({
      claimMedia() { started.resolve(); return finish.promise; },
      fetchMedia() { assert.fail('a retired claim must never start media access'); },
    });
    const open = fixture.render().openViewOnceMessage(message);
    await started.promise;
    if (departure === 'dismiss') await fixture.render().closeViewOnceMessage();
    if (departure === 'thread-change') fixture.render({ conversationId: 'new-thread' });
    if (departure === 'logout') fixture.setSession(null);
    if (departure === 'unmount') fixture.unmount();
    finish.resolve(claim);
    await open;
    assert.deepEqual(fixture.writes, [], departure);
    assert.equal(fixture.alerts.length, 0, departure);
    assert.equal(fixture.reads.length, 0, departure);
  }
});

test('unsupported or expired signed reads do not leave a playback file', async () => {
  const fixture = createFixture({ fetchMedia: async () => new Response(null, { status: 403 }) });
  await fixture.render().openViewOnceMessage(message);
  assert.notEqual(fixture.viewed[message.id]?.viewedByMe, true);
  assert.equal(fixture.render().viewOnceModalMessage, null);
  assert.deepEqual(fixture.writes, []);
  assert.equal(fixture.alerts.length, 1);
});

test('the canonical already-consumed response cannot replay media', async () => {
  const fixture = createFixture({
    async claimMedia() { throw new Error('view_once_already_consumed'); },
    fetchMedia() { assert.fail('a consumed send cannot start media access'); },
  });
  await fixture.render().openViewOnceMessage(message);
  await fixture.render().openViewOnceMessage(message);
  assert.deepEqual(fixture.claims, [message.id]);
  assert.equal(fixture.viewed[message.id]?.viewedByMe, true);
  assert.equal(fixture.render().viewOnceMediaUri, null);
  assert.deepEqual(fixture.writes, []);
  assert.deepEqual(fixture.alerts, [['View once', 'This media has already been viewed.']]);
});

test('a native storage error after writing partial data retires the file and never publishes a URI', async () => {
  const files = new Map();
  const fixture = createFixture({
    files,
    async writeMedia(uri) {
      files.set(uri, 'simulated interrupted plaintext');
      throw new Error('ENOSPC');
    },
  });
  await fixture.render().openViewOnceMessage(message);
  assert.equal(fixture.render().viewOnceMediaUri, null);
  assert.equal(files.size, 0);
  assert.equal(fixture.alerts.length, 1);
  assert.notEqual(fixture.viewed[message.id]?.viewedByMe, true);
});

test('a failed delete scrubs plaintext and restart sweeps abandoned owned files only', async () => {
  const files = new Map();
  const fixture = createFixture({ files, failDelete: () => true });
  await fixture.render().openViewOnceMessage(message);
  const uri = fixture.render().viewOnceMediaUri;
  assert.ok(uri && files.get(uri));
  await fixture.render().closeViewOnceMessage();
  await fixture.render().closeViewOnceMessage();
  assert.equal(fixture.render().viewOnceMediaUri, null);
  assert.equal(files.get(uri), '');

  const legacy = `${cacheRoot}viewonce-${message.id}.jpg`;
  const stranded = `${cacheRoot}chat-view-once/${anotherMessage.id}.mp4`;
  const unrelated = `${cacheRoot}offline-attachments/other-family.m4a`;
  files.set(legacy, 'old fixture');
  files.set(stranded, 'interrupted fixture');
  files.set(unrelated, 'other family data');
  const restarted = createFixture({ files });
  await restarted.sweep();
  assert.deepEqual([...files.keys()], [unrelated]);
});
