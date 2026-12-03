/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { compileFunction } = require('node:vm');
const { createClient, FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } = require('@supabase/supabase-js');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const alice = '11111111-1111-4111-8111-111111111111';
const bob = '22222222-2222-4222-8222-222222222222';
const peer = '33333333-3333-4333-8333-333333333333';
const aliceSession = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const aliceReturnSession = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const bobSession = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const originalTime = '2026-01-01T12:00:00.000Z';
const expiredTime = '2000-01-01T00:00:00.000Z';
const maintenanceCode = 'CHAT_MAINTENANCE_HELD';
const initialGeneration = {
  generationId: 'f6120000-0000-4000-8000-000000000001',
  targetId: 'f6120000-0000-4000-8000-000000000002',
};
const compiledModuleCache = new Map();

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

function createOfflineLoader(mocks, fetchFixture, timers, fixtureOrigin) {
  const modules = new Map();
  const fixtureProcess = { env: {
    EXPO_PUBLIC_SUPABASE_URL: fixtureOrigin,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture-key',
  } };
  function load(file) {
    const absolute = path.resolve(root, file.endsWith('.ts') ? file : `${file}.ts`);
    if (modules.has(absolute)) return modules.get(absolute).exports;
    if (!compiledModuleCache.has(absolute)) {
      const source = fs.readFileSync(absolute, 'utf8');
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      });
      compiledModuleCache.set(absolute, compileFunction(outputText, [
        'require', 'module', 'exports', '__DEV__', 'setTimeout', 'clearTimeout', 'process', 'fetch',
      ], { filename: absolute }));
    }
    const module = { exports: {} };
    modules.set(absolute, module);
    const requireFixtureDependency = (name) => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith('@/')) return load(name.slice(2));
      if (name.startsWith('.')) return load(path.resolve(path.dirname(absolute), name));
      throw new Error(`Unapproved dependency in isolated Chat fixture: ${name}`);
    };
    // Drive durable retry eligibility and timer delivery independently.
    compiledModuleCache.get(absolute)(
      requireFixtureDependency, module, module.exports, false,
      timers?.schedule ?? (() => 1), timers?.cancel ?? (() => {}), fixtureProcess, fetchFixture,
    );
    return module.exports;
  }
  return load;
}

function createSQLiteAdapter(openDatabase, afterAsyncWrite, forceAsyncTransactions) {
  const adapter = {
    runSync: (sql, ...args) => openDatabase().prepare(sql).run(...args),
    getFirstSync: (sql, ...args) => openDatabase().prepare(sql).get(...args) ?? null,
    getAllSync: (sql, ...args) => openDatabase().prepare(sql).all(...args),
    async runAsync(sql, ...args) {
      const result = adapter.runSync(sql, ...args);
      await afterAsyncWrite(sql);
      return result;
    },
    async getFirstAsync(sql, ...args) { return adapter.getFirstSync(sql, ...args); },
    async getAllAsync(sql, ...args) { return adapter.getAllSync(sql, ...args); },
    withTransactionSync(task) {
      if (forceAsyncTransactions) throw new Error('Fixture synchronous driver unavailable');
      const db = openDatabase();
      db.exec('begin');
      try {
        task();
        db.exec('commit');
      } catch (error) {
        if (db.isTransaction) db.exec('rollback');
        throw error;
      }
    },
    async withTransactionAsync(task) {
      const db = openDatabase();
      db.exec('begin');
      try {
        await task();
        db.exec('commit');
      } catch (error) {
        if (db.isTransaction) db.exec('rollback');
        throw error;
      }
    },
  };
  return adapter;
}

function makeMessage(owner, localId, options = {}) {
  const type = options.type ?? 'text';
  return {
    id: localId, local_id: localId, thread_id: peer, owner_user_id: owner,
    sender_user_id: owner, receiver_user_id: peer, body: options.body ?? 'A fixture message',
    message_type: type, status: 'pending', direction: 'outgoing', created_at: originalTime,
    server_created_at: null, edited_at: null, deleted_at: null, reply_to_message_id: null,
    is_view_once: 0, local_only: 1, error_code: null, metadata_json: options.metadata ?? null,
    remote_updated_at: null, local_updated_at: originalTime,
  };
}

function makeOutbox(owner, localId, payload = {}) {
  return {
    id: localId, local_message_id: localId, thread_id: peer, owner_user_id: owner,
    payload_json: JSON.stringify({
      kind: 'chat_text_send', senderId: owner, receiverId: peer, clientMessageId: localId,
      text: 'A fixture message', messageType: 'text', ...payload,
    }),
    attempt_count: 0, max_attempts: 48, next_retry_at: null, status: 'queued', error_code: null,
    error_message: null, created_at: originalTime, updated_at: originalTime,
  };
}

function makeSession(userId, sessionId, revision, expiresAt) {
  const encoded = Buffer.from(JSON.stringify({ sub: userId, session_id: sessionId, exp: expiresAt, revision })).toString('base64url');
  return { user: { id: userId }, access_token: `fixture.${encoded}.signature` };
}

function decodeFixtureToken(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
}

function createFixture(t, {
  filename = ':memory:', platform = 'ios', forceAsyncTransactions = false, captureTimers = false,
  requireGeneration = false, staging = false, wire,
} = {}) {
  const fixtureOrigin = staging ? 'https://xsgzxadwuxuziubglvps.supabase.co' : 'https://offline.invalid';
  let sqlite = new DatabaseSync(filename);
  t.after(() => sqlite.close());
  let pausedWrite;
  const adapter = createSQLiteAdapter(() => sqlite, async (sql) => {
    const pending = pausedWrite;
    if (!pending?.matches(sql)) return;
    pausedWrite = null;
    pending.started.resolve();
    await pending.release.promise;
  }, forceAsyncTransactions);
  const sessionClock = { now: Date.now() };
  let session;
  let storedAuthSession = null;
  let refreshedAuthSession = null;
  let authRefreshRequests = 0;
  let schedule = Promise.resolve();
  let connected = true;
  let reportedGeneration = { ...initialGeneration, state: 'normal', recoveryRequired: false };
  let nextTimer = 0;
  const timers = new Map();
  const deniedClientIds = new Set();
  let pauseNextSend;
  let dropNextResponse = false;
  let omitNextPublication = false;
  let nextPublicationError;
  let maintenance = { held: false, revision: '1' };
  let maintenanceDenial;
  let viewOnceMessage;
  let pauseNextUpload;
  const sends = [];
  const reads = [];
  const uploads = [];
  const preflights = [];
  const cancellations = [];
  const activeUploadGates = new Map();
  const pendingUploadSignals = new Map();
  const cachedCopies = [];
  const removedSources = [];
  const accepted = new Map();
  const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  });

  async function fetchFixture(input, init) {
    const url = new URL(input);
    assert.equal(url.origin, fixtureOrigin);
    const bearer = new Headers(init.headers).get('Authorization');
    assert.ok(bearer?.startsWith('Bearer fixture.'));
    const claims = decodeFixtureToken(bearer.slice('Bearer '.length));
    if (url.pathname === '/rest/v1/rpc/rpc_chat_recovery_generation') {
      if (!connected) throw new Error('fixture network request failed');
      return json(reportedGeneration);
    }
    if (url.pathname === '/rest/v1/rpc/rpc_chat_maintenance_state') {
      assert.equal(staging, true);
      return maintenance ? json(maintenance) : json({ code: 'PGRST202' }, 404);
    }
    if (url.pathname === '/rest/v1/rpc/rpc_chat_recovery_step') {
      return json({ code: 'PGRST202', message: 'fixture recovery endpoint unavailable' }, 404);
    }
    if (wire) {
      const response = await wire.fetch({ url, init, claims, accepted, json, connected });
      if (response) return response;
    }

    if (url.pathname === '/rest/v1/messages') {
      const id = url.searchParams.get('client_message_id')?.slice(3);
      const sender = url.searchParams.get('sender_id')?.slice(3);
      reads.push({ claims, id, sender });
      assert.equal(sender, claims.sub);
      const row = accepted.get(`${sender}:${id}`);
      return json(row ? [row] : []);
    }

    const isMedia = url.pathname === '/functions/v1/chat-attachment-finalize';
    if (!isMedia) assert.equal(url.pathname, '/functions/v1/private-message-guard-send');
    const body = JSON.parse(init.body);
    if (isMedia && body.mode === 'moderate_image_batch') {
      preflights.push({ claims, body });
      return json({ approved: true });
    }
    if (isMedia && (body.mode === 'cancel' || body.mode === 'cancel_item')) {
      cancellations.push({ claims, body });
      return json({ cancelled: true });
    }
    sends.push({ claims, body });
    if (!connected) throw new Error('fixture network request failed');
    const holdResponse = () => json({ code: maintenanceCode, error: maintenanceCode, retryable: true }, 503);
    const rejectOnHold = maintenanceDenial;
    maintenanceDenial = undefined;
    if (rejectOnHold === 'before_acceptance') return holdResponse();
    if (deniedClientIds.has(body.clientMessageId)) {
      return json({ ok: false, code: 'MESSAGE_CONTENT_NOT_ALLOWED' });
    }
    if (isMedia && body.mode === 'finalize_view_once_plaintext') {
      return json({ message: viewOnceMessage });
    }
    if (isMedia && omitNextPublication) {
      omitNextPublication = false;
      return json({ approved: true });
    }
    if (isMedia && nextPublicationError) {
      const error = nextPublicationError;
      nextPublicationError = undefined;
      return json({ error, retryable: false }, 410);
    }
    const key = `${claims.sub}:${body.clientMessageId}`;
    if (!accepted.has(key)) {
      const messageType = isMedia
        ? body.attachmentType === 'audio' ? 'voice' : body.attachmentType
        : body.messageType === 'provider_expression' ? 'image' : body.messageType;
      const id = wire ? `f6100000-0000-4000-8000-${String(accepted.size + 1).padStart(12, '0')}` : `server-${body.clientMessageId}`;
      accepted.set(key, {
        id, client_message_id: body.clientMessageId,
        sender_id: claims.sub, receiver_id: body.receiverId, text: body.text ?? body.caption ?? '',
        message_type: messageType, created_at: originalTime, is_read: false,
        ...(isMedia ? { storage_path: body.attachments?.[0]?.storagePath ?? body.storagePath,
          attachment_id: body.attachments?.[0]?.attachmentId ?? body.attachmentId } : {}),
        ...(body.providerMedia ? { provider_media: body.providerMedia, media_kind: body.providerMedia.kind } : {}),
      });
      wire?.published(accepted.get(key));
    }
    if (rejectOnHold === 'after_acceptance') return holdResponse();
    const pause = pauseNextSend;
    pauseNextSend = null;
    if (pause) {
      pause.started.resolve();
      await pause.release.promise;
    }
    if (dropNextResponse) {
      dropNextResponse = false;
      throw new Error('fixture response lost after acceptance');
    }
    return json({ ok: true, message: accepted.get(key) });
  }

  const mocks = {
    '@/lib/storage/sqlite': {
      getChatDb: async () => adapter,
      isChatDatabaseLockedError: () => false,
      runSerializedChatDbOperation(task) {
        const next = schedule.then(task);
        schedule = next.catch(() => {});
        return next;
      },
      withSerializedChatDbTransaction: (task) => adapter.withTransactionAsync(() => task(adapter)),
    },
    '@/lib/auth/application-chat-owner': { getApplicationChatSession: () => ({ owner: session.owner }) },
    '@/lib/chat/attachments/chat-attachment-preview': { async removeChatAttachmentPreview() {} },
    '@/lib/chat/transfer/chat-upload-transport': {
      ChatUploadTransport: { async upload(args) {
        uploads.push({ ...args, claims: decodeFixtureToken(args.getAccessToken()) });
        pendingUploadSignals.get(args.localUri)?.resolve();
        pendingUploadSignals.delete(args.localUri);
        const pause = pauseNextUpload;
        if (!pause?.matches(args)) return;
        pauseNextUpload = null;
        activeUploadGates.set(args.objectPath, pause);
        pause.started.resolve();
        try {
          if (await pause.release.promise === 'cancelled') throw new Error('chat_upload_cancelled');
        } finally {
          activeUploadGates.delete(args.objectPath);
        }
      }, async cancel({ objectPath }) {
        const pause = activeUploadGates.get(objectPath);
        pause?.release.resolve('cancelled');
        return Boolean(pause);
      } },
    },
    '@/lib/offline/attachment-file-store': { async persistOfflineAttachmentCopy(args) { cachedCopies.push(args); } },
    '@/lib/offline/chat-store': { async removeStagedOfflineChatUpload(uri) { removedSources.push(uri); } },
    '../assets/images/circle-logo.png': 1,
    '@react-native-async-storage/async-storage': { async getItem() { return null; }, async setItem() {}, async removeItem() {} },
    '@react-native-community/netinfo': {
      async fetch() { return { isConnected: connected, isInternetReachable: connected }; },
    },
    '@supabase/supabase-js': { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError, createClient(url, key, options) {
      if (options.auth) return { auth: {
        onAuthStateChange() {},
        async getSession() { return { data: { session: storedAuthSession }, error: null }; },
        async refreshSession() {
          authRefreshRequests += 1;
          storedAuthSession = refreshedAuthSession;
          if (storedAuthSession) session.accept(storedAuthSession);
          return { data: { session: storedAuthSession }, error: null };
        },
      } };
      if (options.accessToken.name === 'getDataAccessToken') {
        return new Proxy({}, { get() { throw new Error('Outbox used shared Supabase credentials'); } });
      }
      return createClient(url, key, options);
    } },
    '@/lib/telemetry/sentry': { addBreadcrumb() {}, captureException() {}, captureMessage() {} },
    'expo-crypto': { randomUUID: crypto.randomUUID },
    'expo-file-system/legacy': { async getInfoAsync() { return { exists: true, size: 40_000 }; } },
    'react-native': { AppState: { currentState: 'active' }, Platform: { OS: platform } },
  };
  if (!requireGeneration) {
    // Established outbox regressions start with generation admission already
    // granted. They still exercise the actual dispatch's per-session fence.
    mocks['@/lib/chat/sync/chat-generation-admission'] = {
      captureChatGenerationPermission: () => () => true, getRecoveredChatGeneration: () => null,
    };
  }

  let load;
  let repository;
  function loadProcess() {
    schedule = Promise.resolve();
    timers.clear();
    const clock = captureTimers ? {
      schedule(callback, delay) {
        const id = ++nextTimer;
        timers.set(id, { callback, delay });
        return id;
      },
      cancel(id) { timers.delete(id); },
    } : undefined;
    load = createOfflineLoader(mocks, fetchFixture, clock, fixtureOrigin);
    const { CHAT_SCHEMA_SQL } = load('lib/chat/local/chat-schema');
    sqlite.exec(CHAT_SCHEMA_SQL);
    const { createNativeSessionOwner } = load('lib/auth/native-session-owner');
    session = createNativeSessionOwner(() => sessionClock.now);
    repository = load('lib/chat/local/chat-repository').ChatRepository;
    mocks['@/lib/chat/local/chat-db'] = { ChatRepository: repository };
  }

  loadProcess();
  return {
    get sqlite() { return sqlite; },
    get repository() { return repository; },
    get service() { return load('lib/chat/outbox/chat-outbox-service').ChatOutboxService; },
    loadModule(file) { return load(file); },
    accepted,
    sends,
    reads,
    uploads,
    preflights,
    cancellations,
    cachedCopies,
    removedSources,
    login(userId, sessionId, revision = 'initial', expiresAfterSeconds = 3600) {
      session.accept(makeSession(userId, sessionId, revision, Math.floor(sessionClock.now / 1000) + expiresAfterSeconds));
    },
    setRefreshTokens(userId, sessionId) {
      const expiresAt = Math.floor(sessionClock.now / 1000) + 3600;
      storedAuthSession = makeSession(userId, sessionId, 'before-refresh', expiresAt);
      refreshedAuthSession = makeSession(userId, sessionId, 'after-refresh', expiresAt);
    },
    get authRefreshRequests() { return authRefreshRequests; },
    advanceSessionTime(seconds) { sessionClock.now += seconds * 1000; },
    setConnection(value) { connected = value; },
    setMaintenance(value) { maintenance = value; },
    denyOnMaintenance(timing) { maintenanceDenial = timing; },
    setServerGeneration(value) { reportedGeneration = value; },
    denyClientMessage(id) { deniedClientIds.add(id); },
    allowClientMessage(id) { deniedClientIds.delete(id); },
    runNextTimer(matchesDelay = () => true) {
      const [entry] = [...timers.entries()].filter(([, { delay }]) => matchesDelay(delay))
        .sort((first, second) => first[1].delay - second[1].delay);
      if (!entry) return false;
      const [id, { callback }] = entry;
      timers.delete(id);
      callback();
      return true;
    },
    logout() { session.invalidate(); },
    captureSessionFence() {
      const snapshot = session.owner.snapshot();
      return () => session.owner.accessToken(snapshot);
    },
    restart() {
      sqlite.close();
      sqlite = new DatabaseSync(filename);
      loadProcess();
    },
    pauseSend() {
      const pause = { started: deferred(), release: deferred() };
      pauseNextSend = pause;
      return pause;
    },
    pauseUpload(matches) {
      const pause = { matches, started: deferred(), release: deferred() };
      pauseNextUpload = pause;
      return pause;
    },
    waitForUpload(localUri) {
      if (uploads.some((upload) => upload.localUri === localUri)) return Promise.resolve();
      const signal = pendingUploadSignals.get(localUri) ?? deferred();
      pendingUploadSignals.set(localUri, signal);
      return signal.promise;
    },
    pauseAsyncWrite(matches) {
      pausedWrite = { matches, started: deferred(), release: deferred() };
      return pausedWrite;
    },
    loseResponse() { dropNextResponse = true; },
    omitPublication() { omitNextPublication = true; },
    failPublication(error) { nextPublicationError = error; },
    async sendViewOncePhoto(input, response) {
      viewOnceMessage = response;
      const { beginChatOutboxDispatch } = load('lib/chat/outbox/chat-outbox-dispatch');
      const { moderateEncryptAndSendViewOnceImage } = load('lib/chat/attachments/view-once-pre-encryption-service');
      return moderateEncryptAndSendViewOnceImage(input, beginChatOutboxDispatch(input.senderId));
    },
    async enqueue(owner, localId, options) {
      await repository.enqueueMessageWithOutbox(owner, peer, makeMessage(owner, localId, options), makeOutbox(owner, localId, options?.payload));
    },
    async enqueueDraft(message) {
      const { enqueueLocalTextMessage } = load('lib/chat/outbox/chat-outbox-drafts');
      return enqueueLocalTextMessage({ ownerUserId: alice, threadId: peer, message });
    },
    message(owner, id) { return sqlite.prepare('select * from chat_messages where owner_user_id = ? and id = ?').get(owner, id); },
    messageView(owner, id) { return load('lib/chat/message-mappers').localRowToChatMessage(this.message(owner, id)); },
    threadPreview(owner) {
      const row = sqlite.prepare('select * from chat_threads where owner_user_id = ? and id = ?').get(owner, peer);
      return load('lib/chat/list/chat-list-model').localThreadToConversation(row).lastMessage;
    },
    outbox(owner, id) { return sqlite.prepare('select * from chat_pending_outbox where owner_user_id = ? and local_message_id = ?').get(owner, id); },
    makeDue(owner, id) {
      sqlite.prepare('update chat_pending_outbox set updated_at = ?, next_retry_at = null where owner_user_id = ? and local_message_id = ?')
        .run(expiredTime, owner, id);
    },
  };
}

