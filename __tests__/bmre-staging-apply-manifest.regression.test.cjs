/* global __dirname */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { MANIFEST_PATH, loadAndVerify, verifyManifest } = require('../scripts/verify-bmre-staging-apply-manifest.cjs');

const root = path.resolve(__dirname, '..');
const readManifest = () => JSON.parse(readFileSync(path.join(root, MANIFEST_PATH), 'utf8'));

test('staging apply manifest pins the complete reviewed suffix', () => {
  assert.deepEqual(loadAndVerify(root), {
    targetProjectRef: 'xsgzxadwuxuziubglvps',
    migrations: 12,
    status: 'authorized_staging_cutover_in_progress',
  });
});

test('staging apply manifest rejects production, authorization and source drift', () => {
  const production = readManifest();
  production.targetProjectRef = production.forbiddenProductionProjectRef;
  assert.throws(() => verifyManifest(root, production));

  const deauthorized = readManifest();
  deauthorized.hostedExecutionAuthorized = false;
  assert.throws(() => verifyManifest(root, deauthorized));

  const drifted = readManifest();
  drifted.migrations[0].sha256 = '0'.repeat(64);
  assert.throws(() => verifyManifest(root, drifted), /hash changed/);

  const unsafeBootstrap = readManifest();
  unsafeBootstrap.maintenanceBootstrap.usesManagedStorageTriggers = true;
  assert.throws(() => verifyManifest(root, unsafeBootstrap));
});
