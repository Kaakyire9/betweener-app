'use strict';

// Read one synthetic bearer from standard input; never print it or its bytes.
const { readStdin } = require('./verify-bmre-staging-synthetic-read.cjs');
const { verifySyntheticCapabilityScope } = require('./lib/bmre-synthetic-capability-scope.cjs');

(async () => {
  if (process.argv.length !== 2 || process.stdin.isTTY) return { ok: false, reason: 'invalid_request' };
  return verifySyntheticCapabilityScope(await readStdin());
})().catch(() => ({ ok: false, reason: 'check_failed' })).then(result => {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.ok) process.exitCode = 1;
});