function createCertificationWire() {
  const txid = '8000';
  const events = [];
  const seen = new Set();
  const acknowledgements = [];
  const requests = [];
  const blockedPairs = new Set();
  let pauseReceipt;
  let nextGuardResponse;
  let rejectNewText = false;
  function change(row, changes, owners = [row.sender_id, row.receiver_id]) {
    Object.assign(row, changes);
    for (const owner of owners) {
      events.push({ owner, txid, eventId: String(events.length + 1), messageId: row.id,
        peerId: row.sender_id === owner ? row.receiver_id : row.sender_id });
    }
  }
  return {
    acknowledgements,
    requests,
    change,
    revokeConsent() { rejectNewText = true; },
    restoreConsent() { rejectNewText = false; },
    block(blocker, blocked) { blockedPairs.add(`${blocker}:${blocked}`); },
    clearBlocks() { blockedPairs.clear(); },
    failNextGuard(respond) { nextGuardResponse = respond; },
    published(row) {
      change(row, { deleted_for_all: false, recipient_delivered_at: null, recipient_read_at: null });
    },
    cursor(owner) {
      const latest = events.findLast((event) => event.owner === owner);
      return latest ? `${txid}:${latest.eventId}` : '0:0';
    },
    pauseReceipt() {
      pauseReceipt = { started: deferred(), release: deferred() };
      return pauseReceipt;
    },
    async fetch({ url, init, claims, accepted, json, connected }) {
      if (url.pathname === '/functions/v1/private-message-guard-send') {
        const { receiverId } = JSON.parse(init.body);
        if (!rejectNewText && !nextGuardResponse &&
          !blockedPairs.has(`${claims.sub}:${receiverId}`) && !blockedPairs.has(`${receiverId}:${claims.sub}`)) return;
        requests.push({ owner: claims.sub, path: url.pathname });
        const respond = nextGuardResponse;
        nextGuardResponse = undefined;
        if (respond) return respond({ json });
        // This is the actual status/code pair for the backend consent rejection.
        return json({ code: 'MESSAGING_BLOCKED' }, 403);
      }
      if (url.pathname.startsWith('/functions/') || url.searchParams.has('client_message_id')) return;
      if (!connected) throw new Error('fixture disconnected');
      const owner = claims.sub;
      const participantRows = [...accepted.values()].filter((row) => row.sender_id === owner || row.receiver_id === owner);
      const input = init.body ? JSON.parse(init.body) : {};
      const incoming = participantRows.filter((row) => row.receiver_id === owner);
      const path = url.pathname.split('/').at(-1);
      requests.push({ owner, path });
      switch (path) {
        case 'messages': {
          const ids = url.searchParams.get('id')?.slice(4, -1).split(',');
          let rows = participantRows.filter((row) => !ids || ids.includes(row.id));
          if (url.searchParams.has('receiver_id')) {
            assert.equal(url.searchParams.get('receiver_id'), `eq.${owner}`);
            rows = rows.filter((row) => row.receiver_id === owner && !row.deleted_for_all && !row.recipient_delivered_at);
          }
          return json(rows);
        }
        case 'message_reactions':
          return json([]);
        case 'rpc_chat_mutation_page': {
          const remaining = events.filter((event) => event.owner === owner && Number(event.eventId) > Number(input.p_after_event_id));
          const page = remaining.slice(0, input.p_limit).map(({ owner: _owner, ...event }) => event);
          return json({ events: page, hasMore: remaining.length > page.length });
        }
        case 'rpc_chat_private_seen':
          return json(incoming.filter((row) => input.p_message_ids.includes(row.id) && seen.has(row.id))
            .map((row) => ({ message_id: row.id, seen_at: originalTime })));
        case 'rpc_chat_record_private_seen': {
          const row = incoming.find((message) => input.p_message_ids.includes(message.id) && message.sender_id === input.p_peer_user_id);
          if (!row || row.deleted_for_all) return json(0);
          seen.add(row.id);
          change(row, {}, [owner]);
          return json(1);
        }
        case 'rpc_ack_chat_receipts': {
          acknowledgements.push({ owner, input });
          const row = incoming.find((message) => input.p_message_ids.includes(message.id) && message.sender_id === input.p_peer_user_id);
          if (!row || row.deleted_for_all) return json(0);
          const delivered = row.recipient_delivered_at ?? '2026-01-01T12:01:00.000Z';
          const read = input.p_read ? '2026-01-01T12:02:00.000Z' : row.recipient_read_at;
          if (delivered !== row.recipient_delivered_at || read !== row.recipient_read_at) {
            change(row, { recipient_delivered_at: delivered, recipient_read_at: read });
          }
          const paused = pauseReceipt;
          pauseReceipt = undefined;
          if (paused) {
            paused.started.resolve();
            await paused.release.promise;
          }
          return json(1);
        }
        default:
          throw new Error(`Unrecognized certification fixture request ${path}`);
      }
    },
  };
}

function createCertificationComposer(fixture, text) {
  const sourcePath = path.join(root, 'components/chat/ChatScreen.tsx');
  const file = ts.createSourceFile(sourcePath, fs.readFileSync(sourcePath, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = ['showDurableOutgoingMessage', 'commitOutgoingText', 'sendMessage'];
  const expressions = new Map();
  function visit(node) {
    if (ts.isVariableDeclaration(node) && names.includes(node.name.getText(file))) {
      const initializer = node.initializer;
      const expression = ts.isCallExpression(initializer) && initializer.expression.getText(file) === 'useCallback'
        ? initializer.arguments[0] : initializer;
      expressions.set(node.name.getText(file), expression.getText(file));
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.equal(expressions.size, names.length);
  const declarations = names.map((name) => `const ${name} = ${expressions.get(name)};`).join('\n');
  const { outputText } = ts.transpileModule(declarations, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const draft = { current: text };
  const revision = { current: 0 };
  const state = { messages: [], alerts: [], flushOwners: [], draft };
  const scope = {
    user: { id: alice }, activePeerMessageUserId: peer, editingMessage: null, peerResolved: true,
    isChatBlocked: false, replyingTo: null, inputTextRef: draft, inputTextRevisionRef: revision,
    textSendInFlightRef: { current: false }, isCurrentSendThread: () => true,
    isMediaReservationInserting: () => false,
    createChatAttachmentId: fixture.loadModule('lib/chat/attachment-lifecycle').createChatAttachmentId,
    createOptimisticTextMessage: fixture.loadModule('lib/chat/messages/chat-message-service').createOptimisticTextMessage,
    enqueueLocalTextMessage: fixture.loadModule('lib/chat/outbox/chat-outbox-drafts').enqueueLocalTextMessage,
    ChatRepository: fixture.repository, ChatOutboxService: fixture.service,
    ChatComposerDraftRepository: { clear: async () => {} },
    appendMessage: (messages, message) => [...messages, message],
    setMessages: (update) => { state.messages = update(state.messages); },
    setInputText: (value) => { draft.current = value; revision.current++; },
    setReplyingTo() {}, updateTyping() {}, setTimeout() {},
    Haptics: { selectionAsync: async () => {} }, Alert: { alert: (...args) => state.alerts.push(args) },
    flushQueuedSend: (owner) => state.flushOwners.push(owner),
  };
  const send = compileFunction(`${outputText}\nreturn sendMessage;`, Object.keys(scope), { filename: sourcePath })(...Object.values(scope));
  return { send, state };
}

async function recoverCertificationProjection(fixture, owner, expectedCursor, wire) {
  const { startOwnerChatMutationSync } = fixture.loadModule('lib/chat/sync/chat-owner-mutation-sync');
  const worker = startOwnerChatMutationSync(owner, () => true);
  try {
    worker.wake();
    worker.wake();
    assert.equal(fixture.runNextTimer((delay) => delay === 120), true);
    for (let attempt = 0; attempt < 40; attempt++) {
      if (await fixture.repository.getMutationCursor(owner) === expectedCursor &&
        await fixture.repository.hasMutationBaseline(owner)) return;
      await new Promise(setImmediate);
    }
    assert.equal(await fixture.repository.getMutationCursor(owner), expectedCursor, JSON.stringify(wire.requests));
    assert.equal(await fixture.repository.hasMutationBaseline(owner), true);
  } finally {
    worker.stop();
  }
}

test('media preparation rollback preserves no orphan marker when its projection fails', async (t) => {
  const fixture = createFixture(t, { requireGeneration: true, forceAsyncTransactions: true });
  fixture.login(alice, aliceSession);
  const access = fixture.loadModule('lib/chat/outbox/chat-outbox-dispatch');
  const admission = fixture.loadModule('lib/chat/sync/chat-generation-admission');
  const probe = access.beginChatGenerationProbe(alice);
  await admission.verifyOwnerChatGeneration(probe, probe.assertActive);
  const scope = { ownerUserId: alice, threadId: peer, messageId: 'invalid-projection',
    ...initialGeneration, preparationId: 'attempt', kind: 'media' };
  const message = { ...makeMessage(alice, scope.messageId, { type: 'image' }), message_type: null };
  await assert.rejects(fixture.repository.reserveMediaPreparation(scope, message, 6, fixture.captureSessionFence()));
  assert.equal(fixture.outbox(alice, scope.messageId), undefined);
  assert.equal(fixture.message(alice, scope.messageId), undefined);
});

test('media preparation reserves and promotes the same identity in a real SQLite transaction', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-media-reservation-'));
  const fixture = createFixture(t, { filename: path.join(directory, 'chat.sqlite'), requireGeneration: true });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fixture.login(alice, aliceSession);
  let access = fixture.loadModule('lib/chat/outbox/chat-outbox-dispatch');
  let generation = fixture.loadModule('lib/chat/sync/chat-generation-admission');
  const probe = access.beginChatGenerationProbe(alice);
  assert.deepEqual(await generation.verifyOwnerChatGeneration(probe, probe.assertActive), initialGeneration);
  let scope = { ownerUserId: alice, threadId: peer, messageId: 'reservation',
    ...initialGeneration, preparationId: 'first-attempt', kind: 'media' };
  let assertActive = fixture.captureSessionFence();
  assert.equal(await fixture.repository.reserveMediaPreparation(scope, makeMessage(alice, 'reservation', { type: 'image' }), 6, assertActive), true);
  assert.equal(await fixture.repository.reserveMediaPreparation(scope, makeMessage(alice, 'reservation', { type: 'image' }), 6, assertActive), false);
  await fixture.enqueue(alice, 'after');
  assert.deepEqual((await fixture.repository.getPendingOutboxItems(alice)).map((row) => row.id), []);
  fixture.restart(); fixture.login(alice, aliceReturnSession);
  assertActive = fixture.captureSessionFence();
  assert.equal(fixture.outbox(alice, 'reservation').error_code, 'MEDIA_PREPARING');
  const item = makeOutbox(alice, 'reservation', { kind: 'chat_media_send', localUri: 'file://staged' });
  const priorScope = scope;
  scope = { ...scope, preparationId: 'reselected-attempt' };
  assert.equal(await fixture.repository.reselectMediaPreparation(priorScope, scope, assertActive), true);
  assert.equal(await fixture.repository.promoteMediaPreparation(priorScope, makeMessage(alice, 'reservation', { type: 'image' }), item, assertActive), false);
  assert.equal(await fixture.repository.promoteMediaPreparation(scope, makeMessage(alice, 'reservation', { type: 'image' }), item, assertActive), true);
  assert.equal(fixture.outbox(alice, 'reservation').error_code, null);
  assert.deepEqual((await fixture.repository.getPendingOutboxItems(alice)).map((row) => row.id), ['reservation', 'after']);
  assert.equal(await fixture.repository.promoteMediaPreparation(scope, makeMessage(alice, 'reservation', { type: 'image' }), item, assertActive), false);
  scope = { ...scope, messageId: 'cancelled', preparationId: 'second-attempt' };
  assert.equal(await fixture.repository.reserveMediaPreparation(scope, makeMessage(alice, 'cancelled', { type: 'image' }), 6, assertActive), true);
  assert.equal(await fixture.repository.cancelMediaPreparation(scope, assertActive), true);
  assert.equal(fixture.message(alice, 'cancelled'), undefined);
  assert.equal(fixture.outbox(alice, 'cancelled').status, 'cancelled');
  assert.equal(await fixture.repository.cancelMediaPreparation(scope, assertActive), false);
});

test('video reservation retains order across restart and rejects the old preparation attempt', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-video-reservation-'));
  const fixture = createFixture(t, { filename: path.join(directory, 'chat.sqlite'), requireGeneration: true });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fixture.login(alice, aliceSession);
  const access = fixture.loadModule('lib/chat/outbox/chat-outbox-dispatch');
  const generation = fixture.loadModule('lib/chat/sync/chat-generation-admission');
  const probe = access.beginChatGenerationProbe(alice);
  await generation.verifyOwnerChatGeneration(probe, probe.assertActive);
  const initial = { ownerUserId: alice, threadId: peer, messageId: 'video-reservation',
    ...initialGeneration, preparationId: 'first-attempt', kind: 'media' };
  let assertActive = fixture.captureSessionFence();
  const video = makeMessage(alice, initial.messageId, { type: 'video' });
  assert.equal(await fixture.repository.reserveMediaPreparation(initial, video, 6, assertActive), true);
  await fixture.enqueue(alice, 'after-video');
  assert.deepEqual((await fixture.repository.getPendingOutboxItems(alice)).map((row) => row.id), []);
  fixture.restart(); fixture.login(alice, aliceReturnSession);
  assertActive = fixture.captureSessionFence();
  const next = { ...initial, preparationId: 'second-attempt' };
  assert.equal(await fixture.repository.reselectMediaPreparation(initial, next, assertActive), true);
  const item = makeOutbox(alice, initial.messageId, { kind: 'chat_media_send', mediaType: 'video', localUri: 'file://staged-video' });
  assert.equal(await fixture.repository.promoteMediaPreparation(initial, video, item, assertActive), false);
  assert.equal(await fixture.repository.promoteMediaPreparation(next, video, item, assertActive), true);
  assert.deepEqual((await fixture.repository.getPendingOutboxItems(alice)).map((row) => row.id), ['video-reservation', 'after-video']);
});

test('generation recovery hold survives restart without reusing a cursor or draining pending media', { timeout: 10_000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-chat-generation-hold-'));
  const wire = createCertificationWire();
  const fixture = createFixture(t, {
    filename: path.join(directory, 'chat.sqlite'), captureTimers: true, requireGeneration: true, wire,
  });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const getAccess = () => ({
    ...fixture.loadModule('lib/chat/outbox/chat-outbox-dispatch'),
    ...fixture.loadModule('lib/chat/sync/chat-generation-admission'),
  });
  const recoveredIdentity = {
    generationId: 'f6120000-0000-4000-8000-000000000003',
    targetId: 'f6120000-0000-4000-8000-000000000004',
  };
  fixture.login(alice, aliceSession);
  const access = getAccess();
  assert.equal(access.beginChatOutboxDispatch(alice), null);
  const probe = access.beginChatGenerationProbe(alice);
  const generation = await access.verifyOwnerChatGeneration(probe, probe.assertActive);
  assert.deepEqual(generation, initialGeneration);
  assert.ok(access.beginChatOutboxDispatch(alice));
  const priorCursor = '13337:63';
  assert.equal(await fixture.repository.applyMutationPage({
    ownerUserId: alice, fromCursor: '0:0', nextCursor: priorCursor, upserts: [], removals: [],
  }, generation), true);
  const localId = 'recovery-pending-photo';
  const photo = createFixturePhoto(localId);
  await fixture.enqueue(alice, localId, { type: 'image', payload: { kind: 'chat_media_send', ...photo } });

  // This is the real public discovery shape from Package 1. The archive
  // reader is private and has no mobile transport in this fixture.
  fixture.setServerGeneration({ ...recoveredIdentity, state: 'recovery_required', recoveryRequired: true });
  const { startOwnerChatMutationSync, hasOrderedChatMutationFeed } =
    fixture.loadModule('lib/chat/sync/chat-owner-mutation-sync');
  const worker = startOwnerChatMutationSync(alice, () => true);
  let held;
  try {
    worker.resume();
    assert.equal(fixture.runNextTimer((delay) => delay === 120), true);
    for (let attempt = 0; attempt < 40; attempt++) {
      held = await fixture.repository.getMutationGenerationState(alice);
      if (held.phase === 'RECOVERY_BLOCKED') break;
      await new Promise(setImmediate);
    }
    assert.equal(held?.phase, 'RECOVERY_BLOCKED');
    assert.deepEqual(held.active, initialGeneration);
    assert.deepEqual(held.observed, recoveredIdentity);
    assert.equal(held.cursor, priorCursor);
    assert.equal(hasOrderedChatMutationFeed(alice), false);
    assert.equal(access.beginChatOutboxDispatch(alice), null);
  } finally {
    worker.stop();
  }
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  assert.equal(fixture.outbox(alice, localId).status, 'queued');
  assert.equal((await fixture.repository.getOutboxItem(alice, localId)).recovery_quarantined, 1);
  assert.equal(JSON.parse(fixture.outbox(alice, localId).payload_json).localUri, photo.localUri);
  assert.deepEqual(wire.requests, []);
  assert.deepEqual(fixture.uploads, []);

  fixture.restart();
  fixture.login(alice, aliceReturnSession);
  const restarted = getAccess();
  const recheck = restarted.beginChatGenerationProbe(alice);
  assert.equal(await restarted.verifyOwnerChatGeneration(recheck, recheck.assertActive), null);
  assert.equal(restarted.beginChatOutboxDispatch(alice), null);
  assert.deepEqual(await fixture.repository.getMutationGenerationState(alice), held);
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  assert.equal(fixture.outbox(alice, localId).status, 'queued');
  assert.equal((await fixture.repository.getOutboxItem(alice, localId)).recovery_quarantined, 1);
  assert.deepEqual(wire.requests, []);
  assert.deepEqual(fixture.removedSources, []);
});

test('pre-restore sends remain individually quarantined after restart even if other work can drain', { timeout: 15_000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-chat-recovery-operations-'));
  const wire = createCertificationWire();
  // This harness admits ordinary dispatch independently of recovery. It
  // verifies that the durable per-operation fence does not rely on the UI hold.
  const fixture = createFixture(t, { filename: path.join(directory, 'chat.sqlite'), wire, captureTimers: true });
  t.after(() => {
    for (const name of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, name));
    fs.rmdirSync(directory);
  });
  const restored = {
    generationId: 'f6120000-0000-4000-8000-000000000003',
    targetId: 'f6120000-0000-4000-8000-000000000004',
  };
  fixture.login(alice, aliceSession);
  const persist = async (phase, active, observed) => fixture.repository.recordMutationGenerationState(
    alice, await fixture.repository.getMutationGenerationState(alice), { phase, active, observed }, () => {},
  );
  assert.equal(await persist('NORMAL', initialGeneration, initialGeneration), true);

  await fixture.enqueue(alice, 'confirmed-before-restore');
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 1);
  assert.equal(fixture.outbox(alice, 'confirmed-before-restore').status, 'sent');
  wire.failNextGuard(({ json }) => json({ code: 'MESSAGING_BLOCKED' }, 403));
  await fixture.enqueue(alice, 'denied-before-restore');
  assert.equal((await fixture.service.flushPending(alice)).failedCount, 1);

  const draft = 'recoverable-local-failure';
  await fixture.enqueue(alice, draft);
  assert.equal(await fixture.repository.markOutboxItemStatus(alice, draft, 'failed', { code: 'invalid_payload' }), true);
  const uncertainText = 'uncertain-text-at-restore';
  const uncertainPhoto = 'uncertain-photo-at-restore';
  const photo = createFixturePhoto(uncertainPhoto);
  await fixture.enqueue(alice, uncertainText);
  await fixture.enqueue(alice, uncertainPhoto, { type: 'image', payload: { kind: 'chat_media_send', ...photo } });
  // Model the older client, which could persist two in-flight operations in
  // the same thread before the current serialized-claim contract existed.
  fixture.sqlite.prepare("update chat_pending_outbox set status = 'sending', attempt_count = 1 where id = ?")
    .run(uncertainPhoto);
  const captured = [uncertainText, uncertainPhoto, draft, 'denied-before-restore'];
  const originals = new Map(captured.map((id) => [id, fixture.outbox(alice, id)]));
  const priorRequestCount = wire.requests.length;
  const priorSendCount = fixture.sends.length;
  await fixture.enqueue(bob, 'other-owner-pending');

  assert.equal(await persist('RECOVERY_BLOCKED', initialGeneration, restored), true);
  const photoFence = fixture.sqlite.prepare(`select prior_generation_id, prior_target_id,
    recovery_generation_id, recovery_target_id from chat_outbox_recovery_quarantine where outbox_id = ?`)
    .get(originals.get(uncertainPhoto).id);
  assert.deepEqual({ ...photoFence }, {
    prior_generation_id: initialGeneration.generationId,
    prior_target_id: initialGeneration.targetId,
    recovery_generation_id: restored.generationId,
    recovery_target_id: restored.targetId,
  });
  assert.equal((await fixture.repository.getOutboxItem(alice, 'confirmed-before-restore')).recovery_quarantined, 0);
  for (const id of captured) {
    const item = await fixture.repository.getOutboxItem(alice, id);
    assert.equal(item.recovery_quarantined, 1);
    assert.equal(await fixture.repository.markOutboxItemAttempting(item), false);
    assert.equal((await fixture.service.retryMessage(alice, id, { flush: false })).requeued, false);
    assert.equal(await fixture.service.cancelMessage(alice, id), false);
    assert.deepEqual(fixture.outbox(alice, id), originals.get(id));
  }
  await fixture.enqueue(alice, 'queued-during-hold');
  assert.equal((await fixture.repository.getOutboxItem(alice, 'queued-during-hold')).recovery_quarantined, 1);
  assert.equal((await fixture.repository.getOutboxItem(bob, 'other-owner-pending')).recovery_quarantined, 0);
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  assert.equal(wire.requests.length, priorRequestCount);
  assert.equal(fixture.sends.length, priorSendCount);

  fixture.restart();
  fixture.login(bob, bobSession);
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  fixture.login(alice, aliceReturnSession);
  assert.deepEqual(await fixture.repository.getPendingOutboxItems(alice, { recoverInterrupted: true }), []);
  assert.equal(fixture.outbox(alice, 'denied-before-restore').error_code, 'MESSAGING_BLOCKED');
  assert.equal(fixture.outbox(alice, draft).error_code, 'invalid_payload');
  assert.equal(JSON.parse(fixture.outbox(alice, uncertainPhoto).payload_json).localUri, photo.localUri);
  assert.equal(await fixture.service.checkMediaPublicationOutcome(alice, uncertainPhoto), 'unavailable');
  assert.deepEqual(fixture.uploads, []);
  assert.deepEqual(fixture.removedSources, []);

  // Simulate a future admitted generation in storage only. This test does not
  // create such an admission capability in the application.
  fixture.sqlite.prepare(`update chat_mutation_generation set phase = 'RECOVERED',
    active_generation_id = ?, active_target_id = ? where owner_user_id = ?`)
    .run(restored.generationId, restored.targetId, alice);
  await fixture.enqueue(alice, 'first-new-generation-operation');
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 1);
  assert.equal(fixture.sends.length, priorSendCount + 1);
  assert.equal(fixture.sends.at(-1).body.clientMessageId, 'first-new-generation-operation');
  assert.equal(fixture.outbox(alice, 'first-new-generation-operation').status, 'sent');
  await fixture.repository.hideThreadForUser(alice, peer);
  for (const id of captured) assert.deepEqual(fixture.outbox(alice, id), originals.get(id));
  assert.deepEqual(fixture.uploads, []);
  assert.deepEqual(fixture.removedSources, []);
});

