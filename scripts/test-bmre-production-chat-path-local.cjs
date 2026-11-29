/* global __dirname */
// Replays the checked-in repository history only through the current production
// ledger tip, then applies the explicit Chat-only dependency and remaining chain.
// Synthetic data only; no hosted database or user row is copied.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const harness = path.join(__dirname, 'test-bmre-repo-baseline-feasibility.cjs');
let source = fs.readFileSync(harness, 'utf8');

const standardReceipt = "createReceipt(root, image)";
const productionReceipt = `createReceipt(root, image, {
  historyCount: 193,
  chainCount: 23,
  productionDependencies: true,
  inventoryVerifier: require('./lib/bmre-production-history-inventory.cjs').verifyProductionHistoryInventory,
  requiredInputs: [
    'supabase/migrations/20260713034644_remote_production_baseline.sql',
    'supabase/migrations/20261128143303_phone_verifications_production_containment.sql',
    'supabase/migrations/20261128163356_phone_verification_trigger_function_containment.sql',
    'supabase/migrations/20261128171725_chat_summary_writer_production_containment.sql',
    'supabase/migrations/20261128174125_internal_privileged_mutators_production_containment.sql',
    'supabase/migrations/20261128183724_profile_visibility_trigger_function_production_containment.sql',
    'supabase/migrations/20261128174925_decrement_superlike_production_containment.sql',
    'supabase/migrations/20261128173114_circle_images_production_containment.sql',
    'supabase/tests/fixtures/bmre_synthetic_dr2_normal_path.sql',
    'supabase/tests/fixtures/chat_certification_legacy_m16.sql',
  ],
})`;
if (source.split(standardReceipt).length !== 2) throw new Error('Synthetic receipt construction changed');
source = source.replace(standardReceipt, productionReceipt);

const oldRange = "&& name < '20261119120000_chat_conversation_authority.sql').sort();";
const productionRange = `&& (
        name <= '20260914127000_push_notification_expiry_lifecycle.sql'
        || name === '20260917150000_align_vibes_reads_with_romantic_eligibility.sql'
        // Production recorded the equivalent Live gate under hosted version
        // 20261027104225; this is the checked-in source mapped to that state.
        || name === '20261027102730_live_product_release_gate.sql'
      )).sort();`;
if (source.split(oldRange).length !== 2) throw new Error('Synthetic history range changed');
source = source.replace(oldRange, productionRange);

const historyLoop = '      for (const name of files) {';
const productionHistoryLoop = `
      if (files.length !== 193) {
        throw new Error(\`Expected 193 post-baseline production migrations, found \${files.length}\`);
      }
${historyLoop}`;
if (source.split(historyLoop).length !== 2) throw new Error('Synthetic history loop changed');
source = source.replace(historyLoop, productionHistoryLoop);

const strictInventory = "require('./lib/bmre-repo-history-inventory.cjs').verifyHistoryInventory(inventory);";
const productionInventory = `
        require('./lib/bmre-production-history-inventory.cjs').verifyProductionHistoryInventory(inventory);
        receipt.record.scope = 'local-synthetic-production-ledger-model-not-hosted';`;
if (source.split(strictInventory).length !== 2) throw new Error('Synthetic inventory boundary changed');
source = source.replace(strictInventory, productionInventory);

