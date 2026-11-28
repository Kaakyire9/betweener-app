'use strict';
/* global __dirname */

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_MANIFEST = 'docs/releases/bmre-2-0-staging-apply-manifest-20261127.json';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function unwrapMigration(sql, id) {
  const wrapped = /^((?:\s*--[^\r\n]*(?:\r?\n)|\s*\r?\n)*)\s*begin;\s*\r?\n([\s\S]*?)\r?\n\s*commit;\s*$/i.exec(sql);
  if (!wrapped) {
    assert.equal(id, '20261125234928', `Unexpected migration transaction shape: ${id}`);
    assert.doesNotMatch(sql, /^\s*(?:begin|commit|rollback);\s*$/im, `Nested transaction control: ${id}`);
    return sql.trimEnd();
  }
  const body = `${wrapped[1]}${wrapped[2]}`.trimEnd();
  assert.doesNotMatch(body, /^\s*(?:begin|commit|rollback);\s*$/im, `Nested transaction control: ${id}`);
  return body;
}

function loadCutoverUnits({ rootDir = path.resolve(__dirname, '../..'), manifestPath = DEFAULT_MANIFEST } = {}) {
  const manifestBytes = fs.readFileSync(path.join(rootDir, manifestPath));
  const manifest = JSON.parse(manifestBytes);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.targetProjectRef, 'xsgzxadwuxuziubglvps');
  assert.equal(manifest.forbiddenProductionProjectRef, 'jbyblhithbqwojhwlenv');
  assert.equal(manifest.environment, 'staging');
  assert.equal(manifest.status, 'authorized_staging_cutover_in_progress');
  assert.equal(manifest.hostedExecutionAuthorized, true);
  assert.equal(manifest.edgeDeploymentAuthorized, true);
  assert.equal(manifest.productionChangesAuthorized, false);
  assert.equal(manifest.supabaseDbPushAllowed, false);
  assert.equal(manifest.executionMode, 'explicit_reviewed_transactional_sequence');
  assert.equal(manifest.migrationPostcondition,
    'In each migration transaction, call private.chat_maintenance_attach_candidate_tables with the held revision before commit.');
  assert.equal(manifest.maintenanceBootstrap.usesManagedStorageTriggers, false);
  assert.equal(manifest.maintenanceBootstrap.legacyStorageIngressDrainHours, 24);

  const bootstrapPath = manifest.maintenanceBootstrap.path;
  const bootstrapBytes = fs.readFileSync(path.join(rootDir, bootstrapPath));
  assert.equal(bootstrapBytes.length, manifest.maintenanceBootstrap.bytes, 'Maintenance bootstrap byte count changed');
  assert.equal(sha256(bootstrapBytes), manifest.maintenanceBootstrap.sha256, 'Maintenance bootstrap hash changed');

  assert.equal(manifest.migrations.length, 12);
  let previous = '';
  const migrations = manifest.migrations.map((entry, index) => {
    assert.equal(entry.order, index + 1);
    assert.match(entry.id, /^\d{14}$/);
    assert.ok(entry.id > previous, 'Migration order is not strictly increasing');
    previous = entry.id;
    assert.equal(path.basename(entry.path).slice(0, 14), entry.id);
    const bytes = fs.readFileSync(path.join(rootDir, entry.path));
    assert.equal(bytes.length, entry.bytes, `Migration byte count changed: ${entry.path}`);
    assert.equal(sha256(bytes), entry.sha256, `Migration hash changed: ${entry.path}`);
    const body = unwrapMigration(bytes.toString('utf8'), entry.id);
    return { ...entry, body };
  });

  return {
    manifestPath,
    manifestSha256: sha256(manifestBytes),
    bootstrap: { path: bootstrapPath, sha256: sha256(bootstrapBytes), bytes: bootstrapBytes },
    migrations,
  };
}

function transactionFor(unit, heldRevision) {
  assert.ok(Number.isSafeInteger(heldRevision) && heldRevision > 0, 'Held revision must be a positive safe integer');
  assert.match(unit.id, /^\d{14}$/);
  assert.ok(typeof unit.body === 'string' && unit.body.length > 0);
  return `begin;\n${unit.body}\nselect private.chat_maintenance_attach_candidate_tables(${heldRevision});\ncommit;\n`;
}

module.exports = { DEFAULT_MANIFEST, loadCutoverUnits, transactionFor, unwrapMigration };
