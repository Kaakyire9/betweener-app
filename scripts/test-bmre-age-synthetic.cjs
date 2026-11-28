'use strict';

// Synthetic-only local interoperability exercise. This is not a backup or
// recovery implementation and must never be pointed at owner keys or media.
// The Node guard does not restrict network access of spawned native programs.
require('../test/offline-network-guard.cjs');

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const expectedVersion = 'v1.3.2';
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const [ageInput, ageDigest, keygenInput, keygenDigest] = process.argv.slice(2);
assert.equal(process.argv.length, 6, 'Provide age path, SHA-256, age-keygen path, and SHA-256.');

function verifiedExecutable(input, expectedDigest) {
  assert.ok(path.isAbsolute(input), 'Use an absolute executable path.');
  assert.match(expectedDigest, /^[a-f0-9]{64}$/, 'Use a lowercase SHA-256.');
  const resolved = fs.realpathSync(input);
  assert.ok(fs.statSync(resolved).isFile());
  assert.equal(sha256(fs.readFileSync(resolved)), expectedDigest, 'Executable digest mismatch.');
  return resolved;
}

const age = verifiedExecutable(ageInput, ageDigest);
const keygen = verifiedExecutable(keygenInput, keygenDigest);
function run(exe, args) {
  // EOF prevents password prompts; outputs may contain sensitive key details,
  // so they are never printed, including on error.
  const result = spawnSync(exe, args, { encoding: 'utf8', input: '', timeout: 10000, windowsHide: true });
  assert.ifError(result.error);
  assert.notEqual(result.status, null, 'Process did not exit normally.');
  return result;
}
function success(exe, args) {
  const result = run(exe, args);
  assert.equal(result.status, 0, 'Synthetic child process failed.');
  return result;
}
assert.equal(success(age, ['--version']).stdout.trim(), expectedVersion);
assert.equal(success(keygen, ['--version']).stdout.trim(), expectedVersion);

const tempRoot = fs.realpathSync(os.tmpdir());
const fixture = fs.mkdtempSync(path.join(tempRoot, 'bmre-age-synthetic-'));
const outputState = file => ({ exists: fs.existsSync(file), bytes: fs.existsSync(file) ? fs.statSync(file).size : 0 });
try {
  const source = path.join(fixture, 'synthetic.txt');
  const native = path.join(fixture, 'disposable.agekey');
  const wrong = path.join(fixture, 'disposable-wrong.agekey');
  const ssh = path.join(fixture, 'disposable-ssh');
  fs.writeFileSync(source, 'Synthetic test data only. No user media.\n', { flag: 'wx', mode: 0o600 });
  success(keygen, ['-o', native]);
  success(keygen, ['-o', wrong]);
  const recipient = success(keygen, ['-y', native]).stdout.trim();
  assert.match(recipient, /^age1[0-9a-z]+$/);
  const nativeCipher = path.join(fixture, 'native.age');
  const nativePlain = path.join(fixture, 'native.restored');
  success(age, ['-r', recipient, '-o', nativeCipher, source]);
  success(age, ['-d', '-i', native, '-o', nativePlain, nativeCipher]);
  assert.equal(sha256(fs.readFileSync(nativePlain)), sha256(fs.readFileSync(source)));

  const wrongOutput = path.join(fixture, 'wrong.restored');
  assert.notEqual(run(age, ['-d', '-i', wrong, '-o', wrongOutput, nativeCipher]).status, 0);
  const wrongOutputState = outputState(wrongOutput);
  const damagedBytes = fs.readFileSync(nativeCipher);
  damagedBytes[damagedBytes.length - 1] ^= 1;
  const damaged = path.join(fixture, 'damaged.age');
  fs.writeFileSync(damaged, damagedBytes, { flag: 'wx' });
  const damagedOutput = path.join(fixture, 'damaged.restored');
  assert.notEqual(run(age, ['-d', '-i', native, '-o', damagedOutput, damaged]).status, 0);
  const damagedOutputState = outputState(damagedOutput);

  // The -N empty argument is passed directly (without a shell); this key is
  // unencrypted and disposable, never an owner-controlled Bitwarden export.
  success('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', ssh]);
  const sshCipher = path.join(fixture, 'ssh.age');
  const sshPlain = path.join(fixture, 'ssh.restored');
  success(age, ['-R', `${ssh}.pub`, '-o', sshCipher, source]);
  success(age, ['-d', '-i', ssh, '-o', sshPlain, sshCipher]);
  assert.equal(sha256(fs.readFileSync(sshPlain)), sha256(fs.readFileSync(source)));
  console.log(JSON.stringify({ status: 'PASS', version: expectedVersion, syntheticOnly: true,
    nodeNetworkGuard: true, nativeNetworkGuard: false, disposableKeys: true,
    bitwardenKeyTested: false, independentOwnerRecovery: false,
    checks: ['native round trip', 'wrong key rejected', 'tamper rejected', 'OpenSSH Ed25519 round trip'],
    failedDecryptOutput: { wrongKey: wrongOutputState, tampering: damagedOutputState } }));
} finally {
  assert.equal(path.dirname(fixture), tempRoot);
  assert.match(path.basename(fixture), /^bmre-age-synthetic-/);
  fs.rmSync(fixture, { recursive: true, force: true });
}
