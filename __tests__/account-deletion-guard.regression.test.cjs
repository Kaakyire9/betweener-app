const test = require('node:test');
const assert = require('node:assert/strict');
const { accountDeletionFixture } = require('./fixtures/account-deletion-edge-fixture.cjs');

test('the real candidate holds account erasure before service operations by default', async () => {
  const fixture = accountDeletionFixture({ useDefaultErasureGate: true });
  const response = await fixture.run();
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /temporarily unavailable/i);
  assert.deepEqual(fixture.events.map(event => event.kind), ['authenticate']);
});

for (const [name, options] of [
  ['unexpected bucket', { bucketInventory: ['chat-media', 'moderation-quarantine'] }],
  ['incomplete inventory', { bucketInventory: ['chat-media'] }],
  ['duplicate bucket', { bucketInventory: ['chat-media', 'chat-media'] }],
  ['bucket-list error', { bucketListError: true }],
  ['invalid bucket-list response', { invalidBucketList: true }],
]) {
  test(`experimental erasure rejects ${name} before writes`, async () => {
    const fixture = accountDeletionFixture(options);
    const response = await fixture.run();
    assert.equal(response.status, 500);
    assert.doesNotMatch((await response.json()).error, /private storage detail/);
    assert.equal(fixture.events.some(event => ['query', 'mask', 'storage-list', 'storage-remove', 'auth-delete'].includes(event.kind)), false);
  });
}

test('the real handler binds the guarded mask to its server-created deletion request', async () => {
  const fixture = accountDeletionFixture();
  const response = await fixture.run({ reasonKeys: ['privacy_concerns'], userId: 'forged-owner', profileId: 'forged-profile' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).success, true);
  const mask = fixture.events.find(event => event.kind === 'mask');
  assert.equal(mask.name, 'rpc_mask_account_deletion_profile');
  assert.deepEqual(Object.keys(mask.args), ['p_request_id']);
  assert.equal(mask.args.p_request_id, fixture.requestId);
  const request = fixture.events.find(event => event.kind === 'query' && event.table === 'account_deletion_requests' && event.operation === 'insert');
  assert.equal(request.payload.user_id, fixture.userId);
  assert.ok(fixture.events.indexOf(mask) < fixture.events.findIndex(event => event.kind === 'storage-list'));
  const auth = fixture.events.find(event => event.kind === 'auth-delete');
  const cleanup = fixture.events.find(event => event.kind === 'cleanup-preparation');
  assert.equal(cleanup.args.p_request_id, fixture.requestId);
  assert.ok(fixture.events.indexOf(cleanup) < fixture.events.indexOf(auth));
  assert.equal(auth.userId, fixture.userId);
  assert.equal(auth.softDelete, true);
  assert.ok(fixture.events.some(event => event.kind === 'query' && event.payload?.status === 'completed'));
});

test('a cleanup job preparation failure prevents Auth deletion', async () => {
  const fixture = accountDeletionFixture({ cleanupPreparationError: true });
  assert.equal((await fixture.run()).status, 500);
  assert.equal(fixture.events.some(event => event.kind === 'auth-delete'), false);
  assert.ok(fixture.events.some(event => event.kind === 'query' && event.payload?.status === 'failed'));
});

for (const [name, options, status] of [
  ['owned Circle', { ownedCircle: true }, 503],
  ['user-owned Circle without a profile', { noProfile: true, ownedCircleByUser: true }, 503],
  ['profile-owned Circle without a user ownership match', { ownedCircleByProfile: true }, 503],
  ['unavailable Circle ownership check', { circleOwnershipError: true }, 500],
]) {
  test(`${name} stops before account, Circle or Storage mutation`, async () => {
    // Test-only erasure-gate bypass exercises the unfinished lower-level guard.
    const fixture = accountDeletionFixture(options);
    assert.equal((await fixture.run()).status, status);
    assert.ok(fixture.events.some(event => event.kind === 'query' && event.table === 'circles' && event.operation === 'select'));
    assert.equal(fixture.events.some(event => event.kind === 'mask' || event.kind === 'auth-delete' || event.kind === 'storage-list' || event.kind === 'storage-remove' || event.kind === 'cleanup-preparation'), false);
    assert.equal(fixture.events.some(event => event.kind === 'query' && event.operation !== 'select'), false);
  });
}

test('account cleanup does not directly delete owned Circles', async () => {
  const fixture = accountDeletionFixture();
  assert.equal((await fixture.run()).status, 200);
  assert.equal(fixture.events.some(event => event.kind === 'query' && event.table === 'circles' && event.operation === 'delete'), false);
});

