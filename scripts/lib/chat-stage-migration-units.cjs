'use strict';

// Offline preparation only. This module does not connect to a database or
// decide whether a staging deployment is safe. The execution connection,
// worker holds, ledger schema and unknown-commit handling need separate proof.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const manifestPath = 'docs/releases/bmre-2-0-staging-apply-manifest-20261127.json';
const manifestHash = '9265702d8b78f8e026144f6580403a956d222033e2a033d1d6596d07051b8679';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function loadUnits({ rootDir = root } = {}) {
  const manifestBytes = readFileSync(path.join(rootDir, manifestPath));
  assert.equal(digest(manifestBytes), manifestHash, 'Frozen execution manifest changed');
  const manifest = JSON.parse(manifestBytes);
  assert.equal(manifest.targetProjectRef, 'xsgzxadwuxuziubglvps');
  assert.equal(manifest.migrations.length, 12);
  const entries = manifest.migrations;
  let previous = '';
  return entries.map(({ path: file, sha256 }) => {
    assert.match(file, /^supabase\/migrations\/\d{14}_[a-z0-9_]+\.sql$/);
    assert.match(sha256, /^[a-f0-9]{64}$/);
    const version = path.basename(file).slice(0, 14);
    assert.ok(version > previous, 'Migration order is not strictly increasing');
    previous = version;
    const bytes = readFileSync(path.join(rootDir, file));
    assert.equal(digest(bytes), sha256, `Migration hash mismatch: ${file}`);
    const sql = bytes.toString('utf8');
    assert.ok(Buffer.from(sql, 'utf8').equals(bytes), `Non-UTF8 migration: ${file}`);
    const wrapped = /^((?:--[^\r\n]*\r?\n|\r?\n)*)begin;\r?\n([\s\S]*?)\r?\ncommit;\s*$/i.exec(sql);
    const body = wrapped ? `${wrapped[1]}${wrapped[2]}` : sql;
    assert.doesNotMatch(body, /^\s*(?:begin|commit|rollback);\s*$/im, `Nested transaction control: ${file}`);
    return { version, name: path.basename(file, '.sql').slice(15), file, sha256, body };
  });
}

// Returns the exact migration body for a caller-owned transaction. Candidate
// table fencing must be attached in the same transaction before commit.
function bodyWithMaintenance(unit, holdChangeId) {
  assert.match(holdChangeId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  return `${unit.body}\nselect private.chat_maintenance_attach_candidate_tables(1);\n`;
}

module.exports = { loadUnits, bodyWithMaintenance };
