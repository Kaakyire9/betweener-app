'use strict';
/* global __dirname */

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync, statSync } = require('node:fs');
const path = require('node:path');
const { loadDisposableCutoverArtifacts } = require('./lib/bmre-disposable-cutover-artifacts.cjs');

const PRODUCTION_PROJECT = 'jbyblhithbqwojhwlenv';
const STAGING_PROJECT = 'xsgzxadwuxuziubglvps';
const MANIFEST_PATH = 'docs/releases/bmre-2-0-production-apply-manifest-20261128.json';
const SUMMARY_EXECUTION = '20261126080022_chat_summary_writer_execution.sql';
const EDGE_ROUTES = [
  'private-message-guard-send',
  'chat-attachment-finalize',
  'chat-attachment-consume',
  'push-notifications',
  'chat-attachment-retention',
  'mark_viewonce_viewed',
  'get_signed_viewonce_url',
  'moderation-evidence-retention',
  'content-moderation-evidence',
];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function verifyFile(root, unit) {
  assert.match(unit.path, /^supabase\/migrations\/[0-9]{14}_[a-z0-9_]+\.sql$/);
  assert.equal(path.posix.basename(unit.path).slice(0, 14), unit.id);
  const absolute = path.join(root, unit.path);
  const bytes = readFileSync(absolute);
  assert.equal(statSync(absolute).size, unit.bytes, `${unit.path} byte count changed`);
  assert.equal(sha256(bytes), unit.sha256, `${unit.path} hash changed`);
}

function verifyManifest(root, manifest) {
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.targetProjectRef, PRODUCTION_PROJECT);
  assert.equal(manifest.forbiddenStagingProjectRef, STAGING_PROJECT);
  assert.equal(manifest.environment, 'production');
  assert.equal(manifest.status, 'blocked_qualification_only');
  assert.equal(manifest.hostedExecutionAuthorized, false);
  assert.equal(manifest.edgeDeploymentAuthorized, false);
  assert.equal(manifest.productionChangesAuthorized, false);
  assert.equal(manifest.supabaseDbPushAllowed, false);
  assert.equal(manifest.remoteBaseline.ledgerRows, 201);
  assert.equal(manifest.remoteBaseline.latestVersion, '20261128192959');
  assert.equal(manifest.dependencies.length, 13);
  assert.equal(manifest.migrations.length, 24);
  assert.equal(manifest.blockingPreconditions.length, 9);

  const allUnits = [...manifest.dependencies, ...manifest.migrations];
  assert.equal(new Set(allUnits.map((unit) => unit.path)).size, allUnits.length);
  assert.equal(allUnits.some((unit) => path.posix.basename(unit.path) === SUMMARY_EXECUTION), false);
  assert.deepEqual(manifest.alreadySatisfiedByContainment.map((unit) => path.posix.basename(unit.path)),
    [SUMMARY_EXECUTION]);
  manifest.dependencies.forEach((unit, index) => {
    assert.equal(unit.order, index + 1);
    verifyFile(root, unit);
  });
  manifest.migrations.forEach((unit, index) => {
    assert.equal(unit.order, index + 1);
    verifyFile(root, unit);
  });

  const configBytes = readFileSync(path.join(root, manifest.edgeConfig.path));
  assert.equal(sha256(configBytes), manifest.edgeConfig.sha256, 'Edge configuration hash changed');
  const artifacts = loadDisposableCutoverArtifacts({ rootDir: root });
  const available = new Map(artifacts.routes.map((route) => [route.route, route]));
  assert.deepEqual(manifest.edgeRoutes.map((route) => route.route), EDGE_ROUTES);
  for (const [index, route] of manifest.edgeRoutes.entries()) {
    assert.equal(route.order, index + 1);
    const actual = available.get(route.route);
    assert.ok(actual, `Missing Edge source graph for ${route.route}`);
    assert.equal(route.verifyJwt, actual.verifyJwt, `${route.route} JWT mode changed`);
    assert.equal(route.sourceGraphSha256, actual.sourceGraphSha256,
      `${route.route} source graph changed`);
  }
  assert.equal(manifest.edgeRoutes.find((route) => route.route === 'chat-attachment-retention').verifyJwt,
    false);
  assert.ok(manifest.excludedScope.some((entry) => entry.includes('Connect, Live, Circle')));
  return {
    targetProjectRef: manifest.targetProjectRef,
    dependencies: manifest.dependencies.length,
    migrations: manifest.migrations.length,
    edgeRoutes: manifest.edgeRoutes.length,
    status: manifest.status,
  };
}

function loadAndVerify(root = path.resolve(__dirname, '..')) {
  const manifest = JSON.parse(readFileSync(path.join(root, MANIFEST_PATH), 'utf8'));
  return verifyManifest(root, manifest);
}

if (require.main === module) {
  try {
    process.stdout.write(`${JSON.stringify(loadAndVerify(), null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { EDGE_ROUTES, MANIFEST_PATH, loadAndVerify, verifyManifest };
