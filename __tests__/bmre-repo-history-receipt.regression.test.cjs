const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createReceipt } = require('../scripts/lib/bmre-repo-history-receipt.cjs');
const { EXPECTED } = require('../scripts/lib/bmre-repo-history-inventory.cjs');

function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bmre-receipt-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const receipt = createReceipt(root, `sha256:${'a'.repeat(64)}`, options);
  const add = (name) => {
    const filename = path.join(root, name);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, name);
    receipt.read(name);
    const hash = require('node:crypto').createHash('sha256').update(name).digest('hex');
    return { name: path.basename(name), sha256: hash };
  };
  for (const name of ['supabase/migrations/20260713034644_remote_production_baseline.sql',
    'supabase/tests/fixtures/bmre_synthetic_dr2_normal_path.sql',
    'supabase/tests/fixtures/relationship_acceptance_legacy.sql',
    'supabase/tests/fixtures/chat_certification_legacy_m16.sql']) add(name);
  for (let i = 0; i < 319; i += 1) {
    const name = `${String(i).padStart(14, '0')}_synthetic.sql`;
    const item = add(`supabase/migrations/${name}`);
    (i < 294 ? receipt.record.history : receipt.record.chain).push(item);
  }
  Object.assign(receipt.record, { networkMode: 'none', containerRemoved: true,
    inventory: { tables: Object.entries(EXPECTED).map(([table, count]) => ({ table, count })),
      socketOnly: true, cronDisabled: true, syntheticUsersOnly: true, nullPushSecret: true },
    syntheticCronJobs: { before: [{ name: 'moderation-evidence-retention', active: true }],
      after: [{ name: 'moderation-evidence-retention', active: false }] },
    assertions: { normalAndFencedPrivacy: true, syntheticCronJobsFenced: true, promotionAndHold: true } });
  return { root, receipt };
}

test('receipt requires all evidence and refuses overwrite', (t) => {
  const { root, receipt } = setup(t);
  const output = receipt.finish(root);
  const result = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.equal(result.outcome, 'pass');
  assert.equal(result.history.length, 294);
  assert.equal(result.chain.length, 25);
  assert.equal(result.scope, 'local-research-not-staging-or-production');
  assert.throws(() => receipt.finish(root), /EEXIST/);
});

test('modified input and missing cleanup cannot produce a passing receipt', (t) => {
  const { root, receipt } = setup(t);
  fs.writeFileSync(path.join(root, 'supabase/tests/fixtures/bmre_synthetic_dr2_normal_path.sql'), 'changed');
  receipt.record.containerRemoved = false;
  receipt.finish(root);
  assert.equal(receipt.record.inputsUnchanged, false);
  assert.equal(receipt.record.outcome, 'incomplete');
});

test('supports a distinct production history count with pinned dependencies', (t) => {
  const { root, receipt } = setup(t, {
    historyCount: 193,
    chainCount: 23,
    productionDependencies: true,
    inventoryVerifier: () => true,
  });
  receipt.record.history.splice(193);
  receipt.record.chain.splice(23);
  const dependency = '20260915125000_synthetic_dependency.sql';
  const filename = path.join(root, 'supabase/migrations', dependency);
  fs.writeFileSync(filename, dependency);
  const sha256 = require('node:crypto').createHash('sha256').update(dependency).digest('hex');
  receipt.read(`supabase/migrations/${dependency}`);
  receipt.record.productionChatDependencies = [{ name: dependency, sha256 }];
  receipt.finish(root);
  assert.equal(receipt.record.expectedHistoryCount, 193);
  assert.equal(receipt.record.expectedChainCount, 23);
  assert.equal(receipt.record.outcome, 'pass');
});

test('rejects duplicate migrations, invalid isolation and unsafe input paths', (t) => {
  const { root, receipt } = setup(t);
  receipt.record.chain[0] = receipt.record.history[0];
  receipt.record.inventory.cronDisabled = false;
  assert.throws(() => receipt.read('../outside'));
  receipt.finish(root);
  assert.equal(receipt.record.outcome, 'incomplete');
});

test('cutover receipts require rollback, attachment, artifact and ready-drain evidence', async (t) => {
  await t.test('rejects an incomplete cutover', (t) => {
    const { root, receipt } = setup(t);
    receipt.record.cutoverRequired = true;
    const directory = fs.mkdtempSync(path.join(root, 'receipt-'));
    receipt.finish(directory);
    assert.equal(receipt.record.outcome, 'incomplete');
  });
  await t.test('accepts a complete synthetic cutover evidence shape', (t) => {
    const { root, receipt } = setup(t);
    receipt.record.cutoverRequired = true;
    receipt.record.disposableCutover = {
      mode: 'network-isolated-source-graph-and-database-orchestration',
      manifestSha256: 'a'.repeat(64), bootstrapSha256: 'b'.repeat(64), candidateSetSha256: 'c'.repeat(64),
      heldArtifactReadback: true, preMigrationRollback: true, artifactRollbackReadback: true,
      candidateArtifactReadback: true,
      attachedMigrationIds: Array.from({ length: 12 }, (_, index) => String(20261121090000 + index)),
      heldRoutes: Array.from({ length: 3 }, (_, index) => ({ route: `held-${index}` })),
      candidateRoutes: Array.from({ length: 14 }, (_, index) => ({ route: `candidate-${index}` })),
      drain: { blockedWithActiveOperations: true, activeSettled: true, uncertainReconciled: true,
        unexpiredGrantBlocked: true, legacyDrainAdvancedSynthetic: true, ready: true },
      reopened: true, reopenState: { held: false, revision: '2' },
      limitations: ['source graph only', 'synthetic time', 'no external workers'],
    };
    const directory = fs.mkdtempSync(path.join(root, 'receipt-'));
    receipt.finish(directory);
    assert.equal(receipt.record.outcome, 'pass');
  });
});
