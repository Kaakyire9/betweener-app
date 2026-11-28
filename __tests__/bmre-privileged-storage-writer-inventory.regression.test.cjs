/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { auditPrivilegedStorageWriters } = require('../scripts/lib/bmre-privileged-storage-writer-inventory.cjs');

test('workspace privileged Storage writers are completely classified', () => {
  const result = auditPrivilegedStorageWriters(path.resolve(__dirname, '..'));
  assert.deepEqual(result.errors, []);
  assert.ok(result.inventory.some((item) => item.classification === 'guarded-chat-storage'));
  assert.ok(result.inventory.some((item) => item.classification === 'guarded-shared-storage'));
  assert.ok(result.inventory.some((item) => item.classification === 'held-chat-storage-writer'));
  assert.ok(result.scheduledWorkers.some((item) =>
    item.route === 'profile-media-remediation-v1-2'
      && item.classification === 'guarded-shared-storage'));
  assert.ok(result.storageScripts.every((item) =>
    item.classification === 'synthetic-storage-drill'
      && item.protectedBuckets.length === 0));
});

test('an unknown protected or dynamic writer fails closed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bmre-storage-inventory-'));
  const route = path.join(root, 'supabase', 'functions', 'unknown-writer');
  fs.mkdirSync(route, { recursive: true });
  fs.writeFileSync(path.join(route, 'index.ts'), [
    "const bucket = 'chat-media';",
    'await admin.storage.from(bucket).remove([path]);',
  ].join('\n'));
  const scripts = path.join(root, 'scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, 'unknown-writer.cjs'), [
    "const bucket = 'chat-media';",
    "fetch(`/storage/v1/object/${bucket}/path`);",
  ].join('\n'));
  const migrations = path.join(root, 'supabase', 'migrations');
  fs.mkdirSync(migrations, { recursive: true });
  fs.writeFileSync(path.join(migrations, '20261127000000_unknown.sql'), [
    "select cron.schedule('unknown','* * * * *',",
    "  'select net.http_post(url := ''https://example.test/functions/v1/unknown-writer'')');",
  ].join('\n'));
  const result = auditPrivilegedStorageWriters(root);
  assert.ok(result.errors.some((error) => error.includes('protected Storage access is not inventoried')));
  assert.ok(result.errors.some((error) => error.includes('dynamic Storage bucket source is not explicitly classified')));
  assert.ok(result.errors.some((error) => error.includes('Storage API script is not explicitly classified')));
  assert.ok(result.errors.some((error) => error.includes('script accesses protected Storage bucket chat-media')));
  assert.ok(result.errors.some((error) => error.includes('scheduled protected-bucket route unknown-writer is not guarded')));
});
