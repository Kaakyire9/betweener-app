# Betweener Chat M1.11A Package A inspection

Nyansapa Ltd · 20 November 2026 UTC · Supabase Staging `xsgzxadwuxuziubglvps`

**Package A verdict — CONDITIONAL. Staging deployment remains BLOCKED.** The authorized reads confirmed staging identity, six active Edge versions and JWT modes, the selected prerequisites and unapplied Chat chain, and the attachment scheduler’s authentication mismatch. Current backup/PITR and hosted Auth configuration remain unverified. Neither the current deployments nor the frozen candidate have a comparable bundle digest in the available evidence.

The Product Owner authorized one staging-only, read-only metadata inspection. The inspection ended at `2026-11-20T04:09:10.075Z`. No production project, user records, credentials, tokens, message content or media objects were accessed. No writes, function invocations, schedule changes, backups or restores occurred. Packages B–E were outside execution scope.

## Frozen candidate and execution receipt

The local check on 20 November at `04:05:12.311Z` rehashed 2,895 frozen entries, all nine migrations, the six Edge entrypoints and their local dependencies. It verified the prior M1.11 report and 14 linked evidence fingerprints. Branch `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`, zero staged changes. Frozen manifest SHA-256 `17a61081247774c7d6a9291a6156f1b5efdf2d35736254c0d903f0ce2c36f24e`. [Local baseline receipt](../../.tmp/chat-m1-11a-package-a-inspection/baseline.json) · [Frozen candidate](../../.tmp/chat-m1-11-staging-operational-readiness/candidate-manifest.json) · [M1.11 approval scope](chat-m1-11-staging-operational-readiness.md#package-a--one-read-only-staging-metadata-inspection)

| ID | Started UTC | Exact project-pinned operation and result |
| --- | --- | --- |
| PA01 | `04:05:27.719` | Supabase connector `get_project` for the locally verified ref. Returned ID/ref `xsgzxadwuxuziubglvps`, project `betweener-staging`, region `eu-north-1`, and `ACTIVE_HEALTHY`. |
| PA02 | `04:05:41.602` | After PA01, connector `list_edge_functions` for that exact ref. The read returns project deployment metadata. Only the six approved slugs and their allowlisted fields were retained. |
| PA03 | `04:07:54` | Repeated exact project guard for the first catalog read. Staging identity matched. |
| PA04 | `04:07:54.752` | After PA03, connector `execute_sql`, query Q01. The client did not extract usable result proof from the wrapped response. |
| PA05 | `04:08:36` | Repeated exact project guard for the catalog retry. Staging identity matched. |
| PA06 | `04:08:36.884` | After PA05, retried identical Q01. The preview contained `read_only=on`. The client result extractor did not retain the full projection. |
| PA07 | `04:09:09` | Repeated exact project guard for the final result capture. Staging identity matched. |
| PA08 | `04:09:09.379` | After PA07, retried Q01 with corrected result extraction. It returned `transaction_read_only = on`, `repeatable read`, and the allowlisted catalog projection. |

All eight hosted requests used the exact stage ref. Q01 ran in a `REPEATABLE READ READ ONLY` transaction with transaction-local timeouts and ended with `ROLLBACK`. It read only the named ledger IDs, function/column and privilege metadata, schedule routing predicates and stage configuration match booleans. It returned no function body, raw cron command, secret field or application row. The receipt preserves full request times, the exact SQL and the two client extraction retries. No dashboard navigation took place. [Read-only execution receipt](../../.tmp/chat-m1-11a-package-a-inspection/hosted-execution-receipt.json)

## Backup and recovery

| Evidence | Finding |
| --- | --- |
| Backup availability, freshness, coverage and PITR | **NOT VERIFIED currently.** The connector has no backup/PITR read tool. The local browser inventory had no bound staging dashboard session. No sign-in, credential retrieval or elevated access was attempted for the inspection. |
| Retained observation | The 15 October 2026 same-project report recorded seven completed physical backups, newest at `2026-10-14T23:14:29.914Z`, and PITR disabled at that time. These are historical observations. [Stage backup record](../betweener-live/operator-grade-studio-phase-b.md#controlled-staging-rollout) |
| Restore eligibility and measured recovery | **NOT VERIFIED.** The earlier 57.376-second Gist logical drill was local and did not qualify the Chat candidate. Current project recovery-point coverage, eligible destination, acceptable loss and measured restore time are open. Database recovery alone cannot establish object bytes, native/Edge bindings, service settings or worker recovery. [Gist rehearsal](../relationship-gist-2/milestone-5h-r2-backup-restore-validation.md#L205) · [Recovery checklist](chat-m1-11-staging-operational-readiness.md#backup-and-restore-checklist) |

## Authentication and routing

- **PASS for stage routing configuration.** PA08 matched the registered tuple `staging`, `com.aduboffour.betweener.staging`, Expo project `7f38a835-2da7-419b-a20b-e1a12e021547`, and the exact stage push webhook. M1.8 H11 observed the associated dispatch/expiry jobs and configured signing-reference presence at `2026-11-19T23:25:09.680Z`. It did not verify actual provider delivery, effective signing compatibility or signed device identity. [Historical routing and grants](chat-m1-8-staging-readonly-preflight.md#g-push-and-worker-isolation)
- **NOT VERIFIED for current hosted Auth and native isolation.** The local stage configuration expects site `https://staging.getbetweener.com`, `https://staging.getbetweener.com/auth/callback`, `betweenerstaging://auth/callback`, and the stage Supabase Google OAuth callback. The connector has no allowlisted Auth settings projection and no exact existing dashboard session was available. The live issuer, redirect allowlist, Apple/Google public binding matches, effective worker routing mode, signing-reference match, and signed application transport identity remain open. [Stage Auth setup](../STAGING_RELEASE_SETUP.md#L113) · [Auth and native scope](chat-m1-11-staging-operational-readiness.md#auth-and-push-verification-matrix)

## Six-function deployment provenance

PA02 confirmed all six listed deployments active. Their versions and JWT settings match the previous M1.8 H05 observation. All six frozen repository entrypoints and the local dependency graph match the M1.11 manifest. The connector supplied no immutable digest, and the candidate has no attested resolved external graph or compiled artifact digest. The source prefixes below identify the local candidate only. [Current metadata and deployment IDs](../../.tmp/chat-m1-11a-package-a-inspection/hosted-execution-receipt.json) · [Full frozen hashes and import graph](../../.tmp/chat-m1-11-staging-operational-readiness/edge-artifact-manifest.json)

| Function | Stage version | Gateway JWT | Frozen source SHA-256 prefix | Deployed bundle parity |
| --- | --- | --- | --- | --- |
| `private-message-guard-send` | v42 | On | `3cb8d9dc2246` | **NOT VERIFIED** |
| `chat-attachment-finalize` | v62 | On | `3de83be45387` | **NOT VERIFIED** |
| `chat-attachment-consume` | v38 | On | `28cfc207a2bd` | **NOT VERIFIED** |
| `chat-attachment-retention` | v38 | On | `de3133384f19` | **NOT VERIFIED** |
| `moderation-evidence-retention` | v38 | Off | `e8f608f43ec9` | **NOT VERIFIED** |
| `push-notifications` | v29 | Off | `3f39fec4682c` | **NOT VERIFIED** |

## Migration 9, permissions and scheduler

- **Prerequisite metadata PASS.** PA08 found all seven selected inherited ledger IDs, including relationship acceptance `20261028064220`, and all projected moderation event, profile moderation and retention-run columns. The inherited claim and both worker wrappers are `postgres`-owned security definers. The owner has private-schema usage. Service role can execute them. `anon` and `authenticated` cannot. The connector’s current read role reports private-schema create/usage. A future migration operator and that operator’s replace/grant authority remain a separate verification.
- **Candidate DB compatibility gap confirmed.** All nine candidate IDs are absent from the current scoped ledger. The two migration 8 guard functions, migration 9 proof relation and exact recovery RPC are absent. The existing moderation evidence claim still references `created_at` and does not reference the migration 9 terminal retention helper. The candidate finalizer’s recovery RPC therefore cannot be supplied by the current schema. Neither earlier deployment age nor a matching Edge version establishes terminal retention. Current stage cleanup’s exact bundle behavior is unverified. [Migration 9 and service-only RPC](../../supabase/migrations/20261119131000_chat_terminal_decision_retention.sql#L205) · [M1.10A local proof](chat-m1-10a-terminal-decision-retention.md#authoritative-decision-clock)
- **Attachment retention activation BLOCKED.** PA08 found no attachment configuration singleton and no matching scheduled job. Its SQL wrapper uses `pg_net` and sends `x-cron-secret`. The definition contains neither an Authorization header nor a Bearer token. PA02 confirmed attachment retention v38 requires a gateway JWT. The SQL execute grant and worker secret cannot establish the required HTTP gateway identity. Keep this schedule disabled. A separately qualified stage-bound JWT and independent worker secret are required for an invocation design that preserves JWT verification. [Scheduler contract](../../supabase/migrations/20260731160000_production_harden_chat_attachments.sql#L228)
- **Moderation retention schedule observed, behavior NOT VERIFIED.** `moderation-evidence-retention` is active under `postgres` with cron expression `17 3 * * *`. Its configuration is enabled and its endpoint matches the exact staging function. The observation establishes configured scheduling. It supplies no invocation, effective claim-use or cleanup-retention proof. The scheduler and function settings were untouched. [PA08 catalog result](../../.tmp/chat-m1-11a-package-a-inspection/hosted-execution-receipt.json)

## Remaining blockers and approvals

| Blocker | Smallest evidence for Product Owner review |
| --- | --- |
| Backup/PITR and hosted Auth/provenance | Provide timestamped, owner-redacted staging backup/PITR metadata and coverage plus the hosted Auth public settings and worker routing/signing match attestations. These close metadata gaps only. |
| Restore assurance | A successful isolated rehearsal covering the approved recovery point, object coverage and measured targets needs separate Package B approval. |
| Artifact and deployment readiness | Supply the six scoped deployment provenance attestations where available and a reproducible resolved candidate bundle inventory. Qualify the active moderation worker’s compatibility. Stage remains on the pre-candidate schema. Any nine-migration or Edge deployment requires separate Package C approval. |
| Behavioral qualification | Stage timing, account isolation, retention and signed-device behavior remain unverified. Synthetic and physical verification require their separate Package D and E approvals. |

The one-time Package A inspection is complete. The findings are returned for Product Owner review.
