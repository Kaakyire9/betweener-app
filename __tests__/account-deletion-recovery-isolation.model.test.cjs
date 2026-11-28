// A threat model only: it does not connect to Supabase or prove that a real
// restore, database import, credential rotation, or Storage copy is isolated.
const test = require('node:test');
const assert = require('node:assert/strict');

function project(name) {
  const storage = new Map();
  const users = new Set();
  return { name, storage, users };
}

// Requests are bound to their destination at dispatch, as an HTTP request is.
function dispatchDelete(target, user, path) {
  return () => {
    target.storage.delete(path);
    target.users.delete(user);
  };
}

function admitRestoredTarget(evidence) {
  const required = [
    'distinctEndpoints', 'separateCredentials', 'inboundHeld',
    'outboundHeldBeforeImport', 'jobsAndTriggersReviewed',
    'sourceReferencesReviewed', 'objectCopiesVerified', 'deletionHistoryReconciled',
    'generationRebound', 'operatorsRehearsed',
  ];
  return required.every((key) => evidence[key] === true);
}

const completeEvidence = () => ({
  distinctEndpoints: true, separateCredentials: true, inboundHeld: true,
  outboundHeldBeforeImport: true, jobsAndTriggersReviewed: true,
  sourceReferencesReviewed: true, objectCopiesVerified: true,
  deletionHistoryReconciled: true, generationRebound: true, operatorsRehearsed: true,
});

test('a delayed source-bound deletion cannot reach a distinct target', () => {
  const source = project('source');
  const target = project('target');
  source.storage.set('user/photo', 'source bytes');
  target.storage.set('user/photo', 'target bytes');
  source.users.add('user');
  target.users.add('user');
  const later = dispatchDelete(source, 'user', 'user/photo');
  later();
  assert.equal(source.storage.has('user/photo'), false);
  assert.equal(target.storage.get('user/photo'), 'target bytes');
  assert.equal(target.users.has('user'), true);
});

test('same-project rewind is not isolated from a delayed source-bound request', () => {
  const reusedTarget = project('same endpoint');
  const later = dispatchDelete(reusedTarget, 'user', 'user/photo');
  reusedTarget.storage.set('user/photo', 'restored bytes');
  reusedTarget.users.add('user');
  later();
  assert.equal(reusedTarget.storage.has('user/photo'), false);
  assert.equal(reusedTarget.users.has('user'), false);
});

test('new endpoints do not protect the source from restored jobs that still reference it', () => {
  const source = project('source');
  const target = project('target');
  source.storage.set('user/photo', 'source bytes');
  target.storage.set('user/photo', 'target bytes');
  // Represents a cloned cron/pg_net task retaining source URL and credentials.
  const restoredSourceJob = dispatchDelete(source, 'user', 'user/photo');
  restoredSourceJob();
  assert.equal(source.storage.has('user/photo'), false);
  assert.equal(target.storage.has('user/photo'), true);
  assert.equal(admitRestoredTarget({ ...completeEvidence(), sourceReferencesReviewed: false }), false);
});

test('a lost delete response and an object absent from source do not establish recoverable bytes', () => {
  const source = project('source');
  const target = project('target');
  source.storage.set('user/photo', 'source bytes');
  const lostResponse = dispatchDelete(source, 'user', 'user/photo');
  lostResponse();
  if (source.storage.has('user/photo')) target.storage.set('user/photo', source.storage.get('user/photo'));
  assert.equal(target.storage.has('user/photo'), false);
  assert.equal(admitRestoredTarget({ ...completeEvidence(), objectCopiesVerified: false }), false);
});

test('unknown or missing evidence keeps the model held; all independent requirements are necessary', () => {
  const complete = completeEvidence();
  assert.equal(admitRestoredTarget(complete), true);
  for (const key of Object.keys(complete)) {
    assert.equal(admitRestoredTarget({ ...complete, [key]: false }), false, key);
    const missing = { ...complete };
    delete missing[key];
    assert.equal(admitRestoredTarget(missing), false, key);
  }
});

test('a binary clone with automatically running jobs does not satisfy pre-import outbound hold', () => {
  assert.equal(admitRestoredTarget({ ...completeEvidence(), outboundHeldBeforeImport: false }), false);
});