test('certification: durable composer, lossy send, receipt logout, private seen, and disconnected mutations converge', { timeout: 15_000 }, async (t) => {
  const wire = createCertificationWire();
  const fixture = createFixture(t, { wire, forceAsyncTransactions: true, captureTimers: true });
  let generation = 0;
  const login = (owner) => fixture.login(owner, `f6110000-0000-4000-8000-${String(++generation).padStart(12, '0')}`);
  login(alice);
  const text = 'Certification text 📷';
  const { send, state } = createCertificationComposer(fixture, text);
  const beforeCommit = fixture.pauseAsyncWrite((sql) => sql.includes('insert into chat_messages'));
  const submission = send();
  await beforeCommit.started.promise;
  await send();
  assert.equal(state.draft.current, text);
  assert.deepEqual(state.messages, []);
  beforeCommit.release.resolve();
  await submission;
  const [queued] = state.messages;
  assert.equal(state.messages.length, 1);
  assert.equal(state.draft.current, '');
  assert.deepEqual(state.alerts, []);
  assert.deepEqual(state.flushOwners, [alice]);
  assert.equal(queued.status, 'queued');
  assert.equal(fixture.outbox(alice, queued.clientMessageId).status, 'queued');

  fixture.loseResponse();
  await fixture.service.flushPending(alice);
  assert.equal(fixture.message(alice, queued.id).status, 'pending');
  fixture.makeDue(alice, queued.clientMessageId);
  await fixture.service.flushPending(alice);
  const server = fixture.accepted.get(`${alice}:${queued.clientMessageId}`);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.message(alice, queued.id), undefined);
  assert.equal(fixture.messageView(alice, server.id).status, 'sent');
  assert.equal(fixture.messageView(alice, server.id).clientMessageId, queued.clientMessageId);
  assert.deepEqual(wire.acknowledgements, []);

  const { beginChatOutboxDispatch } = fixture.loadModule('lib/chat/outbox/chat-outbox-dispatch');
  const { acknowledgeChatReceipts, syncIncomingChatDelivery } = fixture.loadModule('lib/chat/delivery-receipts');
  const { recordPrivateChatSeen } = fixture.loadModule('lib/chat/sync/chat-owner-mutation-sync');
  login(peer);
  const recipient = beginChatOutboxDispatch(peer);
  const receiptPause = wire.pauseReceipt();
  const delivery = syncIncomingChatDelivery(recipient, () => true, [server.id]);
  await receiptPause.started.promise;
  fixture.logout();
  login(bob);
  receiptPause.release.resolve();
  assert.equal(await delivery, false);
  assert.equal(await acknowledgeChatReceipts(recipient, alice, [server.id], true), false);
  await recoverCertificationProjection(fixture, bob, wire.cursor(bob), wire);
  assert.equal(fixture.message(bob, server.id), undefined);
  assert.deepEqual(wire.acknowledgements.map(({ owner }) => owner), [peer]);

  login(alice);
  await recoverCertificationProjection(fixture, alice, wire.cursor(alice), wire);
  assert.equal(fixture.messageView(alice, server.id).status, 'delivered');

  login(peer);
  const recipientAfterLogout = beginChatOutboxDispatch(peer);
  await recordPrivateChatSeen(recipientAfterLogout, alice, server.id);
  await recoverCertificationProjection(fixture, peer, wire.cursor(peer), wire);
  assert.equal(fixture.messageView(peer, server.id).status, 'read');
  assert.equal(server.recipient_read_at, null);
  fixture.setConnection(false);
  assert.equal(await acknowledgeChatReceipts(recipientAfterLogout, alice, [server.id], true), false);
  assert.equal(server.recipient_read_at, null);
  fixture.setConnection(true);
  assert.equal(await acknowledgeChatReceipts(recipientAfterLogout, alice, [server.id], true), true);

  fixture.setConnection(false);
  wire.change(server, { text: 'Edited while disconnected', edited_at: '2026-01-01T12:03:00.000Z' });
  wire.change(server, {}); // A duplicate journal invalidation refetches the same authoritative row.
  assert.equal(fixture.messageView(peer, server.id).text, text);
  fixture.setConnection(true);
  login(alice);
  await recoverCertificationProjection(fixture, alice, wire.cursor(alice), wire);
  assert.equal(fixture.messageView(alice, server.id).text, 'Edited while disconnected');
  assert.equal(fixture.messageView(alice, server.id).status, 'read');

  fixture.setConnection(false);
  wire.change(server, { deleted_for_all: true, deleted_by: alice, deleted_at: '2026-01-01T12:04:00.000Z' });
  fixture.setConnection(true);
  login(peer);
  await recoverCertificationProjection(fixture, peer, wire.cursor(peer), wire);
  const tombstone = fixture.messageView(peer, server.id);
  assert.equal(tombstone.deletedForAll, true);
  assert.equal(tombstone.text, '');
  assert.equal(fixture.message(peer, server.id).metadata_json, null);
});

test('certification: upload switch and process restart after lost photo-publication response retain one owned canonical message', { timeout: 10_000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-chat-certification-media-'));
  const wire = createCertificationWire();
  const fixture = createFixture(t, { filename: path.join(directory, 'chat.sqlite'), wire, captureTimers: true });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const localId = 'certification-photo';
  const photo = createFixturePhoto(localId);
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, localId, { type: 'image', payload: { kind: 'chat_media_send', ...photo } });
  const pausedUpload = fixture.pauseUpload(({ localUri }) => localUri === photo.localUri);
  const firstFlush = fixture.service.flushPending(alice);
  await pausedUpload.started.promise;
  fixture.login(bob, bobSession);
  pausedUpload.release.resolve();
  await firstFlush;
  assert.deepEqual(fixture.sends, []);
  assert.deepEqual(fixture.removedSources, []);
  assert.equal(JSON.parse(fixture.outbox(alice, localId).payload_json).localUri, photo.localUri);
  assert.equal(fixture.outbox(bob, localId), undefined);

  fixture.login(alice, aliceReturnSession);
  fixture.makeDue(alice, localId);
  const pausedPublication = fixture.pauseSend();
  fixture.loseResponse();
  const publication = fixture.service.flushPending(alice);
  await pausedPublication.started.promise;
  fixture.logout();
  pausedPublication.release.resolve();
  await publication;
  const server = fixture.accepted.get(`${alice}:${localId}`);
  assert.equal(fixture.accepted.size, 1);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.sends[0].claims.sub, alice);
  assert.equal(server.attachment_id, photo.attachmentId);
  assert.equal(fixture.message(alice, server.id), undefined);
  assert.deepEqual(fixture.removedSources, []);
  const uploadsAfterPublication = fixture.uploads.length;

  fixture.restart();
  fixture.login(alice, aliceReturnSession);
  fixture.makeDue(alice, localId);
  await fixture.service.flushPending(alice);
  await fixture.service.flushPending(alice);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.uploads.length, uploadsAfterPublication);
  assert.deepEqual(fixture.removedSources, [photo.localUri]);
  assert.equal(fixture.messageView(alice, server.id).status, 'sent');
  assert.equal(fixture.messageView(alice, server.id).clientMessageId, localId);
  assert.equal(fixture.messageView(alice, server.id).storagePath, server.storage_path);
  fixture.login(bob, bobSession);
  await recoverCertificationProjection(fixture, bob, wire.cursor(bob), wire);
  assert.equal(fixture.message(bob, server.id), undefined);
});

test('certification: restart drains 100 tied queued messages exactly once with concurrent reconnect and no matching foreign session', { timeout: 15_000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-chat-certification-queue-'));
  const fixture = createFixture(t, { filename: path.join(directory, 'chat.sqlite') });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const ids = queueFixtureIds(100);
  fixture.login(alice, aliceSession);
  for (const id of [...ids].reverse()) await fixture.enqueue(alice, id);
  fixture.restart();
  fixture.login(bob, bobSession);
  await fixture.service.flushPending(alice);
  await fixture.service.flushPending(bob);
  assert.deepEqual(fixture.sends, []);
  assert.equal((await fixture.repository.getPendingOutboxItems(alice, { limit: 100 })).length, 100);

  fixture.login(alice, aliceReturnSession);
  await Promise.all([fixture.service.flushPending(alice), fixture.service.flushPending(alice)]);
  assert.equal((await fixture.repository.getPendingOutboxItems(alice)).length, 0);
  assert.deepEqual(fixture.sends.map(({ claims, body }) => [claims.sub, body.clientMessageId]), [...ids].reverse().map((id) => [alice, id]));
  for (const id of ids) {
    const row = fixture.message(alice, `server-${id}`);
    assert.equal(row.local_id, id);
    assert.equal(row.status, 'sent');
    assert.equal(row.server_created_at, originalTime);
    assert.equal(fixture.message(bob, row.id), undefined);
  }
});

test('certification: a terminal backend consent denial on offline text retry surfaces failure without discarding content', { timeout: 10_000 }, async (t) => {
  const wire = createCertificationWire();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-chat-terminal-restart-'));
  const fixture = createFixture(t, { wire, captureTimers: true, filename: path.join(directory, 'chat.sqlite') });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fixture.login(alice, aliceSession);
  fixture.setConnection(false);
  const text = 'Draft held while offline';
  const { send, state } = createCertificationComposer(fixture, text);
  await send();
  const [{ clientMessageId: localId }] = state.messages;
  await fixture.service.flushPending(alice);
  assert.deepEqual(wire.requests, []);

  wire.revokeConsent();
  fixture.setConnection(true);
  await fixture.service.flushPending(alice);
  assert.deepEqual(wire.requests, [{ owner: alice, path: '/functions/v1/private-message-guard-send' }]);
  assert.equal(fixture.accepted.size, 0);
  assert.equal(fixture.message(alice, localId).body, text);
  const { status, error_code: code, next_retry_at: retry } = fixture.outbox(alice, localId);
  assert.deepEqual({ status, code, hasScheduledRetry: retry !== null },
    { status: 'failed', code: 'MESSAGING_BLOCKED', hasScheduledRetry: false });
  assert.equal(fixture.messageView(alice, localId).status, 'failed');
  assert.equal(fixture.messageView(alice, localId).sendErrorCode, 'MESSAGING_BLOCKED');
  assert.equal(fixture.messageView(alice, localId).canonicalReceipt, undefined);
  assert.equal(fixture.outbox(alice, localId).error_message, 'Messaging is unavailable in this conversation.');
  assert.equal(fixture.runNextTimer(), false);

  fixture.restart();
  fixture.login(alice, aliceSession);
  // Even if consent has recovered, previous terminal attempts need an explicit retry.
  wire.restoreConsent();
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  assert.equal(fixture.runNextTimer(), false);
  assert.equal(fixture.messageView(alice, localId).text, text);
  assert.equal(fixture.messageView(alice, localId).clientMessageId, localId);
  assert.equal(fixture.outbox(alice, localId).status, 'failed');
  assert.equal(wire.requests.length, 1);

  const rejected = fixture.outbox(alice, localId);
  assert.equal((await fixture.service.retryMessage(alice, localId, { flush: false })).requeued, true);
  const requeued = fixture.outbox(alice, localId);
  assert.equal(requeued.attempt_count, rejected.attempt_count);
  assert.equal(requeued.max_attempts, rejected.max_attempts);
  await fixture.service.flushPending(alice);
  assert.equal(fixture.sends[0].body.clientMessageId, localId);
  const accepted = fixture.accepted.get(`${alice}:${localId}`);
  assert.equal(fixture.messageView(alice, accepted.id).status, 'sent');
  assert.equal(fixture.messageView(alice, accepted.id).text, text);
});

test('a block in either direction before retry stops guarded sending and preserves media references', { timeout: 10_000 }, async (t) => {
  const wire = createCertificationWire();
  const fixture = createFixture(t, { wire });
  const providerMedia = {
    schemaVersion: 1, provider: 'giphy', providerMediaId: 'blocked_fixture_gif',
    title: 'Fixture GIF', width: 240, height: 120, kind: 'giphy_gif',
  };
  fixture.login(alice, aliceSession);
  for (const [blocker, blocked] of [[peer, alice], [alice, peer]]) {
    const id = `blocked-by-${blocker}`;
    fixture.setConnection(false);
    await fixture.enqueueDraft({
      id, clientMessageId: id, senderId: alice, timestamp: new Date(originalTime),
      type: 'image', text: '', mediaKind: 'giphy_gif', providerMedia,
      reactions: [], status: 'sending',
    });
    assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
    wire.block(blocker, blocked);
    fixture.setConnection(true);
    await fixture.service.flushPending(alice);
    const operation = fixture.outbox(alice, id);
    assert.equal(operation.status, 'failed');
    assert.equal(operation.error_code, 'MESSAGING_BLOCKED');
    assert.equal(operation.next_retry_at, null);
    assert.deepEqual(JSON.parse(operation.payload_json).providerMedia, providerMedia);
    assert.deepEqual(fixture.messageView(alice, id).providerMedia, providerMedia);
    assert.equal(fixture.messageView(alice, id).clientMessageId, id);
    assert.equal(fixture.accepted.size, 0);
    wire.clearBlocks();
  }
  assert.equal(wire.requests.length, 2);
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
});

test('guarded rate limits, 5xx and network failure keep progressive bounded retry and stable identity', { timeout: 10_000 }, async (t) => {
  const wire = createCertificationWire();
  const fixture = createFixture(t, { wire });
  const id = 'transient-guarded-send';
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, id);

  for (const [respond, code, expectedDelay] of [
    [({ json }) => json({ code: 'MESSAGE_GUARD_RATE_LIMITED' }, 429), 'chat_guard_rate_limited', 5_000],
    [({ json }) => json({ code: 'MESSAGING_BLOCKED' }, 503), 'chat_guard_unavailable', 15_000],
    [() => { throw new Error('fixture transient network failure'); }, 'chat_guard_unavailable', 45_000],
  ]) {
    wire.failNextGuard(respond);
    const started = Date.now();
    await fixture.service.flushPending(alice);
    const retry = fixture.outbox(alice, id);
    assert.equal(retry.status, 'queued');
    assert.equal(retry.error_code, code);
    assert.ok(Date.parse(retry.next_retry_at) >= started + expectedDelay);
    assert.ok(Date.parse(retry.next_retry_at) <= Date.now() + expectedDelay);
    assert.equal(fixture.messageView(alice, id).clientMessageId, id);
    assert.equal(fixture.messageView(alice, id).status, 'queued');
    assert.equal(fixture.messageView(alice, id).canonicalReceipt, undefined);
    assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
    fixture.makeDue(alice, id);
  }

  await fixture.service.flushPending(alice);
  assert.equal(fixture.sends[0].body.clientMessageId, id);
  const accepted = fixture.accepted.get(`${alice}:${id}`);
  assert.equal(fixture.messageView(alice, accepted.id).status, 'sent');
});

