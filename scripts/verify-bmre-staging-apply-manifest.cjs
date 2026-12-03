/* global __dirname */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync, statSync } = require('node:fs');
const path = require('node:path');
const { CANDIDATE_ROUTES, loadDisposableCutoverArtifacts } = require('./lib/bmre-disposable-cutover-artifacts.cjs');

const STAGING_PROJECT = 'xsgzxadwuxuziubglvps';
const PRODUCTION_PROJECT = 'jbyblhithbqwojhwlenv';
const MANIFEST_PATH = 'docs/releases/bmre-2-0-staging-apply-manifest-20261127.json';
const EXPECTED_MIGRATIONS = [
  '20261121090000_chat_dr1_recovered_projection.sql',
  '20261121091000_chat_dr1_recovered_media_authority.sql',
  '20261121100000_chat_dr2_controlled_activation.sql',
  '20261121101000_chat_dr2_permit_renewal.sql',
  '20261121102000_chat_dr2_transport_enforcement.sql',
  '20261121103000_chat_dr2a_privileged_containment.sql',
  '20261125234928_chat_read_preference_revision.sql',
  '20261126072200_chat_private_unread_revision.sql',
  '20261126080022_chat_summary_writer_execution.sql',
  '20261126084908_chat_legacy_read_privacy_containment.sql',
  '20261126094724_chat_legacy_summary_private_unread.sql',
  '20261126095449_chat_legacy_canonical_delivery_bridge.sql',
];
const EXPECTED_FORWARD_REPAIRS = [
  '20261129114706_chat_receipt_inner_acl_grantor_containment.sql',
];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function verifyManifest(root, manifest) {
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.targetProjectRef, STAGING_PROJECT);
  assert.equal(manifest.forbiddenProductionProjectRef, PRODUCTION_PROJECT);
  assert.equal(manifest.environment, 'staging');
  assert.equal(manifest.status, 'authorized_staging_cutover_in_progress');
  assert.equal(manifest.hostedExecutionAuthorized, true);
  assert.equal(manifest.edgeDeploymentAuthorized, true);
  assert.equal(manifest.productionChangesAuthorized, false);
  assert.equal(manifest.supabaseDbPushAllowed, false);
  assert.equal(manifest.executionMode, 'explicit_reviewed_transactional_sequence');
  assert.deepEqual(manifest.authorization, {
    source: 'product_owner_instruction_in_current_session',
    authorizedAtUtc: '2026-11-28T10:12:20.221Z',
    scope: 'staging_no_enquiry_cutover_sequence_only',
  });
  assert.equal(manifest.maintenanceBootstrap.path,
    'supabase/operations/chat-maintenance-supported-bootstrap.sql');
  assert.equal(manifest.maintenanceBootstrap.usesManagedStorageTriggers, false);
  assert.equal(manifest.maintenanceBootstrap.clientWriteBoundary, 'restrictive_storage_objects_rls');
  assert.equal(manifest.maintenanceBootstrap.serviceWriteBoundary, 'durable_edge_operation_ledger');
  assert.equal(manifest.maintenanceBootstrap.legacyStorageIngressDrainHours, 24);
  assert.equal(manifest.maintenanceBootstrap.serviceLedgerAuthorization,
    'explicit_execute_acl_service_role_only');
  assert.deepEqual(manifest.credentialCutover, {
    scope: 'staging_only',
    requiredSecretKeyName: 'bmre_staging_cutover_20261128',
    frontendKeyClass: 'publishable',
    inventoryAllDeployedEdgeFunctions: true,
    deleteAllPreCutoverSecretKeys: true,
    deactivateLegacyKeys: true,
    readbackMayExposeKeyValues: false,
    drainStartsAfter: 'hold_entry_and_credential_revocation',
  });
  assert.equal(manifest.edgeCandidate.pinStatus, 'repinned_for_full_chat_candidate_freeze_20261203');
  assert.equal(manifest.edgeCandidate.deploymentBlockedUntilPostDrainReadback, true);
  assert.equal(manifest.edgeCandidate.supersedesExecutionPacketEdgeTable, true);
  const edgeArtifacts = loadDisposableCutoverArtifacts({ rootDir: root });
  assert.equal(manifest.edgeCandidate.candidateSetSha256, edgeArtifacts.candidateSetSha256,
    'Staging Edge candidate set changed');
  assert.deepEqual(manifest.edgeCandidate.config, edgeArtifacts.routes[0].config,
    'Staging Edge configuration changed');
  assert.deepEqual(manifest.edgeCandidate.held, edgeArtifacts.held,
    'Staging held Edge artifact changed');
  assert.deepEqual(manifest.edgeCandidate.routes.map(({ route }) => route), CANDIDATE_ROUTES);
  for (const [index, pinned] of manifest.edgeCandidate.routes.entries()) {
    const actual = edgeArtifacts.routes[index];
    assert.equal(pinned.order, index + 1);
    assert.equal(pinned.route, actual.route);
    assert.equal(pinned.verifyJwt, actual.verifyJwt, `${pinned.route} JWT mode changed`);
    assert.equal(pinned.sourceGraphSha256, actual.sourceGraphSha256,
      `${pinned.route} source graph changed`);
  }
  assert.equal(manifest.edgeCandidate.routes
    .find(({ route }) => route === 'chat-attachment-retention').verifyJwt, false,
  'Scheduled attachment retention must authenticate x-cron-secret in the handler');
  assert.equal(manifest.migrationPostcondition,
    'In each migration transaction, call private.chat_maintenance_attach_candidate_tables with the held revision before commit.');
  const bootstrapPath = path.join(root, manifest.maintenanceBootstrap.path);
  const bootstrapBytes = readFileSync(bootstrapPath);
  assert.equal(manifest.maintenanceBootstrap.bytes, statSync(bootstrapPath).size);
  assert.equal(manifest.maintenanceBootstrap.sha256, sha256(bootstrapBytes));
  assert.doesNotMatch(bootstrapBytes.toString('utf8'),
    /create trigger[^;]+on storage\.(?:objects|buckets)/is);
  const bootstrapSql = bootstrapBytes.toString('utf8');
  const ledgerRpcSql = bootstrapSql.slice(
    bootstrapSql.indexOf('create function public.rpc_service_chat_storage_begin'),
    bootstrapSql.indexOf('create function private.chat_maintenance_storage_drain_status'),
  );
  assert.doesNotMatch(ledgerRpcSql, /auth\.role\(\)/,
    'Service ledger RPCs must rely on explicit execution ACLs, not deprecated auth.role() checks');
  assert.deepEqual(manifest.requiredRemoteBaselineMigrations, ['20261125183007', '20261125185553']);
  assert.deepEqual(manifest.migrations.map(({ path: file }) => path.posix.basename(file)), EXPECTED_MIGRATIONS);
  assert.equal(new Set(manifest.migrations.map(({ id }) => id)).size, EXPECTED_MIGRATIONS.length);
  assert.deepEqual(manifest.forwardRepairs.map(({ path: file }) => path.posix.basename(file)),
    EXPECTED_FORWARD_REPAIRS);
  assert.equal(new Set(manifest.forwardRepairs.map(({ id }) => id)).size,
    EXPECTED_FORWARD_REPAIRS.length);
  assert.equal(manifest.blockingPreconditions.length, 9);

  let previousId = '';
  for (const [index, migration] of manifest.migrations.entries()) {
    assert.equal(migration.order, index + 1);
    assert.match(migration.id, /^[0-9]{14}$/);
    assert.ok(migration.id > previousId, 'Migration IDs must be strictly increasing');
    assert.equal(path.posix.basename(migration.path).slice(0, 14), migration.id);
    assert.match(migration.path, /^supabase\/migrations\/[0-9]{14}_[a-z0-9_]+\.sql$/);
    const absolute = path.join(root, migration.path);
    const bytes = readFileSync(absolute);
    assert.equal(statSync(absolute).size, migration.bytes, `${migration.path} byte count changed`);
    assert.equal(sha256(bytes), migration.sha256, `${migration.path} hash changed`);
    assert.doesNotMatch(bytes.toString('utf8'), new RegExp(PRODUCTION_PROJECT),
      `${migration.path} contains the production project reference`);
    previousId = migration.id;
  }
  for (const [index, repair] of manifest.forwardRepairs.entries()) {
    assert.equal(repair.order, index + 1);
    assert.match(repair.id, /^[0-9]{14}$/);
    assert.ok(repair.id > previousId, 'Forward repair IDs must follow the base suffix');
    assert.equal(path.posix.basename(repair.path).slice(0, 14), repair.id);
    assert.match(repair.path, /^supabase\/migrations\/[0-9]{14}_[a-z0-9_]+\.sql$/);
    const absolute = path.join(root, repair.path);
    const bytes = readFileSync(absolute);
    assert.equal(statSync(absolute).size, repair.bytes, `${repair.path} byte count changed`);
    assert.equal(sha256(bytes), repair.sha256, `${repair.path} hash changed`);
    assert.doesNotMatch(bytes.toString('utf8'), new RegExp(PRODUCTION_PROJECT),
      `${repair.path} contains the production project reference`);
    previousId = repair.id;
  }
  return {
    targetProjectRef: manifest.targetProjectRef,
    migrations: manifest.migrations.length,
    forwardRepairs: manifest.forwardRepairs.length,
    edgeRoutes: manifest.edgeCandidate.routes.length,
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

module.exports = {
  EXPECTED_FORWARD_REPAIRS,
  EXPECTED_MIGRATIONS,
  MANIFEST_PATH,
  loadAndVerify,
  verifyManifest,
};
