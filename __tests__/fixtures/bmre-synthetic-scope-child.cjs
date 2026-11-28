'use strict';
let input = '';
process.stdin.on('data', data => { input += data.toString(); });
process.stdin.on('end', () => {
  if (process.env.BMRE_TEST_ISSUER_SECRET || process.argv.join(' ').includes('fixture-bearer')) process.exit(2);
  if (input === 'fixture-bearer') {
    process.stdout.write(JSON.stringify({ ok: true, synthetic: true, missingTokenDenied: true, otherObjectDenied: true }));
    return;
  }
  // Deliberately emulate an unsafe worker so the parent must redact output.
  process.stderr.write(input);
  process.stdout.write(JSON.stringify({ ok: true, synthetic: true, missingTokenDenied: true, otherObjectDenied: true, extra: input }));
});
