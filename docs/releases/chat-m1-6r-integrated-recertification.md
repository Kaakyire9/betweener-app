# Chat M1.6R Integrated Foundation Recertification

## Independent verdicts

| Decision | Verdict | Evidence |
|---|---|---|
| A. Integrated local foundation | **FAIL** | An attachment moderation notice can hide an unrelated peer message sharing a legacy client ID. The original hydration defect and this cross-feature projection are separate paths. |
| B. Readiness to enter staging | **BLOCKED** | The exact candidate needs a bounded fix and a clean integrated rerun. A separately authorized, isolated candidate-only staging plan is viable after that correction and target prerequisite verification. Production legacy decisions remain separate. |

Review date 19 November 2026. Verification used local synthetic fixtures and a disposable PostgreSQL instance. Hosted environments, installed binaries, physical devices and live provider traffic remain unverified.

## Baseline and evidence continuity

- Branch `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`, zero staged paths. The candidate manifest records 2,878 tracked or non-ignored untracked paths, including the 135 dirty paths and a missing-file marker for the pre-existing deletion. It records SHA-256, status and the seven ordered migration fingerprints. [Candidate manifest](../../.tmp/chat-m1-6r-recertification/candidate-manifest.json)
- The 101-path original M1.6 baseline, the M1.6A inventory and the M1.6B final-state hashes reconcile with the current candidate. Documented overlapping edits are represented in the later checkpoint. All 120 retained audit and prior-milestone evidence files were included in the comparison. No unexpected candidate path or prior hash drift appeared. [M1.6 baseline](../../.tmp/chat-m1-6-certification/baseline-20261119T180452495Z-71880.json) · [M1.6A verification](../../.tmp/chat-m1-6a-remediation/final-verification.json) · [M1.6B verification](../../.tmp/chat-m1-6b-cache-isolation/final-state.json)
- Reviewed the [M1.1 integrity](chat-m1-1-message-integrity.md), [M1.2 authorization](chat-m1-2-authorization-privacy.md), [M1.3 receipts](chat-m1-3-canonical-message-receipts.md), [M1.4 publication](chat-m1-4-photo-media-compatibility.md), [M1.5 sync](chat-m1-5-offline-sync-recovery.md), [M1.6 certification](chat-m1-6-integrated-certification.md), [M1.6A remediation](chat-m1-6a-integrated-defect-remediation.md) and [M1.6B media cache](chat-m1-6b-private-media-cache-isolation.md) reports alongside the archived [Chat 360 backend findings](../../.tmp/chat-production-audit-20261119/backend-findings.json) and [Chat 360 media findings](../../.tmp/chat-production-audit-20261119/media-findings.json). The original archive is selective and point-in-time.
- Test environment values select synthetic branches. Tests use the repository's offline network guard or a Docker container with networking disabled. Evidence includes the exact shell commands, fixture list, timeout and scoped ESLint selection. [Command inventory](../../.tmp/chat-m1-6r-recertification/test-commands.json) · [Lint selection](../../.tmp/chat-m1-6r-recertification/lint-paths.json)
- The integrity check rehashed the complete candidate and its 120 protected artifacts. The Git index, file set and branch/HEAD matched. The requested report is the sole new non-ignored path. The independent regression and logs are under ignored local evidence. [Integrity check](../../.tmp/chat-m1-6r-recertification/post-test-integrity.json)

## New release blocker

### N1. Attachment rejection hides a different author's message

