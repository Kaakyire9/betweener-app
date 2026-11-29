const { restricted } = require('../prepare-bmre-scoped-candidate.cjs');

// A review aid only: these paths are known cross-feature dependencies, not an
// exhaustive dependency graph or proof that their changes are safe to ship.
const requiredReviewPaths = new Set([
  'app/(tabs)/profile.tsx',
  'lib/profile/me-screen-config.ts',
  'lib/realtime/user-chat-broadcast.ts',
  'lib/offline/chat-staged-upload-path.ts',
  // Shared session recovery changes must not silently fall back to HEAD.
  // Inclusion in this draft does not qualify their offline behavior.
  'lib/auth-context.tsx',
  'lib/auth/native-session-owner.ts',
  'lib/offline/circles-store.ts',
  'app/(tabs)/explore.tsx',
  'features/relationship-gists/data/relationship-gist-catalog.ts',
  '__tests__/relationship-gist-content-cache.interaction.test.ts',
  '__tests__/circle-gist-loader-fence.regression.test.cjs',
  'lib/circles/use-circle-gists.ts',
  '__tests__/CircleGistPublication.interaction.test.tsx',
  '__tests__/ExploreRecovery.interaction.test.tsx',
  'lib/circles/use-circle-load-fence.ts',
  '__tests__/CircleLoadFence.interaction.test.tsx',
  '__tests__/auth-snapshot-owner-isolation.regression.test.cjs',
  '__tests__/auth-stale-session-reads.regression.test.cjs',
  '__tests__/circles-hub-snapshot-retirement.regression.test.cjs',
  // Transport fencing is part of the candidate even with public read off.
  'lib/chat/outbox/chat-outbox-dispatch.ts',
  'components/ChatRealtimeHydrator.tsx',
  '__tests__/chat-public-read-transport-scope.regression.test.cjs',
  '__tests__/offline-mutation-account-switch.regression.test.cjs',
  // Historical negative-control source is needed by selected DR2 race tests.
  'scripts/lib/bmre-dr2-unsafe-receipt-move.cjs',
  // Local rehearsal dependencies; these are not staging deployment artifacts.
  'scripts/test-bmre-managed-privilege-local.cjs',
  'scripts/test-bmre-maintenance-trigger-permission-local.cjs',
  'scripts/test-bmre-repo-baseline-feasibility.cjs',
  'scripts/test-bmre-repaired-staging-baseline-local.cjs',
  'scripts/test-bmre-target-executor-probe-local.cjs',
  '__tests__/bmre-target-executor-probe.regression.test.cjs',
  'docs/releases/bmre-2-0-staging-apply-manifest-20261127.json',
  'scripts/verify-bmre-staging-apply-manifest.cjs',
  '__tests__/bmre-staging-apply-manifest.regression.test.cjs',
  'docs/releases/bmre-2-0-production-apply-manifest-20261128.json',
  'scripts/verify-bmre-production-apply-manifest.cjs',
  'supabase/operations/chat-maintenance-supported-bootstrap.sql',
  'supabase/functions/_shared/chat-maintenance-route-gate.ts',
  'supabase/functions/_shared/chat-maintenance-storage.ts',
  'supabase/functions/chat-attachment-finalize/index.ts',
  'supabase/functions/chat-attachment-consume/index.ts',
  'supabase/functions/chat-attachment-retention/index.ts',
  'supabase/functions/mark_viewonce_viewed/index.ts',
  'supabase/functions/get_signed_viewonce_url/index.ts',
  'supabase/functions/moderation-evidence-retention/index.ts',
  'supabase/functions/content-moderation-evidence/index.ts',
  // moderation-quarantine is shared with profile media. These five routes
  // must participate in the same durable Storage drain rather than remain an
  // operational exception.
  'supabase/functions/profile-media-guard-v1-2/index.ts',
  'supabase/functions/profile-media-remediation-v1-2/index.ts',
  'supabase/functions/_shared/profile-guard-handler.ts',
  'supabase/functions/profile-guard-update/index.ts',
  'supabase/functions/profile-onboarding-submit/index.ts',
  'supabase/functions/profile-onboarding-submit-v2/index.ts',
  '__tests__/profile-media-guard-v1-2.regression.test.ts',
  '__tests__/profile-onboarding-transaction.regression.test.ts',
  '__tests__/solicitation-guard-release-hardening.regression.test.ts',
  'scripts/test-chat-maintenance-supported-fence-local.cjs',
  '__tests__/chat-maintenance-storage-fence.regression.test.cjs',
  'scripts/audit-bmre-privileged-storage-writers.cjs',
  'scripts/lib/bmre-privileged-storage-writer-inventory.cjs',
  '__tests__/bmre-privileged-storage-writer-inventory.regression.test.cjs',
  'scripts/bmre-dependency-inventory.cjs',
  'scripts/lib/bmre-dependency-inventory.cjs',
  '__tests__/bmre-dependency-inventory.regression.test.cjs',
  'scripts/lib/bmre-staging-cutover-units.cjs',
  '__tests__/bmre-staging-cutover-units.regression.test.cjs',
  'scripts/lib/bmre-disposable-cutover-artifacts.cjs',
  '__tests__/bmre-disposable-cutover-artifacts.regression.test.cjs',
  'scripts/draft-bmre-scoped-plan.cjs',
  'scripts/lib/bmre-prior-overlay.cjs',
  'scripts/fixtures/bmre-prior-overlay-20261125.json',
  '__tests__/bmre-prior-overlay.regression.test.cjs',
  // The local scope tests and historical selection loader use these helpers.
  'scripts/prepare-bmre-scoped-candidate.cjs',
  'scripts/verify-bmre-scoped-candidate.cjs',
  'scripts/audit-bmre-draft-imports.cjs',
  'scripts/lib/bmre-draft-scope.cjs',
  'scripts/lib/bmre-import-scope-audit.cjs',
  '__tests__/bmre-scoped-candidate.regression.test.cjs',
  '__tests__/bmre-draft-import-scope.regression.test.cjs',
  'scripts/lib/bmre-synthetic-dr2-provenance.cjs',
  'scripts/lib/bmre-synthetic-dr2-promotion.cjs',
  'scripts/lib/bmre-repo-history-inventory.cjs',
  'scripts/lib/bmre-repo-history-receipt.cjs',
  '__tests__/bmre-repo-history-inventory.regression.test.cjs',
  '__tests__/bmre-repo-history-receipt.regression.test.cjs',
  'supabase/tests/fixtures/bmre_synthetic_dr2_normal_path.sql',
  '__tests__/user-chat-broadcast.interaction.test.ts',
  '__tests__/account-deletion-recovery-boundary.model.test.cjs',
  'app/connect/_layout.tsx',
  'features/connect/config/connect-runtime-policy.ts',
  'features/connect/journal/ConnectionJournalProvider.tsx',
  'features/live/hooks/use-live-sessions.ts',
  '__tests__/connect-release-layout.interaction.test.tsx',
  '__tests__/connect-journal-product-gate.regression.test.cjs',
  // This cross-feature test also exercises Chat receipt presentation.
  '__tests__/connect-journal-preview.interaction.test.tsx',
  '__tests__/use-live-sessions-gate.interaction.test.tsx',
  '__tests__/live-native-config.regression.test.ts',
]);
const bmre = /^(?:lib\/chat\/|lib\/storage\/sqlite\.ts$|components\/chat\/|components\/ChatRealtimeHydrator\.tsx$|components\/profile\/MeSettingsSheet\.tsx$|app\/chat-privacy\.tsx$|app\/\(tabs\)\/chat\.tsx$|supabase\/migrations\/202611\d+_chat_|supabase\/functions\/(?:delete-account|chat-attachment[^/]*)\/|supabase\/functions\/_shared\/chat|supabase\/tests\/chat_|scripts\/test-chat-|__tests__\/(?:chat-|Chat|view-once-))/;
const unrelatedFeature = /^(?:features\/(?:connect|live)\/|app\/connect\/|__tests__\/(?:connect-|use-live-))/i;
// This unwired account-departure research model is not a runtime dependency.
// Keep its test and helper together outside the Chat-only rehearsal overlay;
// this exclusion does not qualify view-once retention or account deletion.
const departureResearch = new Set([
  '__tests__/chat-view-once-departure-evidence-model.test.cjs',
  'scripts/lib/chat-view-once-departure-evidence-model.cjs',
]);
const historicalStagingTool = new Set([
  '__tests__/chat-stage-migration-units.test.cjs',
  'scripts/lib/chat-stage-migration-units.cjs',
]);
// Historical archive-based rehearsals and their private helpers depend on
// retained .tmp inputs deliberately omitted from source snapshots. Keep the
// cluster in the workspace as historical evidence. The independent synthetic
// history rehearsal is not equivalent to every archived scenario.
const archivedRehearsal = new Set([
  'scripts/test-chat-authorized-recovery-local.cjs',
  'scripts/test-chat-bmre-dr2-chain-local.cjs',
  'scripts/test-chat-dr1-server-local.cjs',
  'scripts/test-chat-dr2-activation-local.cjs',
  'scripts/test-chat-legacy-summary-dr2-local.cjs',
  'scripts/test-chat-maintenance-hold-local.cjs',
  'scripts/test-chat-mobile-live-recovery-local.cjs',
  'scripts/test-chat-mutation-restore-local.cjs',
  'scripts/test-chat-read-preference-dr2-local.cjs',
  'scripts/lib/chat-dr1-media-fixture.cjs',
  'scripts/lib/chat-dr2-renewal-fixture.cjs',
  'scripts/lib/chat-dr2-transport-fixture.cjs',
  'scripts/lib/chat-dr2a-privileged-fixture.cjs',
]);
// This older push experiment requires a named external local PostgreSQL data
// directory and does not create its own isolated fixture in the snapshot.
const historicalPushExperiment = new Set([
  'scripts/test-push-coexistence-local.cjs',
  'supabase/tests/push_coexistence_writer_experiment.sql',
]);
// These source-reference tests shell out to historical Git commits. A source
// snapshot below the workspace can accidentally resolve its parent Git repo;
// that is not a self-contained candidate test or installed-binary evidence.
const historicalGitResearch = new Set([
  '__tests__/chat-legacy-staged-media-rollback.regression.test.cjs',
  '__tests__/chat-legacy-media-reservation-rollback.regression.test.cjs',
  '__tests__/chat-store-reference-contract.regression.test.cjs',
]);

