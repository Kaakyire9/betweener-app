'use strict';
/* global __dirname */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DEFAULT_MANIFEST, loadCutoverUnits, transactionFor } = require('../scripts/lib/bmre-staging-cutover-units.cjs');

const workspace = path.resolve(__dirname, '..');

function copyFixture() {
  const source = loadCutoverUnits();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bmre-cutover-units-'));
  for (const relative of [DEFAULT_MANIFEST, source.bootstrap.path, ...source.migrations.map((item) => item.path)]) {
    const destination = path.join(root, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(workspace, relative), destination);
  }
  return root;
}

test('loads the exact blocked bootstrap and twelve-file staging suffix', () => {
  const result = loadCutoverUnits();
  assert.equal(result.migrations.length, 12);
  assert.equal(result.migrations[0].id, '20261121090000');
  assert.equal(result.migrations.at(-1).id, '20261126095449');
  assert.equal(result.bootstrap.path, 'supabase/operations/chat-maintenance-supported-bootstrap.sql');
  assert.ok(result.migrations.every((item, index) => index === 0 || result.migrations[index - 1].id < item.id));
});

test('builds one caller-owned transaction with the attachment postcondition before commit', () => {
  for (const unit of loadCutoverUnits().migrations) {
    const sql = transactionFor(unit, 1);
    assert.match(sql, /^begin;\n/);
    assert.match(sql, /select private\.chat_maintenance_attach_candidate_tables\(1\);\ncommit;\n$/);
    assert.equal((sql.match(/^begin;$/gim) || []).length, 1);
    assert.equal((sql.match(/^commit;$/gim) || []).length, 1);
    assert.equal((sql.match(/chat_maintenance_attach_candidate_tables/g) || []).length, 1);
  }
  assert.throws(() => transactionFor(loadCutoverUnits().migrations[0], 0), /positive safe integer/);
});

test('fails closed on manifest authorization, bootstrap drift and migration drift', (t) => {
  const root = copyFixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifestPath = path.join(root, DEFAULT_MANIFEST);
  const original = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  fs.writeFileSync(manifestPath, `${JSON.stringify({ ...original, hostedExecutionAuthorized: false }, null, 2)}\n`);
  assert.throws(() => loadCutoverUnits({ rootDir: root }), /false !== true/);
  fs.writeFileSync(manifestPath, `${JSON.stringify(original, null, 2)}\n`);
  fs.appendFileSync(path.join(root, original.maintenanceBootstrap.path), '\n-- drift\n');
  assert.throws(() => loadCutoverUnits({ rootDir: root }), /bootstrap byte count changed/i);
  fs.copyFileSync(path.join(workspace, original.maintenanceBootstrap.path), path.join(root, original.maintenanceBootstrap.path));
  fs.appendFileSync(path.join(root, original.migrations[0].path), '\n-- drift\n');
  assert.throws(() => loadCutoverUnits({ rootDir: root }), /Migration byte count changed/);
});