test('a guarded 401 uses the existing auth refresh path before the same durable send retries', { timeout: 10_000 }, async (t) => {
  const wire = createCertificationWire();
  const fixture = createFixture(t, { wire });
  const id = 'guarded-stale-token';
  fixture.login(alice, aliceSession, 'before-refresh');
  fixture.setRefreshTokens(alice, aliceSession);
  await fixture.enqueue(alice, id);
  // Even a matching business code cannot override an authentication failure.
  wire.failNextGuard(({ json }) => json({ code: 'MESSAGING_BLOCKED' }, 401));
  await fixture.service.flushPending(alice);
  const pending = fixture.outbox(alice, id);
  assert.equal(pending.status, 'queued');
  assert.equal(pending.error_code, 'chat_auth_refresh_required');
  assert.equal(fixture.authRefreshRequests, 1);
  assert.ok(pending.next_retry_at);
  assert.equal(fixture.accepted.size, 0);

  fixture.makeDue(alice, id);
  await fixture.service.flushPending(alice);
  assert.equal(fixture.sends[0].claims.revision, 'after-refresh');
  assert.equal(fixture.sends[0].body.clientMessageId, id);
  const accepted = fixture.accepted.get(`${alice}:${id}`);
  assert.equal(fixture.messageView(alice, accepted.id).status, 'sent');
});

test('malformed 403 and unexpected guard response shapes stay bounded and cannot assert consent denial', { timeout: 10_000 }, async (t) => {
  const responses = [
    ({ json }) => json({ code: 'OTHER_FORBIDDEN' }, 403),
    ({ json }) => json({ code: 'MESSAGING_BLOCKED', ok: true }, 403),
    ({ json }) => json([{ code: 'MESSAGING_BLOCKED' }], 403),
    () => new Response('{', { status: 403, headers: { 'Content-Type': 'application/json' } }),
    () => new Response('{"code":"MESSAGING_BLOCKED"}', { status: 403 }),
    () => new Response(' '.repeat(1024) + '{"code":"MESSAGING_BLOCKED"}', {
      status: 403, headers: { 'Content-Type': 'application/json' },
    }),
    ({ json }) => json({ ok: false, code: 'MESSAGING_BLOCKED' }),
  ];
  for (const [index, respond] of responses.entries()) {
    // Each malformed response must reach transport independently; a prior
    // uncertain response now correctly blocks later rows in its conversation.
    const wire = createCertificationWire();
    const fixture = createFixture(t, { wire });
    fixture.login(alice, aliceSession);
    const id = `unknown-guarded-response-${index}`;
    await fixture.enqueue(alice, id);
    wire.failNextGuard(respond);
    await fixture.service.flushPending(alice);
    const row = fixture.outbox(alice, id);
    assert.equal(row.status, 'queued', id);
    assert.equal(row.error_code, 'send_failed', id);
    assert.ok(row.next_retry_at, id);
    assert.equal(fixture.messageView(alice, id).text, 'A fixture message');
    assert.equal(fixture.authRefreshRequests, 0);
    assert.equal(fixture.accepted.size, 0);
  }
});

test('duplicate flushes wait for denial and account switch fences the asynchronous error decode', { timeout: 10_000 }, async (t) => {
  const wire = createCertificationWire();
  const fixture = createFixture(t, { wire, captureTimers: true });
  const id = 'in-flight-consent-denial';
  const otherId = 'other-account-pending-send';
  const started = deferred();
  const release = deferred();
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, id);
  await fixture.enqueue(bob, otherId);
  wire.failNextGuard(({ json }) => {
    const response = json({ code: 'MESSAGING_BLOCKED' }, 403);
    const read = response.text.bind(response);
    response.text = async () => {
      started.resolve();
      await release.promise;
      return read();
    };
    return response;
  });
  const dispatch = fixture.service.flushPending(alice);
  await started.promise;
  const duplicate = fixture.service.flushPending(alice);
  fixture.login(bob, bobSession);
  release.resolve();
  await Promise.all([dispatch, duplicate]);

  assert.equal(wire.requests.length, 1);
  assert.equal(fixture.outbox(alice, id).status, 'sending');
  assert.equal(fixture.outbox(alice, id).error_code, null);
  assert.equal(fixture.outbox(bob, otherId).status, 'queued');
  assert.equal(fixture.outbox(bob, otherId).error_code, null);
  assert.equal(fixture.runNextTimer(), false);
  fixture.login(alice, aliceReturnSession);
  wire.revokeConsent();
  await Promise.all([fixture.service.flushPending(alice), fixture.service.flushPending(alice)]);
  const parked = fixture.outbox(alice, id);
  assert.equal(wire.requests.length, 1);
  assert.equal(parked.status, 'queued');
  assert.equal(parked.attempt_count, 1);
  fixture.makeDue(alice, id);
  await fixture.service.flushPending(alice);
  assert.equal(wire.requests.length, 2);
  const unresolved = fixture.outbox(alice, id);
  assert.equal(unresolved.status, 'queued');
  assert.equal(unresolved.attempt_count, 2);
  assert.equal(unresolved.error_code, 'CHAT_GUARDED_RECONCILE_ONLY');
  assert.ok(unresolved.next_retry_at);
  assert.equal(fixture.messageView(alice, id).clientMessageId, id);
  assert.equal(fixture.outbox(bob, otherId).status, 'queued');
});

for (const platform of ['ios', 'android']) {
  test(`publishes both durable rows together before notifying observers on ${platform}`, async (t) => {
    const fixture = createFixture(t, { platform });
    const observations = [];
    const stopObserving = fixture.repository.observeMessages(alice, peer, () => {
      observations.push([fixture.message(alice, 'atomic')?.status, fixture.outbox(alice, 'atomic')?.status, fixture.sqlite.isTransaction]);
    });
    t.after(stopObserving);

    await fixture.enqueue(alice, 'atomic');

    assert.deepEqual(observations, [['pending', 'queued', false]]);
    assert.equal(fixture.outbox(alice, 'atomic').local_message_id, fixture.message(alice, 'atomic').local_id);
  });

  test(`rolls back message and outbox and skips notification after a rejected second write on ${platform}`, async (t) => {
    const fixture = createFixture(t, { platform });
    let observations = 0;
    const stopObserving = fixture.repository.observeMessages(alice, peer, () => { observations++; });
    t.after(stopObserving);
    fixture.sqlite.exec(`create temp trigger fail_outbox before insert on chat_pending_outbox
      begin select raise(abort, 'fixture enqueue rejected'); end`);

    await assert.rejects(fixture.enqueue(alice, 'failed'), /fixture enqueue rejected/);

    assert.equal(fixture.message(alice, 'failed'), undefined);
    assert.equal(fixture.outbox(alice, 'failed'), undefined);
    assert.equal(observations, 0);
  });
}

test('real SQLite capacity failure leaves no phantom message and allows retry with the same identity', async (t) => {
  const fixture = createFixture(t);
  const { page_count: maxPages } = fixture.sqlite.prepare('pragma page_count').get();
  fixture.sqlite.exec(`pragma max_page_count = ${maxPages}`);
  const body = 'fixture draft '.repeat(12_000);

  await assert.rejects(fixture.enqueue(alice, 'disk-full', { body, payload: { text: body } }), /database or disk is full/);
  assert.equal(fixture.message(alice, 'disk-full'), undefined);
  assert.equal(fixture.outbox(alice, 'disk-full'), undefined);

  fixture.sqlite.exec(`pragma max_page_count = ${maxPages + 500}`);
  await fixture.enqueue(alice, 'disk-full', { body, payload: { text: body } });

  assert.equal(fixture.message(alice, 'disk-full').body, body);
  assert.equal(JSON.parse(fixture.outbox(alice, 'disk-full').payload_json).clientMessageId, 'disk-full');
});

test('a repeated enqueue for an existing identity preserves its attempt and original body', async (t) => {
  const fixture = createFixture(t);
  await fixture.enqueue(alice, 'same-id');
  const item = await fixture.repository.getOutboxItem(alice, 'same-id');
  assert.equal(await fixture.repository.markOutboxItemAttempting(item), true);

  await fixture.enqueue(alice, 'same-id', { body: 'A later draft', payload: { text: 'A later draft' } });

  assert.equal(fixture.outbox(alice, 'same-id').status, 'sending');
  assert.equal(fixture.outbox(alice, 'same-id').attempt_count, 1);
  assert.equal(fixture.message(alice, 'same-id').body, 'A fixture message');
  assert.equal(JSON.parse(fixture.outbox(alice, 'same-id').payload_json).text, 'A fixture message');
});

test('an outbox ID collision cannot replace another account’s work or leave an unmatched bubble', async (t) => {
  const fixture = createFixture(t);
  await fixture.enqueue(alice, 'legacy-id');

  await assert.rejects(fixture.enqueue(bob, 'legacy-id'), /chat_outbox_enqueue_identity_conflict/);

  assert.equal(fixture.message(alice, 'legacy-id').sender_user_id, alice);
  assert.equal(JSON.parse(fixture.outbox(alice, 'legacy-id').payload_json).senderId, alice);
  assert.equal(fixture.message(bob, 'legacy-id'), undefined);
  assert.equal(fixture.outbox(bob, 'legacy-id'), undefined);
});

test('atomic enqueue rejects mismatched sender, recipient, or protocol identity before writing', async (t) => {
  const fixture = createFixture(t);
  for (const payload of [{ senderId: bob }, { receiverId: bob }, { clientMessageId: 'another-id' }]) {
    await assert.rejects(fixture.enqueue(alice, 'mismatched', { payload }), /chat_outbox_enqueue_identity_mismatch/);
    assert.equal(fixture.message(alice, 'mismatched'), undefined);
    assert.equal(fixture.outbox(alice, 'mismatched'), undefined);
  }
});

test('hydration preserves a legacy orphan’s content but classifies it as an incomplete local enqueue', async (t) => {
  const fixture = createFixture(t);
  const orphanId = 'temp-legacy-orphan';
  const intactId = 'temp-intact';
  await fixture.enqueue(alice, orphanId, { body: 'Recoverable older draft' });
  await fixture.enqueue(alice, intactId);
  fixture.sqlite.prepare('delete from chat_pending_outbox where owner_user_id = ? and local_message_id = ?')
    .run(alice, orphanId);

  const hydrated = await fixture.repository.getMessages(alice, peer);
  const orphan = hydrated.find((row) => row.id === orphanId);
  assert.equal(orphan.status, 'failed');
  assert.equal(orphan.error_code, 'local_enqueue_incomplete');
  assert.equal(orphan.body, 'Recoverable older draft');
  assert.equal(hydrated.find((row) => row.id === intactId).status, 'pending');
  assert.deepEqual((await fixture.repository.getPendingOutboxItems(alice)).map((row) => row.local_message_id), [intactId]);
});

test('quick reply rejects when persistence fails and never starts transport', async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  fixture.sqlite.exec(`create temp trigger fail_outbox before insert on chat_pending_outbox
    begin select raise(abort, 'fixture quick reply rejected'); end`);

  await assert.rejects(fixture.service.queueTextMessage({ ownerUserId: alice, threadId: peer, text: 'Quick reply draft' }), /fixture quick reply rejected/);

  assert.equal(fixture.sqlite.prepare('select count(*) as count from chat_messages').get().count, 0);
  assert.equal(fixture.sqlite.prepare('select count(*) as count from chat_pending_outbox').get().count, 0);
  assert.deepEqual(fixture.sends, []);
});

test('emoji, mood sticker and provider GIF keep their own kind through durable enqueue and dispatch', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  const providerMedia = {
    schemaVersion: 1, provider: 'giphy', providerMediaId: 'fixture_gif',
    title: 'Fixture GIF', width: 200, height: 120, kind: 'giphy_gif',
  };
  const inputs = [
    { id: 'emoji', type: 'text', text: '✨🧡', wireType: 'text' },
    { id: 'mood', type: 'mood_sticker', text: 'fixture sticker', wireType: 'mood_sticker' },
    { id: 'gif', type: 'image', text: '', mediaKind: 'giphy_gif', providerMedia, wireType: 'provider_expression' },
  ];
  for (const { wireType, ...message } of inputs) {
    const queued = await fixture.enqueueDraft({
      ...message, clientMessageId: message.id, senderId: alice, timestamp: new Date(originalTime),
      reactions: [], status: 'sending',
    });
    assert.equal(queued.type, message.type);
    assert.equal(queued.status, 'queued');
    assert.equal(fixture.message(alice, message.id).status, 'pending');
    assert.equal(JSON.parse(fixture.outbox(alice, message.id).payload_json).messageType, wireType);
  }

  await fixture.service.flushPending(alice);

  for (const message of inputs) {
    const { body } = fixture.sends.find((send) => send.body.clientMessageId === message.id);
    assert.equal(body.messageType, message.wireType);
    assert.equal(body.text, message.text);
    assert.equal(fixture.message(alice, `server-${message.id}`).message_type, message.type);
  }
  assert.deepEqual(fixture.sends.find((send) => send.body.clientMessageId === 'gif').body.providerMedia, providerMedia);
});

test('restart preserves message identity and staged photo and voice references', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-chat-integrity-'));
  const fixture = createFixture(t, { filename: path.join(directory, 'chat.sqlite') });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const photoFile = 'file:///fixture-only/photo.jpg';
  const voiceFile = 'file:///fixture-only/voice.m4a';
  await fixture.enqueue(alice, 'photo', {
    type: 'image', metadata: JSON.stringify({ imageUrl: photoFile }),
    payload: { kind: 'chat_media_send', mediaType: 'image', files: [{ localUri: photoFile, attachmentId: 'photo-file' }] },
  });
  await fixture.enqueue(alice, 'voice', {
    type: 'voice', metadata: JSON.stringify({ audioUrl: voiceFile }),
    payload: { kind: 'chat_voice_send', localUri: voiceFile, attachmentId: 'voice-file' },
  });
  await fixture.enqueue(alice, 'text-restart');

  fixture.restart();
  const queued = await fixture.repository.getPendingOutboxItems(alice);

  assert.equal(queued.length, 3);
  const photo = JSON.parse(fixture.outbox(alice, 'photo').payload_json);
  const voice = JSON.parse(fixture.outbox(alice, 'voice').payload_json);
  assert.equal(photo.clientMessageId, fixture.message(alice, 'photo').local_id);
  assert.equal(voice.clientMessageId, fixture.message(alice, 'voice').local_id);
  assert.deepEqual(photo.files, [{ localUri: photoFile, attachmentId: 'photo-file' }]);
  assert.equal(voice.localUri, voiceFile);
  assert.equal(voice.attachmentId, 'voice-file');
  assert.deepEqual(await fixture.repository.getPendingOutboxItems(bob), []);
});

test('a response lost after server acceptance reconciles its original message without another send', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'response-loss');
  fixture.loseResponse();

  await fixture.service.flushPending(alice);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.accepted.size, 1);
  assert.ok(fixture.outbox(alice, 'response-loss'));
  assert.notEqual(fixture.message(alice, 'response-loss').status, 'sent');

  fixture.makeDue(alice, 'response-loss');
  await fixture.service.flushPending(alice);

  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.reads.at(-1).id, 'response-loss');
  assert.equal(fixture.message(alice, 'response-loss'), undefined);
  assert.equal(fixture.message(alice, 'server-response-loss').status, 'sent');
  assert.equal(fixture.outbox(alice, 'response-loss').status, 'sent');
});

test('manual status check only looks up an uncertain text and settles exact server evidence', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  const id = 'manual-uncertain-check';
  await fixture.enqueue(alice, id);
  fixture.loseResponse();
  await fixture.service.flushPending(alice);
  const accepted = fixture.accepted.get(`${alice}:${id}`);
  fixture.sqlite.prepare('update chat_pending_outbox set error_code = ? where owner_user_id = ? and local_message_id = ?')
    .run('CHAT_GUARDED_RECONCILE_ONLY', alice, id);
  fixture.sqlite.prepare(`insert into chat_outbox_recovery_quarantine
    (outbox_id, owner_user_id, recovery_generation_id, recovery_target_id) values (?, ?, ?, ?)`)
    .run(id, alice, 'new-generation', 'new-target');
  const quarantinedReads = fixture.reads.length;
  assert.equal(await fixture.service.checkGuardedTextOutcome(alice, id), 'unavailable');
  assert.equal(fixture.reads.length, quarantinedReads);
  fixture.sqlite.prepare('delete from chat_outbox_recovery_quarantine where outbox_id = ?').run(id);
  fixture.accepted.delete(`${alice}:${id}`);
  const readsBefore = fixture.reads.length;
  const firstCheck = fixture.service.checkGuardedTextOutcome(alice, id);
  const duplicateCheck = fixture.service.checkGuardedTextOutcome(alice, id);
  assert.deepEqual(await Promise.all([firstCheck, duplicateCheck]), ['unresolved', 'unresolved']);
  assert.equal(fixture.reads.length, readsBefore + 1);
  assert.equal(fixture.outbox(alice, id).status, 'queued');
  assert.equal(fixture.sends.length, 1);
  fixture.accepted.set(`${alice}:${id}`, { ...accepted, receiver_id: bob });
  assert.equal(await fixture.service.checkGuardedTextOutcome(alice, id), 'unavailable');
  assert.equal(fixture.outbox(alice, id).status, 'queued');
  fixture.setConnection(false);
  assert.equal(await fixture.service.checkGuardedTextOutcome(alice, id), 'unavailable');
  assert.equal(fixture.sends.length, 1);
  fixture.setConnection(true);
  fixture.accepted.set(`${alice}:${id}`, accepted);
  assert.equal(await fixture.service.checkGuardedTextOutcome(alice, id), 'confirmed');
  assert.equal(fixture.outbox(alice, id).status, 'sent');
  assert.equal(fixture.message(alice, `server-${id}`).status, 'sent');
  assert.equal(fixture.sends.length, 1);
  assert.equal(await fixture.service.checkGuardedTextOutcome(bob, id), 'unavailable');
});

test('manual status check fences account switches while lookup is in flight', { timeout: 10_000 }, async (t) => {
  const started = deferred();
  const release = deferred();
  let pauseLookup = false;
  const fixture = createFixture(t, { wire: {
    async fetch({ url, accepted, json }) {
      if (pauseLookup && url.pathname === '/rest/v1/messages') {
        started.resolve();
        await release.promise;
        return json([accepted.get(`${alice}:status-switch`)]);
      }
      return null;
    },
  } });
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'status-switch');
  fixture.loseResponse();
  await fixture.service.flushPending(alice);
  fixture.sqlite.prepare('update chat_pending_outbox set error_code = ? where owner_user_id = ? and local_message_id = ?')
    .run('CHAT_GUARDED_RECONCILE_ONLY', alice, 'status-switch');
  pauseLookup = true;
  const check = fixture.service.checkGuardedTextOutcome(alice, 'status-switch');
  await started.promise;
  fixture.login(bob, bobSession);
  release.resolve();
  assert.equal(await check, 'unavailable');
  assert.equal(fixture.outbox(alice, 'status-switch').status, 'queued');
  assert.equal(fixture.sends.length, 1);
});

test('manual status check does not overlap an active outbox worker', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'active-worker');
  const pause = fixture.pauseSend();
  const worker = fixture.service.flushPending(alice);
  await pause.started.promise;
  const count = fixture.sends.length;
  assert.equal(await fixture.service.checkGuardedTextOutcome(alice, 'active-worker'), 'unavailable');
  assert.equal(fixture.sends.length, count);
  pause.release.resolve();
  await worker;
});

