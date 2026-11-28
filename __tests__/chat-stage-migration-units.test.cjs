'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { loadUnits, bodyWithMaintenance } = require('../scripts/lib/chat-stage-migration-units.cjs');

const workspace = path.resolve(__dirname, '..');
const manifest = 'docs/releases/bmre-2-0-staging-apply-manifest-20261127.json';
const holdId = '11111111-1111-4111-8111-111111111111';

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-stage-unit-test-'));
  const units = loadUnits();
  for (const file of [manifest, ...units.map((unit) => unit.file)]) {
    const dest = path.join(dir, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(workspace, file), dest);
  }
  return dir;
}

test('loads the exact 12 pinned candidate migrations in order', () => {
  const units = loadUnits();
  assert.equal(units.length, 12);
  assert.equal(units[0].version, '20261121090000');
  assert.equal(units[4].version, '20261121102000');
  assert.equal(units.at(-1).version, '20261126095449');
  assert.ok(units.every((unit, i) => i === 0 || units[i - 1].version < unit.version));
});

test('rejects a changed migration even when the manifest is unchanged', (t) => {
  const dir = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.appendFileSync(path.join(dir, loadUnits()[0].file), '\n-- modified fixture\n');
  assert.throws(() => loadUnits({ rootDir: dir }), /Migration hash mismatch/);
});

test('rejects changes to the frozen target or migration sequence', (t) => {
  const dir = fixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, manifest);
  const original = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, original.replace('xsgzxadwuxuziubglvps', 'wrong-project'));
  assert.throws(() => loadUnits({ rootDir: dir }), /Frozen execution manifest changed/);
  const reordered = JSON.parse(original);
  [reordered.migrations[0], reordered.migrations[1]] =
    [reordered.migrations[1], reordered.migrations[0]];
  fs.writeFileSync(file, JSON.stringify(reordered));
  assert.throws(() => loadUnits({ rootDir: dir }), /Frozen execution manifest changed/);
});

test('attaches candidate-table fencing after every migration body', () => {
  const units = loadUnits();
  const m1 = bodyWithMaintenance(units[0], holdId);
  const last = bodyWithMaintenance(units.at(-1), holdId);
  assert.ok(m1.startsWith(units[0].body));
  assert.ok(m1.endsWith('\nselect private.chat_maintenance_attach_candidate_tables(1);\n'));
  assert.ok(last.startsWith(units.at(-1).body));
  assert.ok(last.endsWith('\nselect private.chat_maintenance_attach_candidate_tables(1);\n'));
  assert.throws(() => bodyWithMaintenance(units[0], "';select 1;--"), /match/);
  assert.doesNotMatch(bodyWithMaintenance(units[7], holdId), /^\s*(begin|commit);\s*$/im);
});
