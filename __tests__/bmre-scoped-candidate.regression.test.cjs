const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { prepare, restricted } = require('../scripts/prepare-bmre-scoped-candidate.cjs');
const { verify } = require('../scripts/verify-bmre-scoped-candidate.cjs');
const { classifyDraftPath, requiredReviewPaths } = require('../scripts/lib/bmre-draft-scope.cjs');
const staging = {
  APP_VARIANT: 'staging', EXPO_PUBLIC_ENVIRONMENT: 'development', EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: 'false',
  EXPO_PUBLIC_LIVE_PRODUCT_ENABLED: 'false', EXPO_PUBLIC_CONNECT_NATIVE_INCOMING: 'false',
  EXPO_PUBLIC_ENABLE_INTERNAL_TOOLS: 'false', EXPO_PUBLIC_SUPABASE_URL: 'https://xsgzxadwuxuziubglvps.supabase.co',
  EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP: 'false',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'fixture-public-key',
};

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bmre-candidate-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Local Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(root, 'nested'));
  fs.writeFileSync(path.join(root, 'selected.js'), 'baseline selected\n');
  fs.writeFileSync(path.join(root, 'unselected.js'), 'baseline unselected\n');
  fs.writeFileSync(path.join(root, 'delete.js'), 'baseline delete\n');
  fs.writeFileSync(path.join(root, 'nested', '.env.example'), 'not copied\n');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  fs.writeFileSync(path.join(root, 'selected.js'), 'reviewed change\n');
  fs.writeFileSync(path.join(root, 'unselected.js'), 'unrelated change\n');
  fs.writeFileSync(path.join(root, 'new.js'), 'reviewed new file\n');
  fs.writeFileSync(path.join(root, 'ignored.js'), 'unrelated new file\n');
  fs.unlinkSync(path.join(root, 'delete.js'));
  fs.writeFileSync(path.join(root, '.gitignore'), '.tmp/\n');
  const plan = {
    schema: 'bmre-scoped-overlay-v1', reviewStatus: 'reviewed-for-local-rehearsal', baseHead: git('rev-parse', 'HEAD'),
    overlay: [
      { path: 'selected.js', status: ' M', sha256: hash('reviewed change\n') },
      { path: 'new.js', status: '??', sha256: hash('reviewed new file\n') },
      { path: 'delete.js', status: ' D', sha256: null },
    ],
  };
  return { root, plan };
}
const bytes = (plan) => Buffer.from(JSON.stringify(plan));

test('exploratory draft cannot be accepted by the release verifier', (t) => {
  const { root, plan } = fixture(t);
  plan.reviewStatus = 'draft-unreviewed';
  assert.throws(() => prepare(root, bytes(plan)), /candidate plan/);
  const result = prepare(root, bytes(plan), { exploratory: true });
  assert.equal(result.status, 'EXPLORATORY_UNREVIEWED_NOT_FOR_RELEASE');
  assert.throws(() => verify(root, result.output, result.manifestSha256, staging), /Invalid candidate manifest/);
});