test('outbox worker waits for a manual unknown-status lookup and does not resend', { timeout: 10_000 }, async (t) => {
  const started = deferred();
  const release = deferred();
  let pauseLookup = false;
  const fixture = createFixture(t, { wire: {
    async fetch({ url, json }) {
      if (pauseLookup && url.pathname === '/rest/v1/messages') {
        pauseLookup = false;
        started.resolve();
        await release.promise;
        return json([]);
      }
      return null;
    },
  } });
  fixture.login(alice, aliceSession);
  const id = 'status-before-worker';
  await fixture.enqueue(alice, id);
  fixture.loseResponse();
  await fixture.service.flushPending(alice);
  fixture.accepted.delete(`${alice}:${id}`);
  fixture.sqlite.prepare('update chat_pending_outbox set error_code = ?, next_retry_at = null where owner_user_id = ? and local_message_id = ?')
    .run('CHAT_GUARDED_RECONCILE_ONLY', alice, id);
  pauseLookup = true;
  const check = fixture.service.checkGuardedTextOutcome(alice, id);
  await started.promise;
  const worker = fixture.service.flushPending(alice);
  assert.equal(fixture.sends.length, 1);
  release.resolve();
  assert.equal(await check, 'unresolved');
  await worker;
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.outbox(alice, id).status, 'queued');
});

test('staging maintenance and missing control preserve queued operations before writes', async (t) => {
  const fixture = createFixture(t, { staging: true });
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'held-text');
  await fixture.enqueue(alice, 'held-photo', {
    type: 'image',
    payload: { kind: 'chat_media_send', ...createFixturePhoto('held-photo') },
  });
  const queuedText = fixture.outbox(alice, 'held-text');
  const queuedPhoto = fixture.outbox(alice, 'held-photo');
  fixture.setMaintenance(null);
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  fixture.setMaintenance({ held: true, revision: '2' });
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  assert.deepEqual(fixture.outbox(alice, 'held-text'), queuedText);
  assert.deepEqual(fixture.outbox(alice, 'held-photo'), queuedPhoto);
  assert.deepEqual(fixture.sends, []);
  assert.deepEqual(fixture.uploads, []);
  assert.deepEqual(fixture.removedSources, []);
  fixture.setMaintenance({ held: false, revision: '3' });
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 2);
  assert.equal(fixture.accepted.size, 2);
});

test('a late staging hold retains the text claim and reconciles a prior commit', async (t) => {
  const fixture = createFixture(t, { staging: true });
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'maintenance-race');
  const queued = fixture.outbox(alice, 'maintenance-race');
  fixture.denyOnMaintenance('after_acceptance');
  assert.equal((await fixture.service.flushPending(alice)).failedCount, 0);
  const held = fixture.outbox(alice, 'maintenance-race');
  assert.equal(held.status, 'queued');
  assert.equal(held.attempt_count, queued.attempt_count + 1);
  assert.equal(held.error_code, maintenanceCode);
  assert.deepEqual(JSON.parse(held.payload_json), {
    ...JSON.parse(queued.payload_json), guardedDeliveryState: 'uncertain',
  });
  assert.equal(await fixture.service.cancelMessage(alice, 'maintenance-race'), false);
  assert.equal(fixture.sends.length, 1);
  fixture.makeDue(alice, 'maintenance-race');
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 1);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.outbox(alice, 'maintenance-race').status, 'sent');
});

test('a staging publication hold preserves the media source and unresolved outcome fence', async (t) => {
  const fixture = createFixture(t, { staging: true });
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'maintenance-media-race', {
    type: 'image',
    payload: { kind: 'chat_media_send', ...createFixturePhoto('maintenance-media-race') },
  });
  fixture.denyOnMaintenance('before_acceptance');
  assert.equal((await fixture.service.flushPending(alice)).failedCount, 0);
  const held = fixture.outbox(alice, 'maintenance-media-race');
  assert.equal(held.status, 'queued');
  assert.equal(held.attempt_count, 0);
  assert.equal(held.error_code, maintenanceCode);
  assert.equal(JSON.parse(held.payload_json).publicationOutcomeRequired, true);
  assert.deepEqual(fixture.removedSources, []);
  assert.equal(fixture.accepted.size, 0);
});

test('disabled plaintext view-once stays held while staging is in maintenance', async (t) => {
  const fixture = createFixture(t, { staging: true });
  fixture.login(alice, aliceSession);
  fixture.setMaintenance({ held: true, revision: '2' });
  await assert.rejects(fixture.sendViewOncePhoto({
    senderId: alice, receiverId: peer, clientMessageId: 'test-view-once-maintenance',
    ...createFixturePhoto('test-view-once-maintenance'),
  }), /view_once_plaintext_disabled/);
  assert.deepEqual(fixture.uploads, []);
  assert.deepEqual(fixture.sends, []);
  assert.deepEqual(fixture.removedSources, []);
});

test('logout retains pending content and later same-account login can deliver it', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'logout');

  fixture.logout();
  await fixture.service.flushPending(alice);
  assert.equal(fixture.outbox(alice, 'logout').status, 'queued');
  assert.equal(fixture.message(alice, 'logout').body, 'A fixture message');
  assert.equal(fixture.sends.length, 0);

  fixture.login(alice, aliceReturnSession);
  await fixture.service.flushPending(alice);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.sends[0].claims.session_id, aliceReturnSession);
  assert.equal(fixture.message(alice, 'server-logout').status, 'sent');
});

test('account switch after the local attempt write fences the network request', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'switch-before-send');
  const attemptRecorded = deferred();
  const continueAfterSwitch = deferred();
  const originalMark = fixture.repository.markOutboxItemAttempting.bind(fixture.repository);
  fixture.repository.markOutboxItemAttempting = async (...args) => {
    await originalMark(...args);
    attemptRecorded.resolve();
    await continueAfterSwitch.promise;
  };

  const dispatch = fixture.service.flushPending(alice);
  await attemptRecorded.promise;
  fixture.login(bob, bobSession);
  continueAfterSwitch.resolve();
  await dispatch;

  assert.equal(fixture.sends.length, 0);
  assert.equal(fixture.reads.length, 0);
  assert.ok(fixture.outbox(alice, 'switch-before-send'));
  assert.equal(fixture.message(bob, 'switch-before-send'), undefined);
});

test('account B can send normally while stale completion from A cannot settle or dispatch the remaining A snapshot', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'alice-01');
  await fixture.enqueue(alice, 'alice-02');
  await fixture.enqueue(bob, 'bob-work');

  const paused = fixture.pauseSend();
  const firstFlush = fixture.service.flushPending(alice);
  await paused.started.promise;
  fixture.login(bob, bobSession);
  await fixture.service.flushPending(bob);
  paused.release.resolve();
  await firstFlush;

  assert.deepEqual(fixture.sends.map(({ claims, body }) => [claims.sub, body.clientMessageId]), [
    [alice, 'alice-01'], [bob, 'bob-work'],
  ]);
  assert.equal(fixture.message(bob, 'server-bob-work').status, 'sent');
  assert.equal(fixture.message(alice, 'server-alice-01'), undefined);
  assert.equal(fixture.message(bob, 'server-alice-01'), undefined);
  assert.equal(fixture.outbox(alice, 'alice-02').status, 'queued');
});

test('A → B → A invalidates the old completion but the recovered account can reconcile it', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'aba');
  const paused = fixture.pauseSend();
  const firstFlush = fixture.service.flushPending(alice);
  await paused.started.promise;
  fixture.login(bob, bobSession);
  fixture.login(alice, aliceReturnSession);
  paused.release.resolve();
  await firstFlush;

  assert.equal(fixture.message(alice, 'server-aba'), undefined);
  assert.ok(fixture.outbox(alice, 'aba'));

  fixture.makeDue(alice, 'aba');
  await fixture.service.flushPending(alice);

  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.reads.at(-1).claims.session_id, aliceReturnSession);
  assert.equal(fixture.message(alice, 'server-aba').status, 'sent');
});

test('settlement waiting for the local transaction revalidates its session before updating rows', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t, { platform: 'android' });
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'queued-settlement');
  const settlementCalled = deferred();
  const allowSettlement = deferred();
  const settle = fixture.repository.settleOutboxMessage.bind(fixture.repository);
  fixture.repository.settleOutboxMessage = async (...args) => {
    settlementCalled.resolve();
    await allowSettlement.promise;
    return settle(...args);
  };

  const dispatch = fixture.service.flushPending(alice);
  await settlementCalled.promise;
  fixture.login(bob, bobSession);
  allowSettlement.resolve();
  await dispatch;

  assert.equal(fixture.sends.length, 1);
  assert.ok(fixture.outbox(alice, 'queued-settlement'));
  assert.equal(fixture.message(alice, 'server-queued-settlement'), undefined);
  assert.equal(fixture.message(bob, 'server-queued-settlement'), undefined);
});

test('account switch during the async settlement fallback rolls back partial SQL writes', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t, { forceAsyncTransactions: true });
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'interrupted-transaction');
  const write = fixture.pauseAsyncWrite((sql) => sql.includes('insert into chat_messages'));
  const dispatch = fixture.service.flushPending(alice);
  await write.started.promise;
  assert.equal(fixture.sqlite.isTransaction, true);
  assert.equal(fixture.message(alice, 'server-interrupted-transaction').status, 'sent');
  fixture.login(bob, bobSession);
  write.release.resolve();
  await dispatch;

  assert.equal(fixture.sqlite.isTransaction, false);
  assert.equal(fixture.message(alice, 'server-interrupted-transaction'), undefined);
  assert.equal(fixture.message(bob, 'server-interrupted-transaction'), undefined);
  assert.ok(fixture.outbox(alice, 'interrupted-transaction'));
});

test('same-session refresh leaves the in-flight request valid and the next send uses the refreshed token', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession, 'token-one');
  await fixture.enqueue(alice, 'refresh-01');
  await fixture.enqueue(alice, 'refresh-02');
  const paused = fixture.pauseSend();
  const dispatch = fixture.service.flushPending(alice);
  await paused.started.promise;
  fixture.login(alice, aliceSession, 'token-two');
  paused.release.resolve();
  await dispatch;

  assert.deepEqual(fixture.sends.map(({ claims }) => claims.revision), ['token-one', 'token-two']);
  assert.equal(fixture.message(alice, 'server-refresh-01').status, 'sent');
  assert.equal(fixture.message(alice, 'server-refresh-02').status, 'sent');
});

test('an expired session cannot submit and a valid refreshed session can recover the pending item', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession, 'expiring-token', 60);
  await fixture.enqueue(alice, 'expired-token');

  fixture.advanceSessionTime(61);
  await fixture.service.flushPending(alice);
  assert.equal(fixture.sends.length, 0);
  assert.equal(fixture.outbox(alice, 'expired-token').status, 'queued');

  fixture.login(alice, aliceSession, 'renewed-token');
  await fixture.service.flushPending(alice);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.sends[0].claims.revision, 'renewed-token');
  assert.equal(fixture.message(alice, 'server-expired-token').status, 'sent');
});

test('a restarted process dispatches recovered text exactly once with the same durable ID', { timeout: 10_000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-chat-restart-'));
  const fixture = createFixture(t, { filename: path.join(directory, 'chat.sqlite') });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  await fixture.enqueue(alice, 'restart-id');
  fixture.restart();
  fixture.login(alice, aliceSession);

  await fixture.service.flushPending(alice);
  await fixture.service.flushPending(alice);

  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.sends[0].body.clientMessageId, 'restart-id');
  assert.equal(fixture.message(alice, 'server-restart-id').local_id, 'restart-id');
  assert.equal(fixture.message(alice, 'server-restart-id').status, 'sent');
});

test('concurrent reconnect and foreground flush requests cannot duplicate transport', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'single-send');
  const paused = fixture.pauseSend();
  const scheduled = fixture.service.flushPending(alice);
  await paused.started.promise;
  const concurrent = fixture.service.flushPending(alice);
  paused.release.resolve();
  await Promise.all([scheduled, concurrent]);

  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.message(alice, 'server-single-send').status, 'sent');
});

const queueFixtureIds = (size) =>
  Array.from({ length: size }, (_, index) => `m15-queue-${String(index).padStart(3, '0')}`);

for (const size of [1, 25, 26, 50, 100]) {
  test(`drains ${size} eligible messages once in stable order even when their timestamps tie`, { timeout: 10_000 }, async (t) => {
    const fixture = createFixture(t);
    const ids = queueFixtureIds(size);
    fixture.login(alice, aliceSession);
    for (const id of [...ids].reverse()) await fixture.enqueue(alice, id);

    const result = await fixture.service.flushPending(alice);

    assert.equal(result.sentCount, size);
    assert.equal(result.failedCount, 0);
    assert.deepEqual(fixture.sends.map(({ body }) => body.clientMessageId), [...ids].reverse());
    assert.equal((await fixture.repository.getPendingOutboxItems(alice)).length, 0);
  });
}

test('a capped pass schedules another foreground pass for an interrupted item beyond row 100', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t, { captureTimers: true });
  const ids = queueFixtureIds(101);
  fixture.login(alice, aliceSession);
  for (const id of ids) await fixture.enqueue(alice, id);
  fixture.sqlite.prepare(`update chat_pending_outbox set status = 'sending', attempt_count = 1, updated_at = ?
    where local_message_id = ?`).run(new Date().toISOString(), ids[100]);

  const first = await fixture.service.flushPending(alice);
  assert.equal(first.sentCount, 100);

  assert.equal(fixture.runNextTimer(), true);
  await fixture.service.flushPending(alice);
  assert.equal(fixture.outbox(alice, ids[100]).status, 'queued');
  assert.equal(fixture.outbox(alice, ids[100]).attempt_count, 1);
  assert.equal(fixture.sends.length, 100);
  fixture.makeDue(alice, ids[100]);
  const pause = fixture.pauseSend();
  assert.equal(fixture.runNextTimer(), true);
  await pause.started.promise;
  const joined = fixture.service.flushPending(alice);
  pause.release.resolve();
  await joined;
  assert.equal(fixture.outbox(alice, ids[100]).status, 'sent');
  assert.deepEqual(fixture.sends.map(({ body }) => body.clientMessageId), ids);
  assert.equal(fixture.runNextTimer(), false);
});

test('a scheduled continuation from an earlier A session cannot run after A switches away and returns', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t, { captureTimers: true });
  const ids = queueFixtureIds(3);
  fixture.login(alice, aliceSession);
  for (const id of ids) await fixture.enqueue(alice, id);
  assert.equal((await fixture.service.flushPending(alice, { limit: 1 })).sentCount, 1);

  fixture.login(bob, bobSession);
  fixture.login(alice, aliceReturnSession);
  assert.equal(fixture.runNextTimer(), true);
  assert.equal(fixture.sends.length, 1);

  assert.equal((await fixture.service.flushPending(alice)).sentCount, 2);
  assert.deepEqual(fixture.sends.map(({ body }) => body.clientMessageId), ids);
  assert.equal(fixture.runNextTimer(), false);
});

test('network interruption preserves successes and pauses later sends until recovery', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  const ids = queueFixtureIds(26);
  fixture.login(alice, aliceSession);
  for (const id of ids) await fixture.enqueue(alice, id);
  const pause = fixture.pauseSend();
  const interrupted = fixture.service.flushPending(alice);
  await pause.started.promise;
  fixture.setConnection(false);
  pause.release.resolve();

  const partial = await interrupted;
  assert.equal(partial.sentCount, 1);
  assert.equal(partial.failedCount, 1);
  assert.deepEqual(fixture.sends.map(({ body }) => body.clientMessageId), ids.slice(0, 2));
  assert.equal(fixture.outbox(alice, ids[0]).status, 'sent');
  assert.ok(fixture.outbox(alice, ids[1]).next_retry_at);
  assert.equal(fixture.outbox(alice, ids[2]).attempt_count, 0);

  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  fixture.setConnection(true);
  const continued = await fixture.service.flushPending(alice);
  assert.equal(continued.sentCount, 0);
  assert.equal(fixture.outbox(alice, ids[1]).status, 'queued');
  assert.equal(fixture.outbox(alice, ids[2]).attempt_count, 0);

  fixture.makeDue(alice, ids[1]);
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 25);
  assert.equal(fixture.accepted.size, 26);
  assert.equal(fixture.sends.filter(({ body }) => body.clientMessageId === ids[0]).length, 1);
  assert.equal(fixture.sends.filter(({ body }) => body.clientMessageId === ids[1]).length, 2);
});

test('R06: a held conversation does not block another conversation in the same page', async (t) => {
  const fixture = createFixture(t, { captureTimers: true });
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'a-held');
  await fixture.enqueue(alice, 'b-held-successor');
  await fixture.enqueue(alice, 'c-independent');
  fixture.sqlite.prepare("update chat_pending_outbox set thread_id = 'held-peer' where id in ('a-held', 'b-held-successor')").run();
  fixture.sqlite.prepare("update chat_pending_outbox set next_retry_at = ? where id = 'a-held'").run('9999-01-01T00:00:00.000Z');
  const result = await fixture.service.flushPending(alice);
  assert.equal(result.sentCount, 1);
  assert.equal(fixture.outbox(alice, 'b-held-successor').attempt_count, 0);
  assert.deepEqual(fixture.sends.map(({ body }) => body.clientMessageId), ['c-independent']);
});

test('R06: a transient failure blocks its later row but the same page advances another conversation', async (t) => {
  const wire = createCertificationWire();
  const fixture = createFixture(t, { wire });
  const otherPeer = '44444444-4444-4444-8444-444444444444';
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'a-attempt');
  await fixture.enqueue(alice, 'b-wait');
  await fixture.enqueue(alice, 'c-other');
  fixture.sqlite.prepare("update chat_pending_outbox set thread_id = ?, payload_json = json_set(payload_json, '$.receiverId', ?) where id = 'c-other'").run(otherPeer, otherPeer);
  fixture.sqlite.prepare("update chat_messages set thread_id = ?, receiver_user_id = ? where local_id = 'c-other'").run(otherPeer, otherPeer);
  wire.failNextGuard(({ json }) => json({ code: 'UNAVAILABLE' }, 503));
  const result = await fixture.service.flushPending(alice);
  assert.equal(result.failedCount, 1);
  assert.equal(result.sentCount, 1);
  assert.equal(fixture.outbox(alice, 'a-attempt').attempt_count, 1);
  assert.equal(fixture.outbox(alice, 'b-wait').attempt_count, 0);
  assert.deepEqual(fixture.sends.map(({ body }) => body.clientMessageId), ['c-other']);
});

test('R06: requeuing an earlier failure while a page is in flight prevents its successor from being claimed', async (t) => {
  const fixture = createFixture(t);
  const otherPeer = '44444444-4444-4444-8444-444444444444';
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'a-other');
  await fixture.enqueue(alice, 'b-earlier');
  await fixture.enqueue(alice, 'c-later');
  fixture.sqlite.prepare("update chat_pending_outbox set thread_id = ?, payload_json = json_set(payload_json, '$.receiverId', ?) where id = 'a-other'").run(otherPeer, otherPeer);
  fixture.sqlite.prepare("update chat_messages set thread_id = ?, receiver_user_id = ? where local_id = 'a-other'").run(otherPeer, otherPeer);
  fixture.sqlite.prepare("update chat_pending_outbox set status = 'failed', payload_json = json_set(payload_json, '$.guardedDeliveryState', 'rejected') where id = 'b-earlier'").run();
  const paused = fixture.pauseSend();
  const running = fixture.service.flushPending(alice);
  await paused.started.promise;
  assert.equal((await fixture.service.retryMessage(alice, 'b-earlier', { flush: false })).requeued, true);
  paused.release.resolve();
  await running;
  assert.equal(fixture.outbox(alice, 'c-later').attempt_count, 0);
  assert.deepEqual(fixture.sends.map(({ body }) => body.clientMessageId), ['a-other']);
  await fixture.service.flushPending(alice);
  assert.deepEqual(fixture.sends.map(({ body }) => body.clientMessageId), ['a-other', 'b-earlier', 'c-later']);
});