function classifyDraftPath(name, previouslyIncluded) {
  if (restricted(name)) return { include: false, reason: 'restricted filename' };
  if (departureResearch.has(name)) return { include: false, reason: 'unwired view-once departure research; exclude model and test together' };
  if (historicalStagingTool.has(name)) return { include: false, reason: 'historical staging execution tool and test depend on old omitted approval manifest; exclude both pending requalification' };
  if (archivedRehearsal.has(name)) return { include: false, reason: 'historical archive-based rehearsal cluster depends on omitted .tmp inputs; retained for research only' };
  if (historicalPushExperiment.has(name)) return { include: false, reason: 'historical push experiment depends on a fixed external local database; exclude runner and SQL together' };
  if (historicalGitResearch.has(name)) return { include: false, reason: 'historical source-reference research requires parent Git history; keep tests together outside snapshot' };
  if (requiredReviewPaths.has(name)) return { include: true, reason: 'explicit dependency requiring review' };
  if (unrelatedFeature.test(name)) return { include: false, reason: 'Connect/Live-specific path requires explicit review' };
  if (previouslyIncluded) return { include: true, reason: 'retained prior provisional candidate' };
  if (bmre.test(name)) return { include: true, reason: 'BMRE path heuristic' };
  return { include: false, reason: 'outside prior provisional overlay and BMRE path heuristic' };
}
module.exports = { classifyDraftPath, requiredReviewPaths };
