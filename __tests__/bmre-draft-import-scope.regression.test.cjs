const { test } = require('node:test');
const assert = require('node:assert/strict');
const { auditImports } = require('../scripts/lib/bmre-import-scope-audit.cjs');
const { classifyDraftPath } = require('../scripts/lib/bmre-draft-scope.cjs');

test('keeps the unwired view-once departure model and its test out together', () => {
  for (const name of ['__tests__/chat-view-once-departure-evidence-model.test.cjs',
    'scripts/lib/chat-view-once-departure-evidence-model.cjs']) {
    const result = classifyDraftPath(name, true);
    assert.equal(result.include, false);
    assert.match(result.reason, /exclude model and test together/);
  }
});

test('keeps the historical staging execution helper and test out together', () => {
  for (const name of ['__tests__/chat-stage-migration-units.test.cjs', 'scripts/lib/chat-stage-migration-units.cjs']) {
    const result = classifyDraftPath(name, true);
    assert.equal(result.include, false);
    assert.match(result.reason, /old omitted approval manifest/);
  }
});

test('excludes the nonportable archived rehearsal cluster together', () => {
  for (const name of [
    'scripts/test-chat-authorized-recovery-local.cjs', 'scripts/test-chat-bmre-dr2-chain-local.cjs',
    'scripts/test-chat-dr1-server-local.cjs', 'scripts/test-chat-dr2-activation-local.cjs',
    'scripts/test-chat-legacy-summary-dr2-local.cjs', 'scripts/test-chat-maintenance-hold-local.cjs',
    'scripts/test-chat-mobile-live-recovery-local.cjs', 'scripts/test-chat-mutation-restore-local.cjs',
    'scripts/test-chat-read-preference-dr2-local.cjs', 'scripts/lib/chat-dr1-media-fixture.cjs',
    'scripts/lib/chat-dr2-renewal-fixture.cjs', 'scripts/lib/chat-dr2-transport-fixture.cjs',
    'scripts/lib/chat-dr2a-privileged-fixture.cjs',
  ]) {
    const result = classifyDraftPath(name, true);
    assert.equal(result.include, false, name);
    assert.match(result.reason, /archive-based rehearsal cluster/);
  }
});

test('excludes the fixed-database push experiment and its SQL together', () => {
  for (const name of ['scripts/test-push-coexistence-local.cjs', 'supabase/tests/push_coexistence_writer_experiment.sql']) {
    const result = classifyDraftPath(name, true);
    assert.equal(result.include, false, name);
    assert.match(result.reason, /fixed external local database/);
  }
});

test('excludes historical source-reference tests that require parent Git history', () => {
  for (const name of ['__tests__/chat-legacy-staged-media-rollback.regression.test.cjs',
    '__tests__/chat-legacy-media-reservation-rollback.regression.test.cjs', '__tests__/chat-store-reference-contract.regression.test.cjs']) {
    const result = classifyDraftPath(name, true);
    assert.equal(result.include, false, name);
    assert.match(result.reason, /requires parent Git history/);
  }
});

test('includes the historical DR2 negative control required by selected tests', () => {
  const result = classifyDraftPath('scripts/lib/bmre-dr2-unsafe-receipt-move.cjs', false);
  assert.equal(result.include, true);
  assert.match(result.reason, /explicit dependency requiring review/);
});

test('flags local DR2 rehearsal tools for explicit candidate review', () => {
  for (const name of ['scripts/test-bmre-managed-privilege-local.cjs',
    'scripts/test-bmre-repo-baseline-feasibility.cjs', 'scripts/test-bmre-repaired-staging-baseline-local.cjs',
    'scripts/lib/bmre-synthetic-dr2-provenance.cjs',
    'scripts/lib/bmre-synthetic-dr2-promotion.cjs',
    'scripts/lib/bmre-repo-history-inventory.cjs', 'scripts/lib/bmre-repo-history-receipt.cjs',
    '__tests__/bmre-repo-history-inventory.regression.test.cjs', '__tests__/bmre-repo-history-receipt.regression.test.cjs',
    'supabase/tests/fixtures/bmre_synthetic_dr2_normal_path.sql']) {
    assert.equal(classifyDraftPath(name, false).include, true);
  }
});

test('flags shared session and snapshot changes for explicit candidate review', () => {
  for (const name of ['lib/auth-context.tsx', 'lib/auth/native-session-owner.ts', 'lib/offline/circles-store.ts',
    'app/(tabs)/explore.tsx', 'lib/circles/use-circle-gists.ts', 'lib/circles/use-circle-load-fence.ts',
    'features/relationship-gists/data/relationship-gist-catalog.ts',
    '__tests__/relationship-gist-content-cache.interaction.test.ts', '__tests__/circle-gist-loader-fence.regression.test.cjs',
    '__tests__/CircleLoadFence.interaction.test.tsx', '__tests__/CircleGistPublication.interaction.test.tsx',
    '__tests__/ExploreRecovery.interaction.test.tsx',
    '__tests__/auth-snapshot-owner-isolation.regression.test.cjs', '__tests__/auth-stale-session-reads.regression.test.cjs',
    '__tests__/circles-hub-snapshot-retirement.regression.test.cjs']) {
    const result = classifyDraftPath(name, false);
    assert.equal(result.include, true);
    assert.match(result.reason, /explicit dependency requiring review/);
  }
});