test('a failed mask halts storage and Auth deletion and records a retryable failure', async () => {
  const fixture = accountDeletionFixture({ maskError: true });
  const response = await fixture.run();
  assert.equal(response.status, 500);
  assert.equal(fixture.events.some(event => ['storage-list', 'storage-remove', 'auth-delete'].includes(event.kind)), false);
  assert.ok(fixture.events.some(event => event.kind === 'query' && event.payload?.status === 'failed'));
});

test('a missing server-created request halts before any account cleanup', async () => {
  const fixture = accountDeletionFixture({ missingRequest: true });
  assert.equal((await fixture.run()).status, 500);
  assert.equal(fixture.events.some(event => ['mask', 'auth-delete', 'storage-list'].includes(event.kind)), false);
});

test('accounts without profiles still clean their own storage and Auth account', async () => {
  const fixture = accountDeletionFixture({ noProfile: true });
  assert.equal((await fixture.run()).status, 200);
  assert.ok(fixture.events.some(event => event.kind === 'auth-delete'));
  assert.ok(fixture.events.filter(event => event.kind === 'storage-list').every(event => event.prefix === `${fixture.userId}/`));
  assert.equal(fixture.events.some(event => event.kind === 'query' && event.table === 'matches'), false);
});

test('a recovery hold stops account deletion before any writes or storage cleanup', async () => {
  const fixture = accountDeletionFixture({ recoveryHold: true });
  assert.equal((await fixture.run()).status, 503);
  assert.equal(fixture.events.some(event => !['authenticate', 'recovery-state'].includes(event.kind)), false);
});

test('a restore detected after listing stops before removing Storage objects', async () => {
  const fixture = accountDeletionFixture({
    storageObject: true,
    afterStorageList(controls) { controls.restore(); },
  });
  const response = await fixture.run();
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'CHAT_RECOVERY_HOLD');
  assert.equal(fixture.events.some(event => event.kind === 'storage-remove' || event.kind === 'auth-delete'), false);
  assert.equal(fixture.events.some(event => event.kind === 'query' && event.payload?.status === 'completed'), false);
});

test('a Storage removal that commits during restore is detected but cannot be undone by the fence', async () => {
  const fixture = accountDeletionFixture({
    storageObject: true,
    afterStorageRemove(controls) { controls.restore(); },
  });
  const response = await fixture.run();
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'CHAT_RECOVERY_HOLD');
  assert.equal(fixture.events.filter(event => event.kind === 'storage-remove').length, 1);
  assert.equal(fixture.events.some(event => event.kind === 'auth-delete'), false);
  assert.equal(fixture.events.some(event => event.kind === 'query' && event.payload?.status === 'completed'), false);
});

test('an Auth deletion that commits during restore is detected but cannot be undone by the fence', async () => {
  const fixture = accountDeletionFixture({
    afterAuthDelete(controls) { controls.restore(); },
  });
  const response = await fixture.run();
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'CHAT_RECOVERY_HOLD');
  assert.equal(fixture.events.filter(event => event.kind === 'auth-delete').length, 1);
  assert.equal(fixture.events.some(event => event.kind === 'query' && event.payload?.status === 'completed'), false);
  assert.ok(fixture.events.some(event => event.kind === 'cleanup-preparation'));
});

test('Storage list pagination includes objects beyond the first page before Auth deletion', async () => {
  const files = Array.from({ length: 101 }, (_, index) => `photo-${String(index).padStart(3, '0')}.jpg`);
  const fixture = accountDeletionFixture({ storageFiles: files });
  const response = await fixture.run();
  assert.equal(response.status, 200);
  const lists = fixture.events.filter(event => event.kind === 'storage-list' && event.bucket === 'profile-photos' && event.prefix === `${fixture.userId}/`);
  assert.deepEqual(lists.map(event => event.offset), [0, 100]);
  const removals = fixture.events.filter(event => event.kind === 'storage-remove');
  assert.deepEqual(removals.map(event => event.paths.length), [100, 1]);
  assert.deepEqual(Array.from(removals.flatMap(event => event.paths)), files.map(name => `${fixture.userId}/${name}`));
  assert.ok(fixture.events.findIndex(event => event.kind === 'auth-delete') > fixture.events.indexOf(removals[1]));
});

test('legacy prefix cleanup preserves all Chat buckets for the other participant', async () => {
  // Test-only erasure-gate bypass; bucket-level retention is conservative and
  // does not qualify the full deletion or recipient-access lifecycle.
  const protectedBuckets = ['chat-media', 'voice-messages', 'chat-attachment-staging-v1-2', 'view-once-moderation'];
  const fixture = accountDeletionFixture({
    storageFilesByBucket: {
      'profile-photos': ['personal.jpg'],
      'chat-media': ['shared.jpg'],
      'voice-messages': ['shared.m4a'],
      'chat-attachment-staging-v1-2': ['unfinished.jpg'],
      'view-once-moderation': ['legacy-view-once.jpg'],
    },
  });
  assert.equal((await fixture.run()).status, 200);
  assert.ok(fixture.events.some(event => event.kind === 'storage-remove' && event.bucket === 'profile-photos'));
  assert.equal(fixture.events.some(event => ['storage-list', 'storage-remove'].includes(event.kind) && protectedBuckets.includes(event.bucket)), false);
  assert.equal(fixture.events.some(event => event.kind === 'query' && ['messages', 'message_attachments'].includes(event.table)), false);
  assert.equal(fixture.events.find(event => event.kind === 'auth-delete').softDelete, true);
});

