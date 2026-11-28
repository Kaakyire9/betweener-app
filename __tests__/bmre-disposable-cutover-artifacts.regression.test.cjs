'use strict';
/* global __dirname */

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const {
  CANDIDATE_ROUTES,
  HELD_ROUTES,
  loadDisposableCutoverArtifacts,
  resolveLocalImport,
  verifyJwtFor,
} = require('../scripts/lib/bmre-disposable-cutover-artifacts.cjs');

const root = path.resolve(__dirname, '..');

test('pins the three-route hold and all fourteen current candidate source graphs', () => {
  const result = loadDisposableCutoverArtifacts();
  assert.deepEqual(result.held.routes, [...HELD_ROUTES]);
  assert.equal(result.routes.length, 14);
  assert.deepEqual(result.routes.map((item) => item.route), [...CANDIDATE_ROUTES]);
  assert.match(result.held.sha256, /^[0-9a-f]{64}$/);
  assert.match(result.candidateSetSha256, /^[0-9a-f]{64}$/);
  assert.ok(result.routes.every((item) => item.files.some((file) => file.path === item.entry)));
  for (const route of result.routes.filter((item) => item.route !== 'private-message-guard-send'
      && item.route !== 'push-notifications')) {
    assert.ok(route.files.some((file) => file.path.endsWith('/chat-maintenance-storage.ts')),
      `${route.route} is missing the durable Storage wrapper from its source graph`);
  }
});

test('uses explicit function JWT configuration and the secure default', () => {
  const config = '[functions.open]\nverify_jwt = false\n[functions.closed]\nverify_jwt = true\n';
  assert.equal(verifyJwtFor(config, 'open'), false);
  assert.equal(verifyJwtFor(config, 'closed'), true);
  assert.equal(verifyJwtFor(config, 'defaulted'), true);
});

test('local Edge imports cannot escape the functions root', () => {
  assert.equal(resolveLocalImport(root, 'supabase/functions/chat-attachment-finalize/index.ts',
    '../_shared/chat-maintenance-storage.ts'),
  'supabase/functions/_shared/chat-maintenance-storage.ts');
  assert.throws(() => resolveLocalImport(root, 'supabase/functions/x/index.ts', '../../../package.json'),
    /escapes the functions root/);
});