test('a queued item cancelled during an earlier send stays cancelled and never reaches the server', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  const [first, cancelled, last] = queueFixtureIds(3);
  fixture.login(alice, aliceSession);
  for (const id of [first, cancelled, last]) await fixture.enqueue(alice, id);
  const pause = fixture.pauseSend();
  const flushing = fixture.service.flushPending(alice);
  await pause.started.promise;
  assert.equal(await fixture.service.cancelMessage(alice, cancelled), true);
  assert.equal(fixture.message(alice, cancelled), undefined);
  pause.release.resolve();

  await flushing;
  assert.equal(fixture.outbox(alice, cancelled).status, 'cancelled');
  assert.deepEqual(fixture.sends.map(({ body }) => body.clientMessageId), [first, last]);
});

test('an explicit rejection remains visible while later pages drain and retains its ID on manual retry', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  const ids = queueFixtureIds(26);
  fixture.login(alice, aliceSession);
  for (const id of ids) await fixture.enqueue(alice, id);
  fixture.denyClientMessage(ids[20]);

  const result = await fixture.service.flushPending(alice);
  assert.equal(result.sentCount, 25);
  assert.equal(result.failedCount, 1);
  assert.equal(fixture.message(alice, ids[20]).status, 'failed');
  assert.equal(fixture.outbox(alice, ids[25]).status, 'sent');

  fixture.allowClientMessage(ids[20]);
  const retry = await fixture.service.retryMessage(alice, ids[20]);
  assert.equal(retry.requeued, true);
  assert.equal(retry.result.sentCount, 1);
  assert.equal(fixture.message(alice, `server-${ids[20]}`).local_id, ids[20]);
});

test('quick replies use UUID client IDs while preserving legacy stored IDs', async (t) => {
  const fixture = createFixture(t);
  const legacyId = 'temp-text-legacy-fixture';
  await fixture.enqueue(alice, legacyId);
  for (const text of ['first reply', 'second reply']) {
    await fixture.service.queueTextMessage({ ownerUserId: alice, threadId: peer, text, flush: false });
  }
  const rows = await fixture.repository.getPendingOutboxItems(alice);
  const created = rows.filter((row) => row.local_message_id !== legacyId);
  assert.equal(created.length, 2);
  assert.notEqual(created[0].local_message_id, created[1].local_message_id);
  for (const row of created) {
    assert.match(row.local_message_id, /^temp-text-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(JSON.parse(row.payload_json).clientMessageId, row.local_message_id);
  }
  fixture.login(alice, aliceSession);
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 3);
  assert.ok(fixture.accepted.has(`${alice}:${legacyId}`));
});

test('voice upload and finalization use the originating session and retire the staged source after settlement', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  const uri = 'file:///fixture-only/voice.m4a';
  await fixture.enqueue(alice, 'voice-id', {
    type: 'voice',
    payload: {
      kind: 'chat_voice_send', localUri: uri, fileName: 'voice.m4a', contentType: 'audio/mp4',
      durationSeconds: 2, attachmentId: 'voice-attachment',
    },
  });

  await fixture.service.flushPending(alice);

  assert.equal(fixture.uploads[0].claims.sub, alice);
  assert.equal(fixture.uploads[0].localUri, uri);
  assert.equal(fixture.sends[0].claims.sub, alice);
  assert.equal(fixture.sends[0].body.clientMessageId, 'voice-id');
  assert.equal(fixture.sends[0].body.attachments[0].attachmentId, 'voice-attachment');
  assert.equal(fixture.message(alice, 'server-voice-id').status, 'sent');
  assert.deepEqual(fixture.removedSources, [uri]);
});

for (const kind of ['image', 'voice', 'view-once']) {
  test(`R06: ${kind} retains its local source when recovery quarantine rejects settlement`, { timeout: 10_000 }, async (t) => {
    const fixture = createFixture(t);
    const id = `quarantined-${kind}`;
    const photo = createFixturePhoto(id);
    fixture.login(alice, aliceSession);
    const options = kind === 'image'
      ? { type: 'image', payload: { kind: 'chat_media_send', ...photo } }
      : kind === 'voice'
        ? { type: 'voice', payload: { kind: 'chat_voice_send', localUri: 'file:///fixture-only/voice.m4a',
          fileName: 'voice.m4a', contentType: 'audio/mp4', durationSeconds: 2, attachmentId: 'voice-attachment' } }
        : { type: 'image', payload: { kind: 'chat_view_once_send', localUri: 'file:///fixture-only/ciphertext.jpg.enc',
          fileName: 'ciphertext.jpg.enc', contentType: 'image/jpeg', attachmentType: 'image', attachmentId: 'encrypted-image',
          encryptedKeySender: 'fixture', encryptedKeyReceiver: 'fixture', encryptedKeyNonce: 'fixture',
          encryptedMediaNonce: 'fixture', senderPublicKey: 'fixture',
          viewOncePolicyVersion: 'secure-view-once-v1', viewOnceSenderPolicyAttested: true } };
    await fixture.enqueue(alice, id, options);
    const paused = fixture.pauseSend();
    const flushing = fixture.service.flushPending(alice);
    await paused.started.promise;
    fixture.sqlite.prepare(`insert into chat_outbox_recovery_quarantine
      (outbox_id, owner_user_id, recovery_generation_id, recovery_target_id) values (?, ?, ?, ?)`)
      .run(id, alice, initialGeneration.generationId, initialGeneration.targetId);
    paused.release.resolve();
    const result = await flushing;
    assert.equal(result.sentCount, 0);
    assert.equal(fixture.accepted.size, 1);
    assert.equal(fixture.outbox(alice, id).status, 'sending');
    assert.equal(fixture.message(alice, `server-${id}`), undefined);
    assert.deepEqual(fixture.removedSources, []);
  });
}

test('superseded voice finalization cannot copy into active-account cache or remove the recoverable source', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  const uri = 'file:///fixture-only/paused-voice.m4a';
  await fixture.enqueue(alice, 'paused-voice', {
    type: 'voice',
    payload: {
      kind: 'chat_voice_send', localUri: uri, fileName: 'paused-voice.m4a', contentType: 'audio/mp4',
      durationSeconds: 2, attachmentId: 'voice-attachment',
    },
  });
  const paused = fixture.pauseSend();
  const dispatch = fixture.service.flushPending(alice);
  await paused.started.promise;
  fixture.login(bob, bobSession);
  paused.release.resolve();
  await dispatch;

  assert.equal(fixture.sends[0].claims.sub, alice);
  assert.deepEqual(fixture.cachedCopies, []);
  assert.deepEqual(fixture.removedSources, []);
  assert.equal(fixture.message(bob, 'server-paused-voice'), undefined);
  assert.equal(JSON.parse(fixture.outbox(alice, 'paused-voice').payload_json).localUri, uri);
});

const createFixturePhoto = (id) => ({
  attachmentId: `${id}-attachment`,
  mediaType: 'image',
  localUri: `file:///fixture-only/${id}.jpg`,
  fileName: `${id}.jpg`,
  contentType: 'image/jpeg',
  byteSize: 40_000,
  width: 640,
  height: 480,
  previewLocalUri: `file:///fixture-only/${id}-preview.jpg`,
  previewContentType: 'image/jpeg',
  previewByteSize: 12_000,
  previewWidth: 160,
  previewHeight: 120,
});

function createDiskBackedMediaFixture(t, wire) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-chat-terminal-outcome-'));
  const fixture = createFixture(t, { filename: path.join(directory, 'chat.sqlite'), captureTimers: true, wire });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return fixture;
}

function blockLocalTerminalWrites(sqlite) {
  sqlite.exec(`
    create temp trigger fixture_fail_terminal_writes before update of status on chat_pending_outbox
    when new.status in ('failed', 'cancelled')
    begin select raise(abort, 'fixture_terminal_storage_unavailable'); end;
  `);
}

function createRealModerationFixture(clientMessageId, decision = 'BLOCK') {
  const file = path.join(root, '__tests__', 'chat-photo-finalizer-compatibility.regression.test.cjs');
  const original = fs.readFileSync(file, 'utf8');
  const registration = "const test = require('node:test');";
  const recordModeration = "if (name === 'rpc_service_record_content_moderation_event') return { error: null };";
  assert.equal(original.split(registration).length, 2, 'Fixture registration seam changed');
  assert.equal(original.split(recordModeration).length, 2, 'Moderation RPC seam changed');
  const body = original
    .replace(registration, 'const test = () => {};')
    .replace("'e1000000-0000-4000-8000-000000000001'", JSON.stringify(alice))
    .replace("'e1000000-0000-4000-8000-000000000002'", JSON.stringify(peer))
    .replace("'media-compatibility-fixture'", JSON.stringify(clientMessageId))
    .replace(recordModeration, `
      if (name === 'rpc_service_record_content_moderation_event') {
        rows.content_moderation_events.unshift({
          actor_user_id: args.p_actor_user_id,
          target_user_id: args.p_target_user_id,
          content_type: args.p_content_type,
          client_content_id: args.p_client_content_id,
          decision: args.p_decision,
          failure_reason: args.p_failure_reason,
          status: args.p_decision === 'REVIEW' ? 'PENDING_REVIEW' : 'AUTO_CLOSED',
          created_at: new Date().toISOString(),
        });
        return { error: null };
      }
    `);
  const load = compileFunction(`${body}\nreturn { fixture, allowed };`, ['require', '__dirname'], { filename: file });
  const { fixture, allowed } = load(createRequire(file), path.dirname(file));
  return fixture({ moderationDecision: { ...allowed, decision, categories: ['synthetic_policy_result'] } });
}

const outcomeMode = 'get_publication_outcome';

test('M1.6D: the original double SQLite failure reopens and recovers the real Edge denial without replaying media', { timeout: 10_000 }, async (t) => {
  const id = 'temp-photo-crash-after-terminal-write-failure';
  const photo = { ...createFixturePhoto(id), attachmentId: 'd1732000-0000-4000-8000-000000000002' };
  const media = createRealModerationFixture(id);
  const calls = [];
  const fixture = createDiskBackedMediaFixture(t, {
    async fetch({ url, init, claims, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      const request = JSON.parse(init.body);
      if (request.mode === 'cancel' || request.mode === 'cancel_item') return undefined;
      assert.equal(claims.sub, alice);
      assert.equal(request.receiverId, peer);
      assert.equal(request.clientMessageId, id);
      if (calls.length === 0) {
        assert.equal(request.mode, 'moderate_image_batch');
        media.stage(request.attachments[0]);
      } else {
        assert.equal(request.mode, outcomeMode);
        assert.equal(request.attachments[0].attachmentId, photo.attachmentId);
      }
      const response = await media.invoke(request);
      calls.push([request.mode, response.status, response.body.outcome ?? response.body.error]);
      return json(response.body, response.status);
    },
  });
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, id, { type: 'image', payload: { kind: 'chat_media_send', ...photo } });
  blockLocalTerminalWrites(fixture.sqlite);

  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  const original = fixture.outbox(alice, id);
  assert.deepEqual([original.status, original.error_code, original.next_retry_at], ['sending', null, null]);
  assert.equal(JSON.parse(original.payload_json).localUri, photo.localUri);
  assert.equal(JSON.parse(original.payload_json).uploadCompleted, true);
  assert.equal(fixture.messageView(alice, id).canonicalReceipt, undefined);
  assert.deepEqual(calls, [['moderate_image_batch', 422, 'image_content_not_allowed']]);
  assert.equal(media.objects.size, 0);
  const uploadCount = fixture.uploads.length;
  const providerCount = media.moderationCalls;

  fixture.restart();
  assert.deepEqual(fixture.outbox(alice, id), original);
  fixture.login(bob, bobSession);
  assert.equal((await fixture.service.flushPending(bob)).attemptedCount, 0);
  assert.equal(calls.length, 1);
  fixture.login(alice, aliceReturnSession);
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);

  assert.deepEqual(calls, [
    ['moderate_image_batch', 422, 'image_content_not_allowed'],
    [outcomeMode, 200, 'TERMINALLY_REJECTED'],
  ]);
  const outcome = fixture.outbox(alice, id);
  assert.equal(outcome.local_message_id, id);
  assert.equal(outcome.owner_user_id, alice);
  assert.equal(outcome.attempt_count, original.attempt_count);
  assert.deepEqual([outcome.status, outcome.error_code, outcome.error_message, outcome.next_retry_at], [
    'cancelled', 'MEDIA_OUTCOME_REJECTED', 'image_content_not_allowed', null,
  ]);
  assert.equal(fixture.message(alice, id), undefined);
  assert.equal((await fixture.repository.getLatestRecoveredMediaRejection(alice, peer))?.local_message_id, id);
  assert.equal(await fixture.repository.getLatestRecoveredMediaRejection(bob, peer), null);
  assert.equal(await fixture.repository.getLatestRecoveredMediaRejection(alice, bob), null);
  assert.equal((await fixture.service.retryMessage(alice, id, { flush: false })).requeued, false);
  assert.equal(fixture.uploads.length, uploadCount);
  assert.equal(media.moderationCalls, providerCount);
  assert.equal(media.publicationCount, 0);
  assert.equal(fixture.accepted.size, 0);
  assert.equal(fixture.sends.length, 0);

  fixture.restart();
  fixture.login(alice, aliceReturnSession);
  assert.deepEqual(fixture.outbox(alice, id), outcome);
  const hydrated = await fixture.repository.getLatestRecoveredMediaRejection(alice, peer);
  assert.equal(hydrated?.local_message_id, id);
  assert.equal(hydrated?.error_message, 'image_content_not_allowed');
  assert.deepEqual(Object.keys(hydrated).sort(), ['error_message', 'local_message_id', 'updated_at']);
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  assert.equal(calls.length, 2);
});

async function enqueueInterruptedPhoto(fixture, id) {
  const photo = { ...createFixturePhoto(id), attachmentId: crypto.randomUUID(), uploadCompleted: true };
  await fixture.enqueue(alice, id, { type: 'image', payload: { kind: 'chat_media_send', ...photo } });
  assert.ok(await fixture.repository.markOutboxItemAttempting(fixture.outbox(alice, id)));
  return photo;
}