test('includes the local review tools, fixture and their dependency tests for explicit review', () => {
  for (const name of ['scripts/draft-bmre-scoped-plan.cjs', 'scripts/lib/bmre-prior-overlay.cjs',
    'scripts/fixtures/bmre-prior-overlay-20261125.json', 'scripts/prepare-bmre-scoped-candidate.cjs',
    'scripts/verify-bmre-scoped-candidate.cjs', 'scripts/lib/bmre-draft-scope.cjs',
    'scripts/lib/bmre-import-scope-audit.cjs', 'scripts/audit-bmre-draft-imports.cjs',
    'scripts/bmre-dependency-inventory.cjs', 'scripts/lib/bmre-dependency-inventory.cjs',
    'scripts/test-bmre-target-executor-probe-local.cjs',
    '__tests__/bmre-target-executor-probe.regression.test.cjs',
    'docs/releases/bmre-2-0-staging-apply-manifest-20261127.json',
    'scripts/verify-bmre-staging-apply-manifest.cjs',
    '__tests__/bmre-staging-apply-manifest.regression.test.cjs',
    'docs/releases/bmre-2-0-production-apply-manifest-20261128.json',
    'scripts/verify-bmre-production-apply-manifest.cjs',
    '__tests__/bmre-prior-overlay.regression.test.cjs', '__tests__/bmre-dependency-inventory.regression.test.cjs',
    '__tests__/bmre-scoped-candidate.regression.test.cjs', '__tests__/bmre-draft-import-scope.regression.test.cjs']) {
    assert.equal(classifyDraftPath(name, false).include, true, name);
  }
});

test('flags the cross-feature Chat receipt preview test for review', () => {
  assert.equal(classifyDraftPath('__tests__/connect-journal-preview.interaction.test.tsx', false).include, true);
});

test('flags the scoped Chat transport fence and regression for review', () => {
  for (const name of ['lib/chat/outbox/chat-outbox-dispatch.ts', 'components/ChatRealtimeHydrator.tsx',
    '__tests__/chat-public-read-transport-scope.regression.test.cjs']) {
    const result = classifyDraftPath(name, false);
    assert.equal(result.include, true, name);
    assert.match(result.reason, /explicit dependency requiring review/);
  }
});

test('flags the shared offline queue account-switch regression for review', () => {
  const result = classifyDraftPath('__tests__/offline-mutation-account-switch.regression.test.cjs', false);
  assert.equal(result.include, true);
  assert.match(result.reason, /explicit dependency requiring review/);
});

test('finds excluded dirty dependencies and missing untracked dependencies without treating packages as local', () => {
  const sources = new Map([['app/start.ts', `import '@/lib/changed'; export { a } from '../lib/new'; const b = require('some-package'); import('../lib/deleted');`]]);
  const result = auditImports({ selectedSources: [...sources.keys()],
    selected: [{ path: 'app/start.ts', status: ' M' }, { path: 'lib/deleted.ts', status: ' D' }],
    excluded: [{ path: 'lib/changed.ts', status: ' M' }, { path: 'lib/new.ts', status: '??' }],
    tracked: new Set(['app/start.ts', 'lib/changed.ts', 'lib/deleted.ts']), read: (name) => sources.get(name) });
  assert.deepEqual(result, [
    { file: 'app/start.ts', specifier: '@/lib/changed', resolved: 'lib/changed.ts', omittedOptions: ['lib/changed.ts'] },
    { file: 'app/start.ts', specifier: '../lib/new', resolved: null, omittedOptions: ['lib/new.ts'] },
    { file: 'app/start.ts', specifier: '../lib/deleted', resolved: null, omittedOptions: [] },
  ]);
});

test('recognizes selected untracked modules and ignores computed dynamic imports', () => {
  const source = "import('./chosen'); import('./' + name);";
  assert.deepEqual(auditImports({ selectedSources: ['lib/source.ts'], selected: [{ path: 'lib/chosen.ts', status: '??' }],
    excluded: [], tracked: new Set(), read: () => source }), []);
});

test('flags omitted platform-specific modules even if the generic import exists', () => {
  const result = auditImports({ selectedSources: ['app/start.ts'], selected: [{ path: 'app/start.ts', status: ' M' }],
    excluded: [{ path: 'lib/chat.android.ts', status: ' M' }, { path: 'lib/chat/index.ios.tsx', status: '??' }],
    tracked: new Set(['app/start.ts', 'lib/chat.ts', 'lib/chat.android.ts']),
    read: () => "import '@/lib/chat';" });
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].omittedOptions, ['lib/chat.android.ts', 'lib/chat/index.ios.tsx']);
});

test('selected tests expose missing direct and recursive helper imports without looping on cycles', () => {
  const sources = new Map([
    ['__tests__/candidate.test.cjs', "require('../scripts/lib/helper.cjs'); require('../scripts/lib/omitted.cjs');"],
    ['scripts/lib/helper.cjs', "require('./child.cjs'); require('./helper.cjs');"],
    ['scripts/lib/child.cjs', "require('./missing.cjs');"],
  ]);
  const scanned = [];
  const result = auditImports({ selectedSources: ['__tests__/candidate.test.cjs'],
    selected: [{ path: '__tests__/candidate.test.cjs', status: '??' }, { path: 'scripts/lib/helper.cjs', status: '??' }],
    excluded: [{ path: 'scripts/lib/omitted.cjs', status: '??' }],
    tracked: new Set(['scripts/lib/child.cjs']), read: (file) => sources.get(file),
    follow: (_from, target) => /^(?:__tests__|scripts)\//.test(target), onScanned: (file) => scanned.push(file) });
  assert.deepEqual(result, [
    { file: '__tests__/candidate.test.cjs', specifier: '../scripts/lib/omitted.cjs', resolved: null, omittedOptions: ['scripts/lib/omitted.cjs'] },
    { file: 'scripts/lib/child.cjs', specifier: './missing.cjs', resolved: null, omittedOptions: [] },
  ]);
  assert.deepEqual(scanned, ['__tests__/candidate.test.cjs', 'scripts/lib/helper.cjs', 'scripts/lib/child.cjs']);
});
