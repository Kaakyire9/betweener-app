/* global __dirname */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const recoveryGate = require('../../supabase/functions/_shared/chat-recovery-route-gate.ts');

const userId = 'f0110000-0000-4000-8000-000000000001';
const profileId = 'f0120000-0000-4000-8000-000000000001';
const requestId = 'f0990000-0000-4000-8000-000000000001';
const sourcePath = path.resolve(__dirname, '../../supabase/functions/delete-account/index.ts');
const source = fs.readFileSync(sourcePath, 'utf8').replace(/^import .* from .*;\r?\n/gm, '');

function accountDeletionFixture(options = {}) {
  // Test-only bypass exercises unfinished lower-level behavior. It must never
  // be interpreted as a qualified erasure path or shipped as a gate change.
  const testSource = options.useDefaultErasureGate ? source : source.replace(
    'const ACCOUNT_ERASURE_OWNERSHIP_QUALIFIED = false;',
    'const ACCOUNT_ERASURE_OWNERSHIP_QUALIFIED = true;',
  );
  if (!options.useDefaultErasureGate && testSource === source) throw Error('Erasure test gate not found');
  const javascript = ts.transpileModule(testSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const events = [];
  let handler;
  let recoveryState = options.recoveryHold ? 'hold' : 'normal';
  let generationId = 'f0220000-0000-4000-8000-000000000001';
  const controls = {
    hold() { recoveryState = 'hold'; },
    restore() {
      recoveryState = 'normal';
      generationId = 'f0220000-0000-4000-8000-000000000002';
    },
  };

  function query(table) {
    let operation = 'select';
    let payload;
    const filters = [];
    const builder = {
      select() { return builder; },
      insert(value) { operation = 'insert'; payload = value; return builder; },
      update(value) { operation = 'update'; payload = value; return builder; },
      delete() { operation = 'delete'; return builder; },
      eq(key, value) { filters.push([key, value]); return builder; },
      or(value) { filters.push(['or', value]); return builder; },
      limit() { return builder; },
      single() { return builder; },
      maybeSingle() { return builder; },
      then(resolve, reject) {
        events.push({ kind: 'query', table, operation, payload, filters });
        if (table === 'profiles' && operation !== 'select') {
          throw Error('Direct profile writes must use the guarded deletion RPC');
        }
        let data = null;
        if (table === 'profiles') data = options.noProfile ? null : { id: profileId };
        if (table === 'circles' && operation === 'select' && (options.ownedCircle
            || (options.ownedCircleByUser && filters.some(([key]) => key === 'created_by_user_id'))
            || (options.ownedCircleByProfile && filters.some(([key]) => key === 'created_by_profile_id')))) {
          data = { id: 'f0320000-0000-4000-8000-000000000001' };
        }
        if (table === 'account_deletion_requests' && operation === 'insert') {
          data = options.missingRequest ? null : { id: requestId };
        }
        const error = options.circleOwnershipError && table === 'circles' && operation === 'select'
          ? { message: 'synthetic Circle lookup failure' }
          : options.completeRequestError && table === 'account_deletion_requests'
            && operation === 'update' && payload?.status === 'completed'
            ? { message: 'synthetic completion failure' } : null;
        return Promise.resolve({ data, error }).then(resolve, reject);
      },
    };
    return builder;
  }

  const service = {
    from: query,
    async rpc(name, args) {
      if (name === 'rpc_service_chat_dr2_route_state') {
        events.push({ kind: 'recovery-state' });
        return { data: recoveryState !== 'normal' ? { state: recoveryState } : {
          state: recoveryState,
          generationId,
          targetId: 'f0230000-0000-4000-8000-000000000001',
        }, error: null };
      }
      if (name === 'rpc_prepare_chat_preference_cleanup') {
        events.push({ kind: 'cleanup-preparation', name, args });
        return { data: { state: 'pending' }, error: options.cleanupPreparationError ? { message: 'Queue unavailable' } : null };
      }
      events.push({ kind: 'mask', name, args });
      return {
        data: options.noProfile ? null : profileId,
        error: options.maskError ? { message: 'Mask failed' } : null,
      };
    },
    storage: {
      async listBuckets({ limit = 100, offset = 0 } = {}) {
        events.push({ kind: 'storage-bucket-list', offset });
        if (options.bucketListError) return { data: null, error: { message: 'private storage detail' } };
        if (options.invalidBucketList) return { data: null, error: null };
        const ids = options.bucketInventory ?? [
          'profile-photos', 'profile-videos', 'moments', 'chat-media', 'voice-messages',
          'verification-docs', 'circle-images', 'moderated-profile-media',
          'profile-media-staging-v1-2', 'chat-attachment-staging-v1-2', 'view-once-moderation',
        ];
        return { data: ids.slice(offset, offset + limit).map(id => ({ id })), error: null };
      },
      async getBucket(bucket) {
        events.push({ kind: 'storage-bucket', bucket });
        if (options.missingBuckets?.includes(bucket)) {
          return { data: null, error: { status: 404, code: 'NoSuchBucket' } };
        }
        if (options.bucketError) return { data: null, error: options.bucketError };
        return { data: { id: bucket, versioning_status: options.omitVersioning ? undefined : options.versioningStatus ?? 'DISABLED' }, error: null };
      },
      from(bucket) {
        return {
          async list(prefix, listOptions = {}) {
            events.push({ kind: 'storage-list', bucket, prefix, offset: listOptions.offset });
            const bucketFiles = options.storageFilesByBucket?.[bucket];
            const objects = bucketFiles ?? options.storageFiles ?? (options.storageObject ? ['test-photo.jpg'] : []);
            const data = (bucket === 'profile-photos' || bucketFiles) && prefix === `${userId}/`
              ? objects.slice(listOptions.offset || 0, (listOptions.offset || 0) + (listOptions.limit || 100))
                .map(name => ({ name, id: 'synthetic-storage-object' }))
              : [];
            await options.afterStorageList?.(controls, { bucket, prefix });
            if (options.storageListError && bucket === 'profile-photos') return { data: null, error: { message: 'private storage detail' } };
            if (options.invalidStorageList && bucket === 'profile-photos') return { data: null, error: null };
            return { data, error: null };
          },
          async remove(paths) {
            events.push({ kind: 'storage-remove', bucket, paths });
            await options.afterStorageRemove?.(controls, { bucket, paths });
            const names = options.invalidStorageRemove ? null
              : options.partialStorageRemove ? paths.slice(1)
              : options.unrelatedStorageRemove ? paths.map(() => 'wrong-owner/file.jpg')
              : paths;
            return { data: names?.map(name => ({ name })) ?? null, error: options.storageRemoveError ? { message: 'private storage detail' } : null };
          },
        };
      },
    },
    auth: {
      admin: {
        async deleteUser(id, softDelete) {
          events.push({ kind: 'auth-delete', userId: id, softDelete });
          await options.afterAuthDelete?.(controls, { id, softDelete });
          if (options.authDeleteThrows) throw Error('synthetic lost response');
          return { error: options.authDeleteError ? { message: 'synthetic auth failure' } : null };
        },
      },
    },
  };
  vm.runInNewContext(javascript, {
    serve: callback => { handler = callback; },
    createClient(_url, key, config) {
      if (key === 'synthetic-public-key') {
        return { auth: { async getUser() {
          events.push({ kind: 'authenticate', header: config?.global?.headers?.Authorization });
          return options.unauthorized
            ? { data: { user: null }, error: { message: 'Unauthorized' } }
            : { data: { user: { id: userId, app_metadata: {} } }, error: null };
        } } };
      }
      return service;
    },
    getSupabasePublicApiKey: () => 'synthetic-public-key',
    getSupabaseAdminKey: () => 'synthetic-admin-key',
    ...recoveryGate,
    corsHeaders: { 'Access-Control-Allow-Origin': '*' },
    Deno: { env: { get: () => 'https://unused.invalid' } },
    console: { warn() {}, error() {} },
    Response,
  }, { filename: sourcePath, timeout: 1000 });

  return {
    events, userId, profileId, requestId,
    run(body = { reasonKeys: ['privacy_concerns'] }) {
      return handler(new Request('https://unused.invalid/delete-account', {
        method: 'POST', headers: { Authorization: 'Bearer synthetic-owner', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }));
    },
  };
}
module.exports = { accountDeletionFixture };