test('R06: resolving an uncertain photo wakes its blocked later message', { timeout: 10_000 }, async (t) => {
  let response = { outcome: 'PENDING' };
  const fixture = createDiskBackedMediaFixture(t, {
    published() {},
    fetch({ url, init, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      const body = JSON.parse(init.body);
      if (body.mode === 'cancel' || body.mode === 'cancel_item') return undefined;
      assert.equal(body.mode, outcomeMode);
      return json(response);
    },
  });
  const id = 'a-uncertain-photo';
  fixture.login(alice, aliceSession);
  await enqueueInterruptedPhoto(fixture, id);
  await fixture.service.flushPending(alice);
  assert.equal(fixture.outbox(alice, id).error_code, 'MEDIA_OUTCOME_UNRESOLVED');
  await fixture.enqueue(alice, 'b-later-text');
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  assert.equal(fixture.outbox(alice, 'b-later-text').attempt_count, 0);
  response = { outcome: 'TERMINALLY_REJECTED', reason: 'image_content_not_allowed' };
  assert.equal(await fixture.service.checkMediaPublicationOutcome(alice, id), 'rejected');
  assert.equal(fixture.runNextTimer((delay) => delay === 250), true);
  await fixture.service.flushPending(alice);
  assert.equal(fixture.outbox(alice, 'b-later-text').status, 'sent');
});

test('M1.6D: an exact approved preflight resumes the same durable photo finalization', { timeout: 10_000 }, async (t) => {
  const id = 'temp-image-approved-preflight-resume';
  const lookups = [];
  const fixture = createDiskBackedMediaFixture(t, {
    fetch({ url, init, claims, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      const request = JSON.parse(init.body);
      if (request.mode !== outcomeMode) return undefined;
      assert.equal(claims.sub, alice);
      lookups.push(request);
      return json({ outcome: 'READY_TO_FINALIZE' });
    },
  });
  fixture.login(alice, aliceSession);
  const photo = await enqueueInterruptedPhoto(fixture, id);
  fixture.restart();
  fixture.login(alice, aliceReturnSession);

  assert.equal((await fixture.service.flushPending(alice)).sentCount, 1);
  const resumed = fixture.outbox(alice, id);
  assert.equal(resumed.status, 'sent');
  assert.equal(JSON.parse(resumed.payload_json).localUri, photo.localUri);
  assert.equal(lookups.length, 1);
  assert.equal(lookups[0].attachments[0].bucketId, 'chat-attachment-staging-v1-2');
  assert.equal(lookups[0].attachments[0].storagePath,
    `${alice}/${peer}/${id}/${photo.attachmentId}-attachment.jpg`);
  assert.equal(lookups[0].attachments[0].previewStoragePath,
    `${alice}/${peer}/${id}/${photo.attachmentId}-preview.jpg`);
  assert.deepEqual(fixture.uploads, []);

  assert.equal(fixture.preflights.length, 1);
  assert.equal(fixture.sends.length, 1);
  assert.deepEqual(fixture.uploads, []);
  assert.deepEqual(fixture.removedSources, [photo.localUri]);
});

test('M1.6D: foreground recovery automatically resumes a deferred approved image before its successor', { timeout: 10_000 }, async (t) => {
  const id = 'temp-image-auto-approved-preflight-resume';
  let outcome = 'PENDING';
  const lookups = [];
  const fixture = createDiskBackedMediaFixture(t, {
    published() {},
    fetch({ url, init, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      const request = JSON.parse(init.body);
      if (request.mode !== outcomeMode) return undefined;
      lookups.push(request);
      return json({ outcome });
    },
  });
  fixture.login(alice, aliceSession);
  const photo = await enqueueInterruptedPhoto(fixture, id);
  await fixture.service.flushPending(alice);
  const deferred = fixture.outbox(alice, id);
  assert.deepEqual([deferred.status, deferred.error_code], ['failed', 'MEDIA_OUTCOME_UNRESOLVED']);
  assert.equal(JSON.parse(deferred.payload_json).publicationOutcomeLookupCount, 1);
  await fixture.enqueue(alice, 'later-after-auto-media');

  outcome = 'READY_TO_FINALIZE';
  fixture.sqlite.prepare(`update chat_pending_outbox set next_retry_at = ?
    where owner_user_id = ? and local_message_id = ?`).run('2000-01-01T00:00:00.000Z', alice, id);
  fixture.restart();
  fixture.login(alice, aliceReturnSession);

  const recovered = await fixture.service.flushPending(alice);
  assert.equal(recovered.sentCount, 1);
  assert.equal(fixture.outbox(alice, id).status, 'sent');
  assert.equal(fixture.outbox(alice, 'later-after-auto-media').status, 'queued');
  assert.equal(lookups.length, 2);
  assert.equal(fixture.preflights.length, 1);
  assert.equal(fixture.sends.length, 1);
  assert.deepEqual(fixture.uploads, []);
  assert.deepEqual(fixture.removedSources, [photo.localUri]);

  assert.deepEqual((await fixture.repository.getPendingOutboxItems(alice, { recoverInterrupted: true }))
    .map(({ local_message_id: localMessageId }) => localMessageId), ['later-after-auto-media']);
  const continuation = await fixture.service.flushPending(alice);
  assert.equal(continuation.sentCount, 1);
  assert.equal(fixture.outbox(alice, 'later-after-auto-media').status, 'sent');
});

test('R06: a server-cancelled resumed photo settles locally and releases its later message', { timeout: 10_000 }, async (t) => {
  const id = 'temp-image-server-cancelled-after-resume';
  const calls = [];
  const fixture = createDiskBackedMediaFixture(t, {
    fetch({ url, init, claims, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      const request = JSON.parse(init.body);
      if (request.mode === 'cancel' || request.mode === 'cancel_item') return undefined;
      assert.equal(claims.sub, alice);
      if (request.mode === outcomeMode) {
        calls.push([request.mode, 200]);
        return json({ outcome: 'READY_TO_FINALIZE' });
      }
      if (request.mode === 'finalize_batch') {
        calls.push([request.mode, 422]);
        return json({ error: 'attachment_batch_cancelled', retryable: false }, 422);
      }
      return undefined;
    },
  });
  fixture.login(alice, aliceSession);
  const photo = await enqueueInterruptedPhoto(fixture, id);
  fixture.restart();
  fixture.login(alice, aliceReturnSession);

  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  const cancelled = fixture.outbox(alice, id);
  assert.deepEqual([cancelled.status, cancelled.error_code, cancelled.next_retry_at], [
    'cancelled', 'attachment_batch_cancelled', null,
  ]);
  assert.equal(fixture.message(alice, id).status, 'failed');
  assert.equal(fixture.message(alice, id).error_code, 'attachment_batch_cancelled');
  await fixture.enqueue(alice, 'later-after-server-cancel');

  const result = await fixture.service.flushPending(alice);
  assert.equal(fixture.outbox(alice, 'later-after-server-cancel').status, 'queued');
  assert.equal(fixture.outbox(alice, 'later-after-server-cancel').attempt_count, 1);
  assert.equal(result.sentCount, 0);
  assert.deepEqual(calls, [[outcomeMode, 200], ['finalize_batch', 422]]);
  assert.deepEqual(fixture.uploads, []);
  assert.deepEqual(fixture.removedSources, [photo.localUri]);
});

for (const [label, reply] of [
  ['unknown', ({ json }) => json({ outcome: 'UNKNOWN' })],
  ['pending', ({ json }) => json({ outcome: 'PENDING' })],
  ['a legacy endpoint without a lookup contract', ({ json }) => json({ error: 'invalid_attachment_request' }, 400)],
  ['a network error', () => { throw new Error('fixture status connection failed'); }],
  ['429', ({ json }) => json({ error: 'rate_limit' }, 429)],
  ['503', ({ json }) => json({ error: 'temporarily_unavailable' }, 503)],
  ['an expired session response', ({ json }) => json({ error: 'auth_expired' }, 401)],
  ['a malformed terminal response', ({ json }) => json({ outcome: 'TERMINALLY_REJECTED', reason: 'unrecognized_text' })],
]) {
  test(`M1.6D: interrupted media parks with ${label} and preserves a lookup-only recovery path`, { timeout: 10_000 }, async (t) => {
    const id = 'temp-image-status-unresolved';
    const lookups = [];
    const fixture = createDiskBackedMediaFixture(t, {
      fetch({ url, init, claims, json }) {
        if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
        const request = JSON.parse(init.body);
        assert.equal(claims.sub, alice);
        assert.equal(request.mode, outcomeMode);
        assert.equal(request.clientMessageId, id);
        lookups.push(request);
        return reply({ json });
      },
    });
    fixture.login(alice, aliceSession);
    const photo = await enqueueInterruptedPhoto(fixture, id);
    fixture.restart();
    fixture.login(alice, aliceReturnSession);
    assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
    const unresolved = fixture.outbox(alice, id);
    assert.deepEqual([unresolved.status, unresolved.error_code], [
      'failed', 'MEDIA_OUTCOME_UNRESOLVED',
    ]);
    assert.ok(Date.parse(unresolved.next_retry_at) > Date.now());
    assert.equal(JSON.parse(unresolved.payload_json).publicationOutcomeLookupCount, 1);
    assert.equal(unresolved.attempt_count, 1);
    assert.equal(JSON.parse(unresolved.payload_json).localUri, photo.localUri);
    assert.equal(fixture.messageView(alice, id).canonicalReceipt, undefined);
    assert.equal(lookups.length, 1);
    assert.equal(lookups[0].attachments[0].attachmentId, photo.attachmentId);
    assert.equal(lookups[0].attachments[0].storagePath,
      `${alice}/${peer}/${id}/${photo.attachmentId}-attachment.jpg`);

    fixture.restart();
    fixture.login(alice, aliceReturnSession);
    await fixture.service.flushPending(alice);
    assert.equal(lookups.length, 1);
    assert.equal((await fixture.service.retryMessage(alice, id, { flush: false })).requeued, false);
    assert.equal(await fixture.service.checkMediaPublicationOutcome(alice, id), 'unresolved');
    if (label === 'pending') {
      assert.equal(await fixture.service.checkMediaPublicationOutcome(alice, id), 'unresolved');
      assert.deepEqual(lookups[1], lookups[2]);
      assert.equal(JSON.parse(fixture.outbox(alice, id).payload_json).publicationOutcomeLookupCount, 3);
    }
    assert.equal(lookups.length, label === 'pending' ? 3 : 2);
    assert.equal(fixture.outbox(alice, id).error_code, 'MEDIA_OUTCOME_UNRESOLVED');
    assert.ok(Date.parse(fixture.outbox(alice, id).next_retry_at) > Date.now());
    assert.equal(JSON.parse(fixture.outbox(alice, id).payload_json).publicationOutcomeLookupCount,
      label === 'pending' ? 3 : 2);
    assert.deepEqual(fixture.uploads, []);
    assert.deepEqual(fixture.sends, []);
    assert.deepEqual(fixture.preflights, []);
    assert.deepEqual(fixture.removedSources, []);
    assert.equal(fixture.accepted.size, 0);
  });
}

test('M1.6D: an accepted outcome needs the exact canonical row before it can become Sent', { timeout: 10_000 }, async (t) => {
  const id = 'temp-image-status-accepted';
  const messageId = 'd1732000-0000-4000-8000-000000000003';
  const foreignMessageId = 'd1732000-0000-4000-8000-000000000004';
  let statusCalls = 0;
  const fixture = createDiskBackedMediaFixture(t, {
    fetch({ url, init, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      assert.equal(JSON.parse(init.body).mode, outcomeMode);
      statusCalls += 1;
      return json({ outcome: 'ACCEPTED', messageId });
    },
  });
  fixture.login(alice, aliceSession);
  const photo = await enqueueInterruptedPhoto(fixture, id);
  fixture.accepted.set(`${bob}:${id}`, {
    id: foreignMessageId, client_message_id: id, sender_id: bob, receiver_id: peer,
    text: '', message_type: 'image', attachment_id: photo.attachmentId, created_at: originalTime,
  });
  fixture.restart();
  fixture.login(alice, aliceReturnSession);
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  assert.equal(fixture.outbox(alice, id).error_code, 'MEDIA_OUTCOME_UNRESOLVED');
  assert.equal(fixture.message(alice, messageId), undefined);
  assert.equal(fixture.message(alice, foreignMessageId), undefined);
  assert.equal(statusCalls, 1);

  fixture.accepted.set(`${alice}:${id}`, {
    id: messageId, client_message_id: id, sender_id: alice, receiver_id: peer,
    text: '', message_type: 'image', attachment_id: photo.attachmentId, created_at: originalTime,
    storage_path: `${alice}/${peer}/${id}/${photo.attachmentId}.jpg`, is_read: true,
    delivered_at: originalTime, read_at: originalTime,
  });
  await fixture.service.checkMediaPublicationOutcome(alice, id);
  assert.equal(fixture.outbox(alice, id).status, 'sent');
  assert.equal(fixture.messageView(alice, messageId).clientMessageId, id);
  assert.equal(fixture.messageView(alice, messageId).status, 'sent');
  assert.equal(fixture.messageView(alice, messageId).canonicalReceipt, undefined);
  assert.equal(fixture.message(alice, id), undefined);
  assert.deepEqual(fixture.uploads, []);
  assert.deepEqual(fixture.sends, []);
  assert.deepEqual(fixture.preflights, []);
});

test('M1.6D: a late lookup cannot settle a retired A session after A → B → A', { timeout: 10_000 }, async (t) => {
  const id = 'temp-image-status-session-fence';
  const started = deferred();
  const release = deferred();
  t.after(() => release.resolve());
  const claimsSeen = [];
  const fixture = createDiskBackedMediaFixture(t, {
    async fetch({ url, init, claims, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      const { mode } = JSON.parse(init.body);
      if (mode === 'cancel' || mode === 'cancel_item') return undefined;
      assert.equal(mode, outcomeMode);
      claimsSeen.push(claims);
      if (claimsSeen.length === 1) {
        started.resolve();
        await release.promise;
      }
      return json({ outcome: 'TERMINALLY_REJECTED', reason: 'image_content_not_allowed' });
    },
  });
  fixture.login(alice, aliceSession);
  const photo = await enqueueInterruptedPhoto(fixture, id);
  const before = fixture.outbox(alice, id);
  const first = fixture.service.flushPending(alice);
  await Promise.race([
    started.promise,
    first.then(() => { throw new Error('Interrupted operation did not reach outcome lookup'); }),
  ]);
  fixture.login(bob, bobSession);
  assert.equal((await fixture.service.flushPending(bob)).attemptedCount, 0);
  fixture.login(alice, aliceReturnSession);
  release.resolve();
  await first;
  assert.deepEqual(fixture.outbox(alice, id), before);
  assert.equal(fixture.outbox(bob, id), undefined);
  assert.deepEqual(fixture.removedSources, []);

  await fixture.service.flushPending(alice);
  assert.deepEqual(claimsSeen.map(({ sub, session_id }) => [sub, session_id]), [
    [alice, aliceSession], [alice, aliceReturnSession],
  ]);
  assert.equal(fixture.outbox(alice, id).error_code, 'MEDIA_OUTCOME_REJECTED');
  assert.equal(fixture.outbox(alice, id).next_retry_at, null);
  assert.deepEqual(fixture.removedSources, [photo.localUri]);
  assert.deepEqual(fixture.uploads, []);
  assert.deepEqual(fixture.sends, []);
});

for (const changeAccount of [false, true]) {
  const scope = changeAccount ? 'after A → B → A' : 'in the same session';
  test(`M1.6D: a duplicate terminal reply arriving after settlement is inert ${scope}`, { timeout: 10_000 }, async (t) => {
    const id = 'temp-duplicate-terminal-outcome';
    const firstCheck = deferred();
    const releaseFirstCheck = deferred();
    t.after(() => releaseFirstCheck.resolve());
    const calls = [];
    const fixture = createDiskBackedMediaFixture(t, {
      async fetch({ url, init, claims, json }) {
        if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
        const body = JSON.parse(init.body);
        if (body.mode === 'cancel' || body.mode === 'cancel_item') return undefined;
        assert.equal(body.mode, outcomeMode);
        calls.push({ body, claims });
        if (calls.length === 1) return json({ outcome: 'PENDING' });
        if (calls.length === 2) {
          firstCheck.resolve();
          await releaseFirstCheck.promise;
        }
        return json({ outcome: 'TERMINALLY_REJECTED', reason: 'image_content_not_allowed' });
      },
    });
    fixture.login(alice, aliceSession);
    const photo = await enqueueInterruptedPhoto(fixture, id);
    await fixture.service.flushPending(alice);
    assert.equal(fixture.outbox(alice, id).error_code, 'MEDIA_OUTCOME_UNRESOLVED');

    const earlyCheck = fixture.service.checkMediaPublicationOutcome(alice, id);
    await Promise.race([
      firstCheck.promise,
      earlyCheck.then(() => { throw new Error('Explicit lookup did not reach the service'); }),
    ]);
    if (changeAccount) {
      fixture.login(bob, bobSession);
      assert.equal(await fixture.service.checkMediaPublicationOutcome(bob, id), 'unavailable');
      fixture.login(alice, aliceReturnSession);
    }
    assert.equal(await fixture.service.checkMediaPublicationOutcome(alice, id), 'rejected');
    const settled = fixture.outbox(alice, id);
    assert.equal(settled.error_code, 'MEDIA_OUTCOME_REJECTED');
    const reason = await fixture.repository.getLatestRecoveredMediaRejection(alice, peer);
    assert.equal(reason?.local_message_id, id);
    releaseFirstCheck.resolve();
    assert.equal(await earlyCheck, 'unavailable');

    assert.deepEqual(fixture.outbox(alice, id), settled);
    assert.deepEqual(await fixture.repository.getLatestRecoveredMediaRejection(alice, peer), reason);
    assert.equal(await fixture.service.checkMediaPublicationOutcome(alice, id), 'unavailable');
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[1].body, calls[2].body);
    assert.deepEqual(calls.map(({ claims }) => [claims.sub, claims.session_id]), [
      [alice, aliceSession], [alice, aliceSession], [alice, changeAccount ? aliceReturnSession : aliceSession],
    ]);
    assert.deepEqual(fixture.removedSources, [photo.localUri]);
    assert.equal(fixture.cancellations.length, 1);
    assert.deepEqual(fixture.uploads, []);
    assert.deepEqual(fixture.sends, []);
  });
}

test('M1.6D: an interrupted view-once send checks its exact outcome without another upload', { timeout: 10_000 }, async (t) => {
  const id = 'temp-view-once-interrupted-outcome';
  const attachmentId = 'd1732000-0000-4000-8000-000000000006';
  const localUri = 'file:///fixture-only/view-once-ciphertext.jpg';
  const lookups = [];
  const fixture = createDiskBackedMediaFixture(t, {
    fetch({ url, init, claims, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      const request = JSON.parse(init.body);
      assert.equal(claims.sub, alice);
      assert.equal(request.mode, outcomeMode);
      assert.equal(request.clientMessageId, id);
      assert.equal(request.isViewOnce, true);
      assert.deepEqual(request.attachments, [{ attachmentId, attachmentType: 'image', mimeType: 'image/jpeg' }]);
      lookups.push(request);
      return json({ outcome: 'PENDING' });
    },
  });
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, id, {
    type: 'image',
    payload: { kind: 'chat_view_once_send', localUri, attachmentType: 'image', contentType: 'image/jpeg', attachmentId },
  });
  assert.ok(await fixture.repository.markOutboxItemAttempting(fixture.outbox(alice, id)));
  fixture.restart();
  fixture.login(alice, aliceReturnSession);
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  const outcome = fixture.outbox(alice, id);
  assert.deepEqual([outcome.status, outcome.error_code], ['failed', 'MEDIA_OUTCOME_UNRESOLVED']);
  assert.ok(Date.parse(outcome.next_retry_at) > Date.now());
  assert.equal(JSON.parse(outcome.payload_json).localUri, localUri);
  assert.equal(lookups.length, 1);
  assert.deepEqual(fixture.uploads, []);
  assert.deepEqual(fixture.sends, []);
  assert.deepEqual(fixture.removedSources, []);
});

test('sender-encrypted view-once publishes without plaintext moderation or duplicate upload', { timeout: 10_000 }, async (t) => {
  const id = 'temp-view-once-inspection-unavailable';
  const attachmentId = 'd1732000-0000-4000-8000-000000000007';
  const localUri = 'file:///fixture-only/view-once-ciphertext.jpg.enc';
  const nacl = require('tweetnacl');
  const senderKeys = nacl.box.keyPair();
  const recipientKeys = nacl.box.keyPair();
  const mediaKey = nacl.randomBytes(nacl.secretbox.keyLength);
  const mediaNonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const keyNonce = nacl.randomBytes(nacl.box.nonceLength);
  const encryptedBytes = nacl.secretbox(Uint8Array.from([0xff, 0xd8, 0xff, ...Array(40).fill(1)]), mediaNonce, mediaKey);
  const b64 = (bytes) => Buffer.from(bytes).toString('base64');
  const media = createRealModerationFixture(id);
  const calls = [];
  const fixture = createDiskBackedMediaFixture(t, {
    async fetch({ url, init, claims, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      const request = JSON.parse(init.body);
      assert.equal(claims.sub, alice);
      if (request.mode !== outcomeMode) media.stage(request, encryptedBytes);
      const result = await media.invoke(request);
      calls.push({ request, result });
      const body = result.body?.message
        ? { ...result.body, message: {
            ...result.body.message,
            created_at: result.body.message.created_at ?? '2026-01-01T12:00:00.000Z',
          } }
        : result.body;
      return json(body, result.status);
    },
  });
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, id, {
    type: 'image',
    payload: {
      kind: 'chat_view_once_send', localUri, fileName: 'fixture.jpg.enc', contentType: 'image/jpeg',
      attachmentType: 'image', attachmentId, byteSize: encryptedBytes.length,
      encryptedKeySender: b64(nacl.box(mediaKey, keyNonce, senderKeys.publicKey, senderKeys.secretKey)),
      encryptedKeyReceiver: b64(nacl.box(mediaKey, keyNonce, recipientKeys.publicKey, senderKeys.secretKey)),
      encryptedKeyNonce: b64(keyNonce), encryptedMediaNonce: b64(mediaNonce),
      senderPublicKey: b64(senderKeys.publicKey),
      viewOncePolicyVersion: 'secure-view-once-v1', viewOnceSenderPolicyAttested: true,
    },
  });
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].result.status, 200);
  const settled = fixture.outbox(alice, id);
  assert.deepEqual([settled.status, settled.error_code, settled.next_retry_at], ['sent', null, null]);
  assert.equal(fixture.uploads.length, 1);
  assert.deepEqual(fixture.removedSources, [localUri]);
  assert.equal(media.publicationCount, 1);
  const object = media.objects.get(`${calls[0].request.bucketId}/${calls[0].request.storagePath}`);
  assert.deepEqual(Buffer.from(object), Buffer.from(encryptedBytes));

  fixture.restart();
  fixture.login(alice, aliceReturnSession);
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  assert.equal(calls.length, 1);
  assert.equal(fixture.uploads.length, 1);
  assert.deepEqual(fixture.removedSources, [localUri]);
  assert.equal(media.publicationCount, 1);
  assert.deepEqual(Buffer.from(media.objects.get(`${calls[0].request.bucketId}/${calls[0].request.storagePath}`)), Buffer.from(encryptedBytes));
});

test('M1.6D: an authoritative denial remains uncommitted while SQLite is full and settles when writable', { timeout: 10_000 }, async (t) => {
  const id = 'temp-image-status-sqlite-full';
  let response = { outcome: 'UNKNOWN' };
  let lookups = 0;
  const fixture = createDiskBackedMediaFixture(t, {
    fetch({ url, init, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      const { mode } = JSON.parse(init.body);
      if (mode === 'cancel' || mode === 'cancel_item') return undefined;
      assert.equal(mode, outcomeMode);
      lookups += 1;
      return json(response);
    },
  });
  fixture.login(alice, aliceSession);
  const photo = await enqueueInterruptedPhoto(fixture, id);
  await fixture.service.flushPending(alice);
  const original = fixture.outbox(alice, id);
  assert.equal(original.error_code, 'MEDIA_OUTCOME_UNRESOLVED');

  response = { outcome: 'TERMINALLY_REJECTED', reason: 'image_content_not_allowed' };
  blockLocalTerminalWrites(fixture.sqlite);
  assert.equal(await fixture.service.checkMediaPublicationOutcome(alice, id), 'storage_unavailable');
  assert.deepEqual(fixture.outbox(alice, id), original);
  assert.equal(await fixture.repository.getLatestRecoveredMediaRejection(alice, peer), null);
  assert.equal(JSON.parse(fixture.outbox(alice, id).payload_json).localUri, photo.localUri);
  assert.deepEqual(fixture.removedSources, []);

  fixture.sqlite.exec('drop trigger fixture_fail_terminal_writes');
  assert.equal(await fixture.service.checkMediaPublicationOutcome(alice, id), 'rejected');
  assert.equal(fixture.outbox(alice, id).error_code, 'MEDIA_OUTCOME_REJECTED');
  assert.equal(fixture.outbox(alice, id).next_retry_at, null);
  assert.equal(await fixture.repository.getLatestRecoveredMediaRejection(alice, peer) !== null, true);
  assert.equal(lookups, 3);
  assert.deepEqual(fixture.removedSources, [photo.localUri]);
  assert.deepEqual(fixture.uploads, []);
  assert.deepEqual(fixture.sends, []);
});

test('M1.6D: typed transient preflight responses preserve bounded retries for a fresh photo', { timeout: 10_000 }, async (t) => {
  const id = 'temp-photo-typed-provider-backoff';
  const part = createFixturePhoto(id);
  let attempts = 0;
  const fixture = createDiskBackedMediaFixture(t, {
    published() {},
    fetch({ url, init, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      const { mode } = JSON.parse(init.body);
      assert.notEqual(mode, outcomeMode);
      if (mode !== 'moderate_image_batch') return undefined;
      attempts += 1;
      if (attempts === 1) return json({ error: 'image_moderation_rate_limited', retryable: true }, 429);
      if (attempts === 2) return json({ error: 'image_moderation_unavailable', retryable: true }, 503);
      return undefined;
    },
  });
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, id, { type: 'image', payload: { kind: 'chat_media_send', ...part } });

  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  const rateLimited = fixture.outbox(alice, id);
  assert.deepEqual([rateLimited.status, rateLimited.error_code, rateLimited.attempt_count], [
    'queued', 'image_moderation_rate_limited', 1,
  ]);
  assert.ok(rateLimited.next_retry_at);
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  assert.equal(attempts, 1);

  fixture.makeDue(alice, id);
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  const unavailable = fixture.outbox(alice, id);
  assert.deepEqual([unavailable.status, unavailable.error_code, unavailable.attempt_count], [
    'queued', 'image_moderation_unavailable', 2,
  ]);
  assert.ok(unavailable.next_retry_at > rateLimited.next_retry_at);

  fixture.makeDue(alice, id);
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 1);
  assert.equal(attempts, 3);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.accepted.size, 1);
  const canonical = fixture.accepted.get(`${alice}:${id}`);
  assert.equal(fixture.messageView(alice, canonical.id).status, 'sent');
  assert.equal(fixture.messageView(alice, canonical.id).canonicalReceipt, undefined);
});

test('M1.6D: offline photo preflight approval cannot bypass consent revoked before publication', { timeout: 10_000 }, async (t) => {
  const id = 'temp-photo-approval-before-consent-revocation';
  const photo = { ...createFixturePhoto(id), attachmentId: 'd1732000-0000-4000-8000-000000000005' };
  const media = createRealModerationFixture(id, 'ALLOW');
  const calls = [];
  const fixture = createDiskBackedMediaFixture(t, {
    async fetch({ url, init, claims, json }) {
      if (url.pathname !== '/functions/v1/chat-attachment-finalize') return undefined;
      const request = JSON.parse(init.body);
      assert.equal(claims.sub, alice);
      assert.equal(request.receiverId, peer);
      assert.equal(request.clientMessageId, id);
      if (request.mode === 'moderate_image_batch') media.stage(request.attachments[0]);
      const response = await media.invoke(request);
      calls.push([request.mode, response.status]);
      if (request.mode === 'moderate_image_batch') media.setPairEligible(false);
      return json(response.body, response.status);
    },
  });
  fixture.login(alice, aliceSession);
  fixture.setConnection(false);
  await fixture.enqueue(alice, id, { type: 'image', payload: { kind: 'chat_media_send', ...photo } });
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  assert.deepEqual(fixture.uploads, []);
  fixture.setConnection(true);
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  assert.deepEqual(calls.slice(0, 2), [['moderate_image_batch', 200], ['finalize_batch', 403]]);
  assert.equal(media.publicationCount, 0);
  assert.equal(fixture.accepted.size, 0);
  assert.equal(fixture.messageView(alice, id).canonicalReceipt, undefined);
  assert.equal(JSON.parse(fixture.outbox(alice, id).payload_json).localUri, photo.localUri);
});

test('confirmed photo rejection survives a SQLite settlement failure and restart without another publication', { timeout: 10_000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-chat-rejected-photo-'));
  const fixture = createFixture(t, { captureTimers: true, filename: path.join(directory, 'chat.sqlite') });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const id = 'temp-photo-rejected-offline';
  const photo = createFixturePhoto(id);
  fixture.login(alice, aliceSession);
  fixture.setConnection(false);
  await fixture.enqueue(alice, id, { type: 'image', payload: { kind: 'chat_media_send', ...photo } });
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);

  fixture.sqlite.exec(`
    create temp trigger fixture_reject_local_media_removal before delete on chat_messages
    when old.local_only = 1
    begin select raise(abort, 'fixture_local_media_removal_failed'); end;
  `);
  fixture.setConnection(true);
  fixture.failPublication('image_content_not_allowed');
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.sends[0].body.clientMessageId, id);
  assert.equal(fixture.accepted.size, 0);
  const failed = fixture.outbox(alice, id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error_code, 'MEDIA_POLICY_REJECTED');
  assert.equal(failed.next_retry_at, null);
  assert.equal(JSON.parse(failed.payload_json).localUri, photo.localUri);
  assert.equal(fixture.messageView(alice, id).status, 'failed');
  assert.equal(fixture.messageView(alice, id).canonicalReceipt, undefined);

  fixture.restart();
  fixture.login(alice, aliceSession);
  assert.equal((await fixture.service.retryMessage(alice, id, { flush: false })).requeued, false);
  const replacementPayload = JSON.stringify({ ...JSON.parse(failed.payload_json), compositionRevision: 1 });
  assert.equal(await fixture.repository.updateOutboxPayloadAndMessageMetadata(alice, id, replacementPayload, '{}'), false);
  assert.equal(await fixture.repository.updateQueuedAlbumComposition(alice, peer, id, replacementPayload, '[]', 0), false);
  assert.equal(await fixture.repository.updateQueuedAlbumCaption(alice, peer, id, replacementPayload, 'New caption'), false);
  assert.equal(await fixture.repository.updateAlbumTransferSnapshot(alice, peer, id, replacementPayload, '[]'), false);
  assert.deepEqual(fixture.outbox(alice, id), failed);
  assert.equal((await fixture.service.flushPending(alice)).attemptedCount, 0);
  assert.equal(fixture.outbox(alice, id).status, 'cancelled');
  assert.equal(fixture.outbox(alice, id).error_code, 'MEDIA_POLICY_REJECTED');
  assert.equal(fixture.outbox(alice, id).next_retry_at, null);
  assert.equal(fixture.message(alice, id), undefined);
  assert.equal(fixture.message(alice, `server-${id}`), undefined);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.preflights.length, 1);
  assert.equal(fixture.accepted.size, 0);
  assert.equal(fixture.cancellations.length, 1);
  assert.deepEqual(fixture.removedSources, [photo.localUri]);
});

