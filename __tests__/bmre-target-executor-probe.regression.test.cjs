/* global __dirname */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { adapt } = require('../scripts/test-bmre-target-executor-probe-local.cjs');

const root = path.resolve(__dirname, '..');
const source = readFileSync(path.join(root, 'scripts/test-bmre-repo-baseline-feasibility.cjs'), 'utf8');

test('executor probe keeps history isolated and routes only the suffix to postgres', () => {
  const probe = adapt(source);
  assert.match(probe, /--network=none/);
  assert.match(probe, /cron\.launch_active_jobs=off/);
  assert.match(probe, /session_preload_libraries=supautils/);
  assert.match(probe, /name >= '20261121090000' \? args\.map/);
  assert.match(probe, /grant all on auth\.users,auth\.sessions,storage\.buckets,storage\.objects,realtime\.messages to postgres/);
  assert.match(probe, /local-nonsuperuser-managed-role-model-not-hosted/);
});

test('executor probe refuses a changed or duplicated chain anchor', () => {
  assert.throws(() => adapt(source.replace('          command(args, { input: migration, timeout: SQL_TIMEOUT_MS });',
    '          command(otherArgs);')),
  /Chain anchor changed/);
  assert.throws(() => adapt(source.replace('create role postgres superuser login;',
    'create role postgres superuser login;\ncreate role postgres superuser login;')), /Roles anchor changed/);
});
