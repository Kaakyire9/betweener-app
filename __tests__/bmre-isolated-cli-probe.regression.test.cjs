const { test } = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../scripts/test-bmre-isolated-cli-start.cjs');

test('probe reports only allowed progress categories from either stream', async () => {
  const result = await run(process.execPath, ['-e', 'console.log("Pulling image confidential-value"); console.error("starting database secret-value")']);
  assert.equal(result.ok, true);
  assert.deepEqual(result.phases.sort(), ['database initialization', 'image download or extraction']);
  assert.equal(result.output, '');
});

test('probe waits for timed-out child to close before resolving', async () => {
  const result = await run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], 1000);
  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.equal(result.terminationUnconfirmed, false);
});