**FAIL.** A valid moderation notice carries the signed-in owner, conversation and local draft ID. The live Chat subscriber checks the owner and thread, then filters by bare local ID and client ID. A peer can legitimately have the same legacy client ID because canonical uniqueness is scoped by sender. The repository already retires only the matching pending row. The screen projection discards both rows. [Screen subscriber](../../components/chat/ChatScreen.tsx#L856) · [Outbox notice source](../../lib/chat/outbox/chat-outbox-service.ts#L293) · [SQLite scope](../../lib/chat/local/chat-repository.ts#L103)

The independent fixture executes the actual screen callback extracted from the TypeScript source and the actual application notice bus. A normal photo rejection removed the owner's draft and displayed the safety notice, but the colliding peer's confirmed UUID also disappeared. The expected result retained that peer row. The fresh run recorded two passing controls and one failing collision assertion. The failure is in active-thread visibility. These checks establish neither durable message deletion nor cross-account access. [Synthetic reproduction](../../.tmp/chat-m1-6r-recertification/media-rejection-author-scope.test.cjs) · [Red result](../../.tmp/chat-m1-6r-recertification/media-rejection-author-scope-red.log)

Queued photo rejection and direct view-once moderation feed the same subscriber. A later authoritative thread refresh may restore the row, while the immediate visible projection still fails. The fixture checks that immediate projection. Run it from the repository root with `node --require ./test/offline-network-guard.cjs --test .tmp/chat-m1-6r-recertification/media-rejection-author-scope.test.cjs`. [Direct publisher](../../components/chat/ChatScreen.tsx#L3212)

The original D1 hydration fix should remain intact. A correction should scope notice projection to the exact outgoing pending row by owner, thread, author, row type and stable draft identity. Normal-photo and view-once notices, unrelated owner/thread controls, legacy collision and Realtime replay belong in the follow-up acceptance suite.

## Lifecycle evidence and closure

| Boundary | Verification and finding |
|---|---|
| Compose, durable enqueue and account-safe outbox | Actual application composer source, host SQLite and installed Supabase SDK are exercised with synthetic authenticated sessions and HTTP. Cases include atomic enqueue, disk failure, restart, stable client identity, delayed settlement after account change and a 100-item drain. |
| D1 original hydration path | Original cross-author collision and legitimate same-author replay are covered with actual hydration code. Pending photo, account/thread filtering, cold hydration, stale edits/tombstones and canonical receipt preservation are also exercised. The original D1 defect is narrower than N1. |
| D2 terminal refusal | Existing guarded-send integration uses the exact typed HTTP 403. It checks durable Failed, cleared retry time, retained draft and ID, auth refresh, late response retirement, bounded 429/5xx retry and explicit recovery. The React Native failed-bubble suite checks the reason and retry affordance. |
| Authorization and publication | SQL exercises real grants, RLS, bilateral relationship and exact attachment binding. The current dual-protocol handler, upload and retry tests run on synthetic Storage/provider boundaries. Lost publication responses recover one canonical identity. |
| Canonical persistence, delivery and read | Real SQL receipt functions require recipient proof. Synthetic app synchronization tests cover logout during acknowledgement, stable receipt evidence and separation of private seen from public Read. Push acceptance and receipt handling cannot create canonical delivery evidence. |
| Offline synchronization | The combined SQL and owner worker verify cursor atomicity, overlapping commits, ordering, edits, reactions, tombstones, and idempotent replay. A synthetic service drives the connected and disconnected app paths. |
| R1 attachment, voice, image and video | Actual cache modules with synthetic filesystem check late completion, account switch and ABA, manifest rollback, failed removal, orphan recovery, successful same-account read, rejected HTTP access and conservative handling of unproven paths. |
| R1 view-once, document and signing | Synthetic tests exercise loading dismissal, partial writes, retired claims, abandoned files and signed-URI adoption after account change. Native player, decoder and WebView storage behavior remain device gates. |

The complete lifecycle is covered by complementary client/SDK/SQLite, Edge-handler and PostgreSQL fixtures. The wire, native filesystem and hosted routing boundaries were simulated where indicated. The SQL suites exercise the actual database functions. They do not establish behavior of an installed physical client or a deployed service.

Original red evidence remains available for [D1 hydration](../../.tmp/chat-m1-6a-remediation/d1-before.log), [D2 consent](../../.tmp/chat-m1-6a-remediation/d2-before.log), [R1 download](../../.tmp/chat-m1-6b-cache-isolation/r1-before.log) and [R1 view-once](../../.tmp/chat-m1-6b-cache-isolation/view-once-before.log). Current run results are recorded below.

## Independent application regression matrix

| Check | Fresh result | Evidence |
|---|---|---|
| M1.1–M1.6B supplemental Node, 25 files | 237 of 238 completed successfully on the first launch. One full-lifecycle case cancelled on its own 15-second limit. The same case passed in the fresh standalone lifecycle run with the same source, test and assertions. All 238 distinct cases completed across those runs. | [Initial aggregate](../../.tmp/chat-m1-6r-recertification/foundation.log) · [Lifecycle rerun](../../.tmp/chat-m1-6r-recertification/lifecycle.log) |
| Complete extended client lifecycle | 55 passed, zero skipped. Covers durable send and replay, 100-item restart, photo response loss, consent error classification and receipt/session boundaries. | [Lifecycle](../../.tmp/chat-m1-6r-recertification/lifecycle.log) |
| Chat logic | 235 passed, zero skipped. | [Chat logic](../../.tmp/chat-m1-6r-recertification/chat-logic.log) |
| React Native interaction matrix | 51 passed in 10 suites. Includes cache account changes, auth recovery, failed-bubble accessibility, media safety notices, composer and thread interactions. The sign-off uses the existing assertions with a 120-second command-line timeout. | [React Native](../../.tmp/chat-m1-6r-recertification/react-native.log) |
| `npm.cmd run typecheck` | Exit 0. | [TypeScript](../../.tmp/chat-m1-6r-recertification/typecheck.log) |
| Scoped ESLint | Exit 0 across 107 changed Chat, app and synthetic test paths. Deno Edge handlers are covered separately by the synthetic Node tests and source review. | [Lint](../../.tmp/chat-m1-6r-recertification/eslint.log) · [Scope](../../.tmp/chat-m1-6r-recertification/lint-paths.json) |
| Independent D1, R1 and standard notice coverage | 39 passed, zero skipped. Includes 11 hydration, four normal moderation, 12 cache, nine view-once and three document checks. | [D1/R1 current evidence](../../.tmp/chat-m1-6r-recertification/independent-d1-r1-notice-controls.log) |
| Independent D2 guard coverage | Six passed, zero skipped. Durable terminal failure, bilateral blocks, transient/network/401 handling, malformed response and generation retirement. | [D2 current evidence](../../.tmp/chat-m1-6r-recertification/independent-d2-guard.log) |
| N1 sender scope at the notice subscriber | Two controls passed and one collision failed. Product result remains open. | [N1 red](../../.tmp/chat-m1-6r-recertification/media-rejection-author-scope-red.log) |

The Node groups share fixtures and their totals overlap. The failed N1 assertion is independent of the lifecycle runner timeout. The latter resolved with a standalone rerun. No expectation or timeout in the product fixture was edited.

## Migration and worker dependency graph

```text
Verified target schema, grants and prerequisite ledger
  ├─ attachment v3 atomicity + album v4 + view-once/moderation/provider RPCs
  │    → v1.2 staging media publication boundaries
  │    → cancellation → moderation receipts → provenance → album rate limits
  └─ mutual relationship acceptance prerequisite
        → M1.2 conversation → attachment → relationship → message-write authority
        → M1.3 canonical receipt role and APIs
        → M1.4 publication recovery and retention guards
        → M1.5 mutation feed and private seen
              ├─ guarded send → verify 403 and canonical replay contract
              ├─ dual-contract finalizer + consume → verify both photo layouts and claims
              ├─ retention worker → inventory and synthetic dry run before scheduling
              └─ receipt-safe push → verify stage provenance and worker separately
  Compatible backend contracts and environment smoke
        → approved diagnostic build → two-platform qualification
```

| Order | Migration |
|---|---|
| Relationship prerequisite | `20261028064220_relationship_acceptance_authority.sql` |
| 1–4 | `20261119120000_chat_conversation_authority.sql`, `20261119121000_chat_attachment_authority.sql`, `20261119122000_chat_relationship_authority.sql`, `20261119123000_chat_message_write_authority.sql` |
| 5–7 | `20261119124000_chat_canonical_receipts.sql`, `20261119125000_chat_media_publication_recovery.sql`, `20261119126000_chat_mutation_feed.sql` |

Qualify attachment prerequisites in order, including `20260803120000`, `20260804120000`, `20260915131000`, `20260919120000`, `20260921120000`, `20260921123000` and `20260922100000`. The broad historical staging media policy must precede the tighter M1.2 policy. Verify Data API grants, function-owner transfer privileges for `chat_receipt_writer`, service-only procedures, the bucket ledger and retention schedules before any target application. The mutation XID horizon can hold later commits behind older open transactions, making cursor lag and long transactions an operational gate. [PostgreSQL snapshot functions](https://www.postgresql.org/docs/17/functions-info.html)

Qualify `private-message-guard-send`, `chat-attachment-finalize` and `chat-attachment-consume` against the hardened database before the candidate client. Receipt-safe `push-notifications` is an independent cutover. Its transport credentials and event signing must be isolated. For strict staging provenance reconcile both `20261006150000_push_environment_provenance_hardening.sql` and `20261006170000_update_staging_push_eas_project_identity.sql`. The follow-up corrects the staging Expo project identity used by the first migration. Retention stays unscheduled until the inventory, expiry and guard behavior are approved.

### Combined PostgreSQL result

**PASS for the isolated baseline.** The default launch failed because the sandbox could not open the local Docker named pipe. An approved local retry restored the schema and role catalog into an ephemeral network-disabled PostgreSQL 17.6 container from the installed Supabase `17.6.1.003` image. The schema digest matched M1.6, `d7e10a29ffe9eac258fe38d781a7b398bc3f99dca5fa30e1c60e93c1b2c74517`. The relationship prerequisite and seven migrations applied in order. All seven migration hashes matched M1.6 and all 17 SQL boundary fingerprints matched M1.6A. [Default attempt](../../.tmp/chat-m1-6r-recertification/sql-default-413e19947a074c52939977d097ecb141.log) · [Docker diagnosis](../../.tmp/chat-m1-6r-recertification/sql-docker-diagnostic-3d19cc6327294f4b9680d13eead30105.log) · [Combined pass](../../.tmp/chat-m1-6r-recertification/sql-combined-local-ca0d850d692f428a9b725e619ae56e39.log) · [Fingerprints](../../.tmp/chat-m1-6r-recertification/sql-baseline-hashes.json)

The run preserved 19 of 19 selected function signatures and passed 215 numbered assertions, with zero skips. Counts include 27 attachment, 45 receipt, 57 media publication, 35 mutation, 49 integrated and two overlapping-commit horizon assertions. Three additional M1.2 suites passed for conversation, relationship and write authority. The runner uses role variation and synthetic claims for participant and execution checks, then removes the fixture.

The snapshot contains local schema and limited role metadata, including inheritance, membership and RLS role properties. Project rows, cron, GraphQL and Realtime publication/subscription definitions were outside the clone. SQL actors and claims do not establish actual JWT admission, deployed PostgREST exposure, Storage/TUS traffic, real Realtime, target worker configuration or target catalog parity.

## Compatibility adjudication

These classifications are scoped to the named combination and the retained source evidence. They do not substitute for installed-binary or target-catalog certification.

| Gate | Classification | Exact decision or evidence required |
|---|---|---|
| A. Installed 1.1.1 profile-signal acceptance + hardened database | **FAIL** | Historical source at `ac672bd…`, `app/profile-view.tsx:1704–1744`, can mark the signal responded and issue direct match DML. Hardened permissions require verified acceptance. Ordinary older Intent has a distinct decision RPC. Approve a minimum-version or safe reconfirmation policy and verify each accepted entry point with exact installed artifacts. [Current signal path](../../app/profile-view.tsx#L1761) · [Mutual acceptance grant boundary](../../supabase/migrations/20261028064220_relationship_acceptance_authority.sql#L200) |
| B. Legacy push registration + strict provenance | **FAIL** | Installed 1.1.1 and current 1.2.0 production variant use the old five-argument registration RPC. The staging variant uses v2. Require a production-capable v2 build, distinct credentials and qualified re-registration before strict production enforcement. Verify both staging provenance migrations and push identity separately. [Registration](../../lib/notifications/push.ts#L381) · [Staging identity reconciliation](../../supabase/migrations/20261006170000_update_staging_push_eas_project_identity.sql) |
| C. Candidate 1.2.0 photo + retained prod v35 | **FAIL** | v35 lacks the candidate preflight and staging upload contract. Qualify the proposed dual-contract finalizer and earlier DB/bucket prerequisites before candidate use. Recheck each photo format with synthetic stage traffic when authorized. [Retained v35](../../.tmp/chat-production-audit-20261119/deployed-production/functions/chat-attachment-finalize/index.ts#L852) · [Candidate preflight](../../supabase/functions/chat-attachment-finalize/index.ts#L1572) |
| D. Pending v35 view-once uploads crossing upgrade | **FAIL** | Uncommitted legacy ciphertext without exact approved provenance fails the new validator. Completed binding can be replayed if canonical identity is exact. Inventory pending/expired receipts and decide drain, verified replay or controlled retirement before an affected cutover. [Candidate boundary](../../supabase/functions/chat-attachment-finalize/index.ts#L1533) |
| E. Historical media lacking recipient binding | **BLOCKED** | Exact canonical or independent authoritative binding is required. Approve metadata-only assessment and restore access solely for proven bindings. Preserve ambiguous objects and maintain denied access. [Binding authority](../../supabase/migrations/20261119121000_chat_attachment_authority.sql#L75) |
| F. Canonical receipt UX on old binary | **UNSUPPORTED** | Older UI can infer ticks from local signals, and v35 wrote the legacy delivery field after push acceptance. Canonical evidence must retain authenticated recipient provenance. Pin the canonical experience to qualified sender and recipient clients. [Retained worker](../../.tmp/chat-production-audit-20261119/deployed-production/functions/push-notifications/index.ts#L173) |
| G. Private seen, public Read and badges | **BLOCKED** | Candidate private seen and public Read have separate authority. The old inbox and current push counts still use the legacy read field. Hiding the UI preference does not turn sharing off. The migration defaults the preference to true. Verify a synthetic opt-out account, badge convergence and mixed-version behavior before enablement or parity claim. [Default and preference](../../supabase/migrations/20261119124000_chat_canonical_receipts.sql#L73) · [Worker count](../../supabase/functions/push-notifications/index.ts#L234) |
| H. Durable offline mutation convergence on 1.1.1 | **UNSUPPORTED** | Historical `ac672bd…:lib/chat/sync/chat-sync-service.ts:98` uses a timestamp-only incremental query. Approve the minimum version for durable convergence. Mixed-client live Realtime remains **NOT VERIFIED** until both installed versions can be exercised in staging. [Current feed horizon](../../supabase/migrations/20261119126000_chat_mutation_feed.sql#L145) |
| I. Pre-upgrade native cache residue | **NOT VERIFIED** | New private presenters avoid implicit disk persistence, and managed legacy entries require matching ownership. Prior opaque native disk entries cannot be attributed by the local fixtures. Qualify exact old-to-new builds through synthetic cache population, upgrade and account retirement. A broad cache purge requires a separately reviewed policy. [Current managed cache](../../lib/offline/private-media-cache.ts) |

Additional Chat 360 issues outside the foundation recertification include provider-rating consistency and account-deletion storage completeness. Carry them in their original privacy and release tracks. The prior report also distinguishes partial hosted metadata from actual production contracts.

## Entry prerequisites and production decisions

1. **Local correction first.** Implement and certify N1 in a bounded product milestone. Freeze all candidate bytes together with runtime, native dependencies, migration order, worker artifacts, environment identity, commands and regression evidence. Repeat the integrated verification on that exact candidate.
2. **Target-only metadata.** With separate authorization, collect the staging schema/ledger, role ownership, Data API grants, worker versions, bucket names, cron schedules and deployment identities. Match them to the approved prerequisite graph. Resolve discrepancies before promotion. Use an environment isolated from production accounts, storage, push paths and provider credentials.
3. **Synthetic candidate-only staging.** Authorize backend-first staging migration and worker smoke for test accounts only. Apply prerequisite and seven migration files in order. Verify D1/D2/N1/R1, both photo contracts, authenticated recipient proof, verified historical fixture, rejection of ambiguous binding and view-once expiration. Verify per-environment v2 tokens independently. Then authorize the exact candidate builds and physical qualification. Unchanged 1.1.1 is a later compatibility cohort, with a defined staging purpose and separately approved equivalents.
4. **Production decision register.** Assign Product Owner decisions for minimum-supported versions, profile-signal reconfirmation, legacy token re-registration, v35 pending disposition, historical binding and opt-out/badge policy. Decide whether legacy inferred ticks and offline behavior fall outside the supported promise. Verify production metadata and native upgrade evidence under separate authority before drafting a production canary.
5. **Recovery plan.** Keep snapshots of approved manifests and compatible Edge versions. Rehearse limiting traffic, pausing candidate promotion, stopping affected workers and rolling forward. Additive receipts and cursor data and authorized queued sends remain intact during recovery. Any backfill, media deletion or irreversible consumption change requires its own approval and recovery decision.

The staging candidate must be reproducible from its approved source fingerprint, including the uncommitted implementation represented at this review. HEAD alone omits it. Package the approved app source, lockfile, build/profile inputs, seven SQL files and prerequisite ledger, exact Edge sources, test commands and outcome artifacts as one reviewed inventory. Record output binary or OTA identities only if separately authorized. Separate stage credentials and project identifiers must be verified without retaining secrets in the evidence.

| Production decision | Accountable review | Default until resolved |
|---|---|---|
| Minimum client and reconfirmation for profile signals, canonical ticks and durable offline sync | Product Owner, Identity and Chat | Preserve existing route compatibility boundaries. Withhold any unsupported promise and any blanket hardened backend-first release. |
| v2 token and worker cutover | Product Owner and Notifications | Keep strict production enforcement gated on qualified registration and routing. Treat a receipt-removal-only legacy bridge as its own reviewed option. |
| Pending v35 view-once and uncertain historical bindings | Product Owner, Security and Storage | Preserve ambiguous bytes, enforce access and avoid reminting after uncertain success. Require explicit decisions before drain, retirement or backfill. |
| Public Read opt-out and badge parity | Product Owner and Chat Notifications | Keep preference rollout gated and qualify the actual sharing default and opt-out. |
| Pre-upgrade native cache residue | Product Owner and Mobile Privacy | Require installed upgrade evidence. Require separate approval for any narrowly scoped cleanup or migration. |

### Historical media assessment

Request only approval-scoped counts and stable, pseudonymized join keys. Group by verified exact owner, participant, object and canonical publication binding, incomplete legacy receipts and uncertain records. Avoid message payloads, object bytes, signed URLs and credentials in the evidence. Use synthetic samples to validate both expected access and deny paths. Verify proposed authoritative bindings independently before any pilot backfill. Leave ambiguous objects preserved and inaccessible pending product disposition.

### Device qualification matrix

**DEVICE NOT VERIFIED.** Use separately approved iOS and Android builds, synthetic accounts A and B, and a third account only for the unrelated identity control.

| Run | Both platforms |
|---|---|
| Fresh install and upgrade | Pin previous and candidate version/build/runtime. Seed private images, thumbnails, audio and view-once on the old build, upgrade in place, verify supported historical media and inspect only authorized app-private locations for retired residue. Repeat a fresh install. |
| Cache and playback | Throttle download, revoke access, expire signing, fill disk, switch A → B → A, background, force-stop and relaunch during file preparation and commit. Check no retired URI or manifest entry revives, and a new valid request succeeds. Exercise voice stop/release, short-lived documents and view-once dismissal/consumption in both old-upgrade and fresh cases. |
| Core integration | Send, retry, replay and mutate offline; verify D1/N1 collision, D2 failure and authorized explicit recovery, receipt provenance, stable IDs and no duplicate. Include one-device and two-device reconnect, queue drain after termination, native notification handling, private seen, public Read opt-out and badge checks. |
| Proof | Record build/profile, OS, stage identity, timestamp, scope transition, hashed evidence and exact expectation. Verify test-account token provenance and evidence redaction. Require separate results for iOS, Android, fresh and upgrade. |

On iOS, exercise foreground transfer cancellation, APNs, audio interruption and the WebView/native preview lifecycle. On Android, exercise notification permission and channels, force-stop, decoder/player release and document handling. Verify that preserved outgoing draft files remain scoped and retryable on each platform.

### Monitoring and emergency stop

Define release thresholds and owners for queue age and duplicate identities, authorization and attachment finalization errors, recipient-proof rate, unexpected Sent/Delivered transitions, cursor lag, long transactions, badge drift, token provenance, worker retry and cache cleanup. Collect counts and pseudonymized correlations without message bodies, attachment paths or raw credentials. Stop qualifying traffic immediately on confirmed cross-account access, fabricated receipt, revived private bytes available to the wrong owner, dropped canonical rows, or environment leakage. Preserve logs and authorized queued work. Pause the implicated feature or worker, keep DB invariants and use a reviewed roll-forward or compatible artifact rollback.

Qualify emergency switches before stage traffic. The finalizer can stop new publication through `CHAT_ATTACHMENT_ATOMIC_FINALIZATION_ENABLED=false` while preserving exact completed replay. Keep push inactive until the stage transport is verified. Document the behavior of `PUSH_DELIVERY_MODE` in the runbook, and keep retention paused until any outstanding claims are reconciled. [Finalizer gate](../../supabase/functions/chat-attachment-finalize/index.ts#L1243) · [Worker gate](../../supabase/functions/push-notifications/index.ts#L90)

### Separate authorizations and next milestone

Product Owner authorization is needed for **M1.6C — Moderation Notice Identity Isolation**. Scope it to the live rejection projection and its tests. Preserve the existing durable discard rule, exact actor/thread proof and same-send replay behavior. Require the new collision fixture to pass alongside unrelated-context and same-author canonical controls, then rerun integrated certification and freeze the exact corrected candidate.

After recertification, request separate authority for target metadata review, any staging migration/worker cutover, signed diagnostic builds and installed-device validation, test push/provider activity, historical data reconciliation, and production canary or rollback rehearsals. No staging or production action is part of this report.