test('unsaved photo rejection in the live process retries only local settlement after SQLite recovers', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t, { captureTimers: true });
  const id = 'temp-photo-moderation-storage-unavailable';
  const photo = createFixturePhoto(id);
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, id, { type: 'image', payload: { kind: 'chat_media_send', ...photo } });
  fixture.sqlite.exec(`
    create temp trigger fixture_reject_terminal_writes before update of status on chat_pending_outbox
    when new.status in ('failed', 'cancelled')
    begin select raise(abort, 'fixture_terminal_storage_unavailable'); end;
  `);
  fixture.failPublication('image_content_not_allowed');
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  assert.equal(fixture.outbox(alice, id).status, 'sending');
  assert.equal(fixture.outbox(alice, id).next_retry_at, null);
  assert.equal(fixture.sends.length, 1);
  assert.deepEqual(fixture.removedSources, []);

  fixture.sqlite.exec('drop trigger fixture_reject_terminal_writes');
  fixture.makeDue(alice, id);
  assert.equal((await fixture.service.flushPending(alice)).sentCount, 0);
  const terminal = fixture.outbox(alice, id);
  assert.deepEqual([terminal.status, terminal.error_code, terminal.next_retry_at], ['cancelled', 'MEDIA_POLICY_REJECTED', null]);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.preflights.length, 1);
  assert.equal(fixture.accepted.size, 0);
  assert.equal(fixture.message(alice, id), undefined);
  assert.equal(fixture.message(alice, `server-${id}`), undefined);
  assert.equal(fixture.cancellations.length, 1);
  assert.deepEqual(fixture.removedSources, [photo.localUri]);
});

test('a singleton photo stays pending until the compatible finalizer confirms publication', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  const photo = createFixturePhoto('single-photo');
  await fixture.enqueue(alice, 'single-photo', { type: 'image', payload: { kind: 'chat_media_send', ...photo } });
  const paused = fixture.pauseSend();
  const flush = fixture.service.flushPending(alice);
  await paused.started.promise;

  assert.equal(fixture.preflights[0].body.mode, 'moderate_image_batch');
  assert.equal(fixture.preflights[0].body.contractVersion, '1.2.0');
  assert.equal(fixture.preflights[0].body.attachments[0].bucketId, 'chat-attachment-staging-v1-2');
  assert.equal(fixture.sends[0].body.mode, 'finalize_batch');
  assert.equal(fixture.sends[0].body.expectedCount, 1);
  assert.equal(fixture.message(alice, 'server-single-photo'), undefined);
  assert.notEqual(fixture.message(alice, 'single-photo').status, 'sent');
  assert.deepEqual(fixture.removedSources, []);

  paused.release.resolve();
  await flush;
  assert.equal(fixture.message(alice, 'server-single-photo').status, 'sent');
  assert.deepEqual(fixture.removedSources, [photo.localUri]);
});

test('a moderation approval without a canonical message leaves the photo recoverable', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  const photo = createFixturePhoto('approval-only');
  await fixture.enqueue(alice, 'approval-only', { type: 'image', payload: { kind: 'chat_media_send', ...photo } });
  fixture.omitPublication();
  const flush = await fixture.service.flushPending(alice);

  assert.equal(flush.sentCount, 0);
  assert.notEqual(fixture.message(alice, 'approval-only').status, 'sent');
  assert.equal(fixture.message(alice, 'server-approval-only'), undefined);
  assert.deepEqual(fixture.removedSources, []);
  assert.equal(JSON.parse(fixture.outbox(alice, 'approval-only').payload_json).localUri, photo.localUri);
});

test('expired staged media stays failed without replaying its upload identity', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  const photo = createFixturePhoto('expired-photo');
  await fixture.enqueue(alice, 'expired-photo', { type: 'image', payload: { kind: 'chat_media_send', ...photo } });
  fixture.failPublication('attachment_upload_expired');
  await fixture.service.flushPending(alice);
  await fixture.service.flushPending(alice);

  const failed = fixture.outbox(alice, 'expired-photo');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error_code, 'attachment_upload_expired');
  assert.equal(JSON.parse(failed.payload_json).clientMessageId, 'expired-photo');
  assert.equal(fixture.sends.length, 1);
  assert.deepEqual(fixture.removedSources, []);
});

test('a lost photo publication response reconciles one canonical message without another upload', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  const photo = createFixturePhoto('photo-response-loss');
  await fixture.enqueue(alice, 'photo-response-loss', { type: 'image', payload: { kind: 'chat_media_send', ...photo } });
  fixture.loseResponse();
  await fixture.service.flushPending(alice);
  await fixture.service.flushPending(alice);

  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.preflights.length, 1);
  assert.equal(fixture.uploads.length, 2);
  assert.equal(fixture.accepted.size, 1);
  assert.equal(fixture.message(alice, 'server-photo-response-loss').status, 'sent');
  assert.deepEqual(fixture.removedSources, [photo.localUri]);
});

test('an album finalizes one ordered canonical message after out-of-order uploads', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  const first = createFixturePhoto('album-first');
  const second = createFixturePhoto('album-second');
  await fixture.enqueue(alice, 'photo-album', {
    type: 'image', payload: { kind: 'chat_media_send', ...first, albumItems: [first, second] },
  });
  const paused = fixture.pauseUpload(({ localUri }) => localUri === first.localUri);
  const flush = fixture.service.flushPending(alice);
  await paused.started.promise;
  await fixture.waitForUpload(second.previewLocalUri);
  assert.ok(fixture.uploads.some(({ localUri }) => localUri === second.previewLocalUri));
  assert.equal(fixture.sends.length, 0);

  paused.release.resolve();
  await flush;
  assert.deepEqual(fixture.sends[0].body.attachments.map(({ attachmentId, attachmentIndex }) => [
    attachmentId, attachmentIndex,
  ]), [[first.attachmentId, 0], [second.attachmentId, 1]]);
  assert.equal(fixture.sends[0].body.expectedCount, 2);
  assert.equal(fixture.accepted.size, 1);
  assert.equal(fixture.message(alice, 'server-photo-album').status, 'sent');
});

test('cancelling an uploading album retires the operation without publishing partial items', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  const first = createFixturePhoto('cancel-first');
  const second = createFixturePhoto('cancel-second');
  await fixture.enqueue(alice, 'cancel-album', {
    type: 'image', payload: { kind: 'chat_media_send', ...first, albumItems: [first, second] },
  });
  const paused = fixture.pauseUpload(({ localUri }) => localUri === first.localUri);
  const flush = fixture.service.flushPending(alice);
  await paused.started.promise;
  assert.equal(await fixture.service.cancelMessage(alice, 'cancel-album'), true);
  const settled = await flush;

  assert.equal(settled.sentCount, 0);
  assert.equal(fixture.sends.length, 0);
  assert.equal(fixture.preflights.length, 0);
  assert.equal(fixture.cancellations.length, 1);
  assert.equal(fixture.cancellations[0].body.attachments.length, 2);
  assert.equal(fixture.outbox(alice, 'cancel-album').status, 'cancelled');
  assert.equal(fixture.message(alice, 'server-cancel-album'), undefined);
});

test('obsolete plaintext view-once helper fails before upload or finalization', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  fixture.login(alice, aliceSession);
  const input = {
    ...createFixturePhoto('once'),
    senderId: alice,
    receiverId: peer,
    clientMessageId: 'once',
  };
  const canonical = {
    id: 'server-once',
    sender_id: alice,
    receiver_id: peer,
    client_message_id: 'once',
    is_view_once: true,
    message_type: 'image',
  };
  await assert.rejects(fixture.sendViewOncePhoto(input, canonical), /view_once_plaintext_disabled/);
  assert.equal(fixture.uploads.length, 0);
  assert.equal(fixture.sends.length, 0);
});

test('canonical send ignores legacy read and handoff flags, including response-loss recovery', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t);
  const id = 'uncertain-delivery';
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, id);
  const paused = fixture.pauseSend();
  fixture.loseResponse();
  const send = fixture.service.flushPending(alice);
  await paused.started.promise;
  const accepted = fixture.accepted.get(`${alice}:${id}`);
  accepted.is_read = true;
  accepted.delivered_at = originalTime;
  paused.release.resolve();
  await send;
  fixture.makeDue(alice, id);
  await fixture.service.flushPending(alice);

  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.messageView(alice, `server-${id}`).status, 'sent');
  assert.equal(fixture.threadPreview(alice).localStatus, 'sent');
  assert.equal(fixture.threadPreview(alice).deliveredAt, null);
});

test('SQLite receipt proof survives stale snapshots, duplicate updates and process restart', { timeout: 10_000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-receipts-'));
  const fixture = createFixture(t, { filename: path.join(directory, 'chat.sqlite') });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const id = 'server-receipt-restart';
  const deliveredAt = '2026-01-01T12:00:05.000Z';
  const readAt = '2026-01-01T13:30:00.000Z';
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'receipt-restart');
  await fixture.service.flushPending(alice);
  const staleSent = fixture.message(alice, id);
  const stalePreview = (await fixture.repository.getThreads(alice))[0];

  // A v9 legacy rank must hydrate no higher than Sent without proof.
  fixture.sqlite.prepare('update chat_messages set status = ? where owner_user_id = ? and id = ?').run('read', alice, id);
  fixture.sqlite.prepare('update chat_threads set last_message_status = ? where owner_user_id = ? and id = ?').run('delivered', alice, peer);
  assert.equal(fixture.messageView(alice, id).status, 'sent');
  assert.equal(fixture.threadPreview(alice).localStatus, 'sent');

  await fixture.repository.mergeOutgoingReceiptProof(alice, peer, id, { deliveredAt, readAt });
  await fixture.repository.upsertMessages(alice, peer, [staleSent]);
  await fixture.repository.upsertThreads(alice, [stalePreview]);
  await fixture.repository.mergeOutgoingReceiptProof(alice, peer, id, { deliveredAt });
  fixture.restart();

  const message = fixture.messageView(alice, id);
  assert.equal(message.status, 'read');
  assert.equal(message.canonicalReceipt.deliveredAt, deliveredAt);
  assert.equal(message.readAt.toISOString(), readAt);
  const preview = fixture.threadPreview(alice);
  assert.equal(preview.localStatus, 'read');
  assert.equal(preview.isRead, true);
  assert.equal(preview.deliveredAt.toISOString(), deliveredAt);
  assert.equal(fixture.message(bob, id), undefined);
});

test('account switch during an asynchronous receipt-cache write rolls back stale changes', { timeout: 10_000 }, async (t) => {
  const fixture = createFixture(t, { forceAsyncTransactions: true });
  const id = 'server-receipt-switch';
  const deliveredAt = '2026-01-01T12:00:05.000Z';
  fixture.login(alice, aliceSession);
  await fixture.enqueue(alice, 'receipt-switch');
  await fixture.service.flushPending(alice);
  const fence = fixture.captureSessionFence();
  const paused = fixture.pauseAsyncWrite((sql) => sql.includes('set recipient_delivered_at = coalesce'));
  const write = fixture.repository.mergeOutgoingReceiptProof(alice, peer, id, { deliveredAt }, fence);
  await paused.started.promise;
  fixture.login(bob, bobSession);
  paused.release.resolve();
  await assert.rejects(write);

  assert.equal(fixture.messageView(alice, id).status, 'sent');
  assert.equal(fixture.message(bob, id), undefined);
  fixture.login(alice, aliceReturnSession);
  await fixture.repository.mergeOutgoingReceiptProof(alice, peer, id, { deliveredAt }, fixture.captureSessionFence());
  assert.equal(fixture.messageView(alice, id).status, 'delivered');
});
