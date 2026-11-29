// Nonsecret, local-only evidence. The receipt does not certify a target server.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { verifyHistoryInventory } = require('./bmre-repo-history-inventory.cjs');

const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
function createReceipt(root, image, options = {}) {
  const expectedHistoryCount = options.historyCount ?? 294;
  if (!Number.isSafeInteger(expectedHistoryCount) || expectedHistoryCount < 1) {
    throw new Error('Invalid expected history count');
  }
  const expectedChainCount = options.chainCount ?? 25;
  if (!Number.isSafeInteger(expectedChainCount) || expectedChainCount < 1) {
    throw new Error('Invalid expected chain count');
  }
  const productionDependenciesRequired = options.productionDependencies === true;
  const inventoryVerifier = options.inventoryVerifier ?? verifyHistoryInventory;
  const requiredInputs = options.requiredInputs ?? [
    'supabase/migrations/20260713034644_remote_production_baseline.sql',
    'supabase/tests/fixtures/bmre_synthetic_dr2_normal_path.sql',
    'supabase/tests/fixtures/relationship_acceptance_legacy.sql',
    'supabase/tests/fixtures/chat_certification_legacy_m16.sql',
  ];
  if (!Array.isArray(requiredInputs) || requiredInputs.length === 0
      || requiredInputs.some((name) => typeof name !== 'string' || path.isAbsolute(name)
        || name.split(/[\\/]/).includes('..'))) {
    throw new Error('Invalid required receipt inputs');
  }
  const inputs = new Map();
  const record = {
    kind: 'network-isolated-synthetic-history-chat', version: 1, image,
    scope: 'local-research-not-staging-or-production',
    history: [], chain: [], inventory: null,
    assertions: { normalAndFencedPrivacy: false, syntheticCronJobsFenced: false, promotionAndHold: false },
    cutoverRequired: false, disposableCutover: null,
    networkMode: null, inputsUnchanged: false, containerRemoved: false,
    outcome: 'incomplete', stoppedAt: null, expectedHistoryCount, expectedChainCount,
  };
  function read(relative) {
    if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)
        || relative.split(/[\\/]/).includes('..')) throw new Error('Unsafe fixture input path');
    const canonical = relative.replaceAll('\\', '/');
    const bytes = fs.readFileSync(path.join(root, canonical));
    const digest = hash(bytes);
    if (inputs.has(canonical) && inputs.get(canonical) !== digest) throw new Error('Fixture input changed during run');
    inputs.set(canonical, digest);
    return bytes.toString('utf8');
  }
  function verifyInputs() {
    return [...inputs].every(([name, digest]) => hash(fs.readFileSync(path.join(root, name))) === digest);
  }
  function finish(directory) {
    try { record.inputsUnchanged = verifyInputs(); } catch { record.inputsUnchanged = false; }
    record.inputs = Object.fromEntries([...inputs].sort(([a], [b]) => a.localeCompare(b)));
    let inventoryValid = false;
    try { inventoryValid = inventoryVerifier(record.inventory); } catch { /* Fail closed. */ }
    const productionDependencies = productionDependenciesRequired
      ? record.productionChatDependencies : [];
    const applied = [...record.history, ...record.chain, ...(productionDependencies || [])];
    const appliedValid = new Set(applied.map((item) => item.name)).size === applied.length
      && applied.every((item) => /^[0-9]{14}_[a-z0-9_]+\.sql$/.test(item.name)
        && inputs.get(`supabase/migrations/${item.name}`) === item.sha256);
    const productionDependenciesValid = !productionDependenciesRequired
      || (Array.isArray(productionDependencies) && productionDependencies.length > 0);
    const allowedJobs = new Set(['chat-attachment-retention', 'moderation-evidence-retention',
      'push-notification-event-dispatch', 'push-notification-event-retention']);
    const jobs = record.syntheticCronJobs;
    const jobsValid = jobs && Array.isArray(jobs.before) && Array.isArray(jobs.after)
      && jobs.before.length === jobs.after.length && new Set(jobs.before.map((job) => job?.name)).size === jobs.before.length
      && jobs.before.every((job, index) => job && allowedJobs.has(job.name) && typeof job.active === 'boolean'
        && jobs.after[index] && jobs.after[index].name === job.name && jobs.after[index].active === false);
    const cutover = record.disposableCutover;
    const cutoverValid = record.cutoverRequired === false || Boolean(cutover
      && cutover.mode === 'network-isolated-source-graph-and-database-orchestration'
      && /^[0-9a-f]{64}$/.test(cutover.manifestSha256)
      && /^[0-9a-f]{64}$/.test(cutover.bootstrapSha256)
      && /^[0-9a-f]{64}$/.test(cutover.candidateSetSha256)
      && cutover.heldArtifactReadback === true && cutover.preMigrationRollback === true
      && cutover.artifactRollbackReadback === true && cutover.candidateArtifactReadback === true
      && Array.isArray(cutover.attachedMigrationIds) && cutover.attachedMigrationIds.length === 12
      && new Set(cutover.attachedMigrationIds).size === 12
      && Array.isArray(cutover.heldRoutes) && cutover.heldRoutes.length === 3
      && Array.isArray(cutover.candidateRoutes) && cutover.candidateRoutes.length === 14
      && cutover.drain?.blockedWithActiveOperations === true
      && cutover.drain?.activeSettled === true && cutover.drain?.uncertainReconciled === true
      && cutover.drain?.unexpiredGrantBlocked === true
      && cutover.drain?.legacyDrainAdvancedSynthetic === true && cutover.drain?.ready === true
      && cutover.reopened === true && cutover.reopenState?.held === false
      && cutover.reopenState?.revision === '2'
      && Array.isArray(cutover.limitations) && cutover.limitations.length >= 3);
    record.outcome = record.containerRemoved && record.networkMode === 'none' && record.inputsUnchanged
      && record.stoppedAt === null && record.history.length === expectedHistoryCount
      && record.chain.length === expectedChainCount
      && appliedValid && productionDependenciesValid && inventoryValid && jobsValid && cutoverValid
      && requiredInputs.every((name) => inputs.has(name))
      && record.assertions.normalAndFencedPrivacy && record.assertions.syntheticCronJobsFenced
      && record.assertions.promotionAndHold ? 'pass' : 'incomplete';
    const output = path.join(directory, 'receipt.json');
    fs.writeFileSync(output, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
    return output;
  }
  return { read, record, finish };
}

module.exports = { createReceipt };