const chainMarker = '        const chain = [';
const productionDependency = `
        const productionContainmentLedgerNames = [
          '20261128143303_phone_verifications_production_containment.sql',
          '20261128163356_phone_verification_trigger_function_containment.sql',
          '20261128171725_chat_summary_writer_production_containment.sql',
          '20261128174125_internal_privileged_mutators_production_containment.sql',
          '20261128183724_profile_visibility_trigger_function_production_containment.sql',
          '20261128174925_decrement_superlike_production_containment.sql',
          '20261128173114_circle_images_production_containment.sql',
        ];
        receipt.record.productionContainmentLedger = productionContainmentLedgerNames.map((name) => {
          const sql = read(\`supabase/migrations/\${name}\`);
          return { name, sha256: createHash('sha256').update(sql).digest('hex') };
        });
        // Only this containment intersects the Chat package. The other six
        // pin exact hosted definitions absent from this mapped history.
        step = '20261128171725_chat_summary_writer_production_containment.sql';
        const productionChatContainment = read(
          'supabase/migrations/20261128171725_chat_summary_writer_production_containment.sql',
        );
        command(args, { input: productionChatContainment, timeout: SQL_TIMEOUT_MS });
        receipt.record.productionContainmentReplayed = [{
          name: '20261128171725_chat_summary_writer_production_containment.sql',
          sha256: createHash('sha256').update(productionChatContainment).digest('hex'),
        }];
        receipt.record.productionContainmentReplayLimitations = [
          'Six non-Chat containment migrations are ledger-pinned but not replayed because their fail-closed definition guards require the exact hosted catalog.',
          'Current hosted postconditions for all seven containment migrations require separate read-only catalog verification.',
        ];
        step = '20260915125000_moderation_evidence_retention_worker.sql';
        const productionRetentionDependency = read('supabase/migrations/20260915125000_moderation_evidence_retention_worker.sql');
        command([...args, '--single-transaction'], { input: productionRetentionDependency, timeout: SQL_TIMEOUT_MS });
        step = '20260915133000_child_safety_evidence_hold.sql';
        const productionChildSafetyDependency = read('supabase/migrations/20260915133000_child_safety_evidence_hold.sql');
        command([...args, '--single-transaction'], { input: productionChildSafetyDependency, timeout: SQL_TIMEOUT_MS });
        step = '20260915134000_child_safety_retention_exclusion.sql';
        const productionChildSafetyRetentionDependency = read('supabase/migrations/20260915134000_child_safety_retention_exclusion.sql');
        command([...args, '--single-transaction'], { input: productionChildSafetyRetentionDependency, timeout: SQL_TIMEOUT_MS });
        step = '20261128150528_chat_staging_storage_boundary_production.sql';
        const productionStorageBoundary = read('supabase/migrations/20261128150528_chat_staging_storage_boundary_production.sql');
        command(args, { input: productionStorageBoundary, timeout: SQL_TIMEOUT_MS });
        step = '20260921120000_chat_image_moderation_receipts.sql';
        const productionModerationReceipts = read('supabase/migrations/20260921120000_chat_image_moderation_receipts.sql');
        command([...args, '--single-transaction'], { input: productionModerationReceipts, timeout: SQL_TIMEOUT_MS });
        step = '20260921121000_content_safety_weighted_enforcement.sql';
        const productionWeightedSafetyDependency = read('supabase/migrations/20260921121000_content_safety_weighted_enforcement.sql');
        command([...args, '--single-transaction'], { input: productionWeightedSafetyDependency, timeout: SQL_TIMEOUT_MS });
        step = '20260921123000_chat_media_publication_provenance.sql';
        const productionMediaDependency = read('supabase/migrations/20260921123000_chat_media_publication_provenance.sql');
        command([...args, '--single-transaction'], { input: productionMediaDependency, timeout: SQL_TIMEOUT_MS });
        const productionExpressionDependencyNames = [
          '20260923220000_chat_expression_media_presentation.sql',
          '20260924100000_chat_expression_semantic_previews.sql',
          '20260924230000_giphy_provider_reference_messages.sql',
          '20260925090000_provider_expression_fast_path.sql',
          '20260926110000_user_scoped_chat_broadcast.sql',
        ];
        const productionExpressionDependencies = productionExpressionDependencyNames.map((name) => {
          step = name;
          const sql = read(\`supabase/migrations/\${name}\`);
          command([...args, '--single-transaction'], { input: sql, timeout: SQL_TIMEOUT_MS });
          return { name, sha256: createHash('sha256').update(sql).digest('hex') };
        });
        step = 'synthetic production Chat relationship seed';
        const productionChatSeed = read('supabase/tests/fixtures/chat_certification_legacy_m16.sql');
        command([...args, '--single-transaction'], { input: productionChatSeed, timeout: SQL_TIMEOUT_MS });
        console.log(\`Seeded synthetic production Chat pair \${createHash('sha256').update(productionChatSeed).digest('hex')}\`);
        step = '20261028064220_relationship_acceptance_authority.sql';
        const productionChatDependency = read('supabase/migrations/20261028064220_relationship_acceptance_authority.sql');
        command([...args, '--single-transaction'], { input: productionChatDependency, timeout: SQL_TIMEOUT_MS });
        receipt.record.productionChatDependencies = [
          {
            name: '20260915125000_moderation_evidence_retention_worker.sql',
            sha256: createHash('sha256').update(productionRetentionDependency).digest('hex'),
          },
          {
            name: '20260915133000_child_safety_evidence_hold.sql',
            sha256: createHash('sha256').update(productionChildSafetyDependency).digest('hex'),
          },
          {
            name: '20260915134000_child_safety_retention_exclusion.sql',
            sha256: createHash('sha256').update(productionChildSafetyRetentionDependency).digest('hex'),
          },
          {
            name: '20261128150528_chat_staging_storage_boundary_production.sql',
            sha256: createHash('sha256').update(productionStorageBoundary).digest('hex'),
          },
          {
            name: '20260921120000_chat_image_moderation_receipts.sql',
            sha256: createHash('sha256').update(productionModerationReceipts).digest('hex'),
          },
          {
            name: '20260921121000_content_safety_weighted_enforcement.sql',
            sha256: createHash('sha256').update(productionWeightedSafetyDependency).digest('hex'),
          },
          {
            name: '20260921123000_chat_media_publication_provenance.sql',
            sha256: createHash('sha256').update(productionMediaDependency).digest('hex'),
          },
          {
            name: '20261028064220_relationship_acceptance_authority.sql',
            sha256: createHash('sha256').update(productionChatDependency).digest('hex'),
          },
          ...productionExpressionDependencies,
        ];
        ${chainMarker}`;
if (source.split(chainMarker).length !== 2) throw new Error('Synthetic Chat chain boundary changed');
source = source.replace(chainMarker, productionDependency);

const independentlySatisfiedSummaryMigration = "          '20261126080022_chat_summary_writer_execution.sql',\n";
if (source.split(independentlySatisfiedSummaryMigration).length !== 2) {
  throw new Error('Production summary-containment chain boundary changed');
}
source = source.replace(independentlySatisfiedSummaryMigration, '');
source = source.replace(
  "        for (const name of chain) {",
  `        receipt.record.productionAlreadySatisfiedChatMigrations = [
          '20261126080022_chat_summary_writer_execution.sql',
        ];
        for (const name of chain) {`,
);

if (!process.argv.includes('--history-chat')) process.argv.push('--history-chat');
const compiled = new Module(harness, module);
compiled.filename = harness;
compiled.paths = Module._nodeModulePaths(__dirname);
compiled._compile(source, harness);