test('candidate includes only pinned overlay and omits restricted tracked files', (t) => {
  const { root, plan } = fixture(t);
  const result = prepare(root, bytes(plan));
  const manifest = JSON.parse(fs.readFileSync(path.join(result.output, 'candidate-manifest.json'), 'utf8'));
  assert.equal(fs.readFileSync(path.join(result.source, 'selected.js'), 'utf8'), 'reviewed change\n');
  assert.equal(fs.readFileSync(path.join(result.source, 'unselected.js'), 'utf8'), 'baseline unselected\n');
  assert.equal(fs.readFileSync(path.join(result.source, 'new.js'), 'utf8'), 'reviewed new file\n');
  assert.equal(fs.existsSync(path.join(result.source, 'ignored.js')), false);
  assert.equal(fs.existsSync(path.join(result.source, 'delete.js')), false);
  assert.equal(fs.existsSync(path.join(result.source, 'nested', '.env.example')), false);
  assert.ok(manifest.unselectedChanges.some((entry) => entry.path === 'unselected.js'));
  assert.ok(manifest.unselectedChanges.some((entry) => entry.path === 'ignored.js'));
  assert.deepEqual(manifest.omittedTrackedPaths, ['nested/.env.example']);
  assert.equal(manifest.status, 'LOCAL_ONLY_NOT_RELEASE_QUALIFIED');
  assert.equal(verify(root, result.output, result.manifestSha256, staging).verified, true);
  assert.throws(() => verify(root, result.output, result.manifestSha256, { ...staging, EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED: 'true' }), /gates/);
  assert.throws(() => verify(root, result.output, result.manifestSha256, { ...staging, EXPO_PUBLIC_LIVE_PRODUCT_ENABLED: undefined }), /gates/);
  assert.throws(() => verify(root, result.output, result.manifestSha256, { ...staging, EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP: 'true' }), /gates/);
  assert.throws(() => verify(root, result.output, result.manifestSha256, { ...staging, EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP: undefined }), /gates/);
  assert.throws(() => verify(root, result.output, result.manifestSha256, { ...staging, EXPO_PUBLIC_SUPABASE_URL: 'https://example.com' }), /identity/);
  fs.writeFileSync(path.join(result.source, 'selected.js'), 'tampered');
  assert.throws(() => verify(root, result.output, result.manifestSha256, staging), /differs/);
  assert.throws(() => verify(root, result.output, '0'.repeat(64), staging), /manifest hash mismatch/);
});

test('rejects known credential content even in an otherwise allowed selected file', (t) => {
  const { root, plan } = fixture(t);
  const credential = ['-----BEGIN ', 'PRIVATE KEY-----'].join('');
  fs.writeFileSync(path.join(root, 'new.js'), credential);
  plan.overlay[1].sha256 = hash(credential);
  assert.throws(() => prepare(root, bytes(plan)), /credential-content/);
});

test('refuses content or status drift instead of silently updating the plan', (t) => {
  const { root, plan } = fixture(t);
  fs.writeFileSync(path.join(root, 'selected.js'), 'different change with same git status\n');
  assert.throws(() => prepare(root, bytes(plan)), /content changed/);
  fs.writeFileSync(path.join(root, 'selected.js'), 'reviewed change\n');
  plan.overlay[0].status = '??';
  assert.throws(() => prepare(root, bytes(plan)), /status changed/);
});

test('rejects restricted, traversal, duplicate and empty selections', (t) => {
  const { root, plan } = fixture(t);
  assert.equal(restricted('a/.env.test'), true);
  assert.equal(restricted('a/private.p12'), true);
  assert.equal(restricted('a/service-account.prod.json'), true);
  assert.throws(() => prepare(root, bytes({ ...plan, overlay: [] })), /empty candidate plan/);
  assert.throws(() => prepare(root, bytes({ ...plan, reviewStatus: 'draft-unreviewed' })), /candidate plan/);
  assert.throws(() => prepare(root, bytes({ ...plan, overlay: [{ path: '../outside', status: '??' }] })), /relative/);
  assert.throws(() => prepare(root, bytes({ ...plan, overlay: [{ path: 'selected.js:stream', status: '??' }] })), /relative/);
  assert.throws(() => prepare(root, bytes({ ...plan, overlay: [{ path: '.env.local', status: '??' }] })), /Restricted/);
  assert.throws(() => prepare(root, bytes({ ...plan, overlay: [...plan.overlay, plan.overlay[0]] })), /Duplicate/);
});

test('draft flags cross-feature dependencies while leaving unrelated feature changes for review', () => {
  for (const file of requiredReviewPaths) {
    assert.deepEqual(classifyDraftPath(file, false), { include: true, reason: 'explicit dependency requiring review' }, file);
  }
  assert.equal(classifyDraftPath('features/connect/voice/voice-controller.ts', true).include, false);
  assert.equal(classifyDraftPath('supabase/functions/_shared/chat-recovery-route-gate.ts', false).include, true);
  assert.equal(classifyDraftPath('credentials.json', true).include, false);
});
