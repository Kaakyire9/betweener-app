const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { assertLinkedPackage, checkCandidate } = require('../scripts/start-staging-120-candidate.cjs');

const root = path.resolve(__dirname, '..');
const candidate = '.tmp/release-120-isolated-2026-11-25T13-46-04-060Z-a706fc98';

test('rejects an arbitrary workspace or outside path', () => {
  for (const name of ['.', '.tmp', '..', '.tmp/not-the-approved-candidate']) {
    assert.throws(() => checkCandidate(name), /approved isolated/);
  }
});

test('detects changed or additional linked package source files', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'betweener-package-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const name of ['frozen', 'linked']) {
    fs.mkdirSync(path.join(temp, name, 'src'), { recursive: true });
    fs.writeFileSync(path.join(temp, name, 'package.json'), '{}');
    fs.writeFileSync(path.join(temp, name, 'src', 'index.ts'), 'export {};');
  }
  const frozen = path.join(temp, 'frozen'), linked = path.join(temp, 'linked');
  assert.doesNotThrow(() => assertLinkedPackage(frozen, linked));
  fs.writeFileSync(path.join(linked, 'src', 'index.ts'), 'changed');
  assert.throws(() => assertLinkedPackage(frozen, linked), /differs/);
  fs.writeFileSync(path.join(linked, 'src', 'index.ts'), 'export {};');
  fs.writeFileSync(path.join(linked, 'src', 'extra.ts'), 'extra');
  assert.throws(() => assertLinkedPackage(frozen, linked), /source files differ/);
  fs.rmSync(path.join(linked, 'src'), { recursive: true });
  fs.symlinkSync(path.join(frozen, 'src'), path.join(linked, 'src'), 'junction');
  assert.throws(() => assertLinkedPackage(frozen, linked), /real directory/);
});

test('checks the approved candidate and passes staging environment to its launcher', () => {
  const secret = 'example-public-test-key';
  const result = spawnSync(process.execPath, ['scripts/start-staging-120-candidate.cjs', candidate, '--check'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, EXPO_NO_DOTENV: '1',
      EXPO_PUBLIC_SUPABASE_URL: 'https://xsgzxadwuxuziubglvps.supabase.co', EXPO_PUBLIC_SUPABASE_ANON_KEY: secret },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Candidate source and linked app package verified/);
  assert.match(result.stdout, /Metro configuration is valid/);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(secret));
});

test('candidate launcher refuses a production backend before starting Metro', () => {
  const result = spawnSync(process.execPath, ['scripts/start-staging-120-candidate.cjs', candidate, '--check'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, EXPO_NO_DOTENV: '1',
      EXPO_PUBLIC_SUPABASE_URL: 'https://jbyblhithbqwojhwlenv.supabase.co', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'test' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Metro was not started/);
});