test('a missing or concealed later bucket stops before any Storage removal or Auth deletion', async () => {
  const fixture = accountDeletionFixture({ missingBuckets: ['moments', 'profile-videos'], storageObject: true });
  assert.equal((await fixture.run()).status, 500);
  assert.equal(fixture.events.some(event => event.kind === 'storage-list' && ['moments', 'profile-videos'].includes(event.bucket)), false);
  assert.equal(fixture.events.some(event => event.kind === 'storage-remove' || event.kind === 'auth-delete'), false);
  assert.equal(fixture.events.some(event => event.kind === 'query' && event.table === 'account_deletion_requests' && event.operation === 'insert'), false);
  assert.equal(fixture.events.some(event => event.kind === 'mask'), false);
  assert.equal(fixture.events.some(event => event.kind === 'query' && event.payload?.status === 'completed'), false);
});

for (const [name, options] of [
  ['an ambiguous bucket 404', { bucketError: { status: 404 } }],
  ['a different bucket 404', { bucketError: { status: 404, code: 'TenantNotFound' } }],
  ['a bucket authorization failure', { bucketError: { status: 403, code: 'AccessDenied' } }],
  ['enabled object versioning', { versioningStatus: 'ENABLED' }],
  ['suspended object versioning', { versioningStatus: 'SUSPENDED' }],
  ['an unknown versioning status', { versioningStatus: 'UNKNOWN' }],
  ['a missing versioning status', { omitVersioning: true }],
]) {
  test(`${name} stops before Storage removal or Auth deletion`, async () => {
    const fixture = accountDeletionFixture({ ...options, storageObject: true });
    assert.equal((await fixture.run()).status, 500);
    assert.equal(fixture.events.some(event => event.kind === 'storage-remove' || event.kind === 'auth-delete'), false);
  });
}

for (const [name, options] of [
  ['a Storage listing error', { storageListError: true }],
  ['an invalid Storage listing response', { invalidStorageList: true }],
  ['a Storage removal error', { storageObject: true, storageRemoveError: true }],
  ['an incomplete Storage removal receipt', { storageObject: true, partialStorageRemove: true }],
  ['a missing Storage removal receipt', { storageObject: true, invalidStorageRemove: true }],
  ['a mismatched Storage removal receipt', { storageObject: true, unrelatedStorageRemove: true }],
]) {
  test(`${name} cannot be reported as successful account deletion`, async () => {
    const fixture = accountDeletionFixture(options);
    const response = await fixture.run();
    assert.equal(response.status, 500);
    assert.doesNotMatch((await response.json()).error, /private storage detail/);
    assert.equal(fixture.events.some(event => event.kind === 'auth-delete'), false);
    assert.equal(fixture.events.some(event => event.kind === 'query' && event.payload?.status === 'completed'), false);
    assert.ok(fixture.events.some(event => event.kind === 'query' && event.payload?.status === 'failed'));
  });
}

for (const [name, options] of [
  ['a lost Auth response', { authDeleteThrows: true }],
  ['an Auth error response', { authDeleteError: true }],
  ['a failed completion write after Auth success', { completeRequestError: true }],
]) {
  test(`${name} leaves the deletion request unresolved rather than claiming failure`, async () => {
    const fixture = accountDeletionFixture(options);
    const response = await fixture.run();
    assert.equal(response.status, 500);
    assert.equal((await response.json()).error, 'Unable to confirm account deletion.');
    assert.equal(fixture.events.filter(event => event.kind === 'auth-delete').length, 1);
    assert.equal(fixture.events.some(event => event.kind === 'query' && event.payload?.status === 'failed'), false);
  });
}

test('unauthenticated requests cannot create an audit request or mask an account', async () => {
  const fixture = accountDeletionFixture({ unauthorized: true });
  assert.equal((await fixture.run()).status, 401);
  assert.equal(fixture.events.some(event => event.kind !== 'authenticate'), false);
});

test('invalid deletion reasons are rejected before authentication and cleanup', async () => {
  const fixture = accountDeletionFixture();
  assert.equal((await fixture.run({ reasonKeys: ['unrecognised'] })).status, 400);
  assert.equal(fixture.events.length, 0);
});
