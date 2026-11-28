# Betweener Chat M1.13A staging evidence reconciliation

**Scope** · Local evidence review and one synthetic PostgreSQL fixture for existing Betweener Staging, `xsgzxadwuxuziubglvps`.

| Decision | Verdict | Evidence boundary |
| --- | --- | --- |
| Database lineage | **NOT VERIFIED** | Project identity and unchanged ledger are verified observations. Target-affecting database history needs independent evidence. |
| Backup existence and completed status | **VERIFIED as of the screenshot** | Owner dashboard evidence shows a completed physical backup at 20 November 2026, 23:25:00 UTC. |
| Current restore eligibility | **NOT FULLY VERIFIED** | The completed point is listed under Restore to new project. Point-specific eligibility and expiry at the planned change cutoff remain open. |
| Hosted restore success | **NOT VERIFIED** | No hosted restore has been executed. |
| Storage object recovery | **NOT VERIFIED** | The dashboard warning excludes Storage object contents from database backups. |
| Legacy RPC containment | **LOCAL PASS** | All three baseline definition digests match SC05. The bodies rejected anonymous calls locally before mitigation, and the frozen candidate denied all three at the EXECUTE boundary. Hosted runtime remains untested. |
| Staging deployment | **BLOCKED** | Lineage, eligible backup and recovery disposition, artifact provenance and operational isolation gates remain open. |

## Baseline and scope

Branch `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`, with 192 pre-existing Git status entries. SHA-256 comparisons matched all 12 frozen migrations, 17 candidate paths, 35 protected evidence paths and 26 Edge source, local dependency and packaging paths. The M1.13 hosted receipt is unchanged. Zero hosted requests were made in M1.13A. The only substantive workspace outputs are this report and ignored fixture evidence. [Local preservation receipt](../../.tmp/chat-m1-13a-evidence-reconciliation/local-preservation.json) · [M1.13 receipt](../../.tmp/chat-m1-13-staging-continuity-preflight/hosted-execution-receipt.json)

## Database lineage

- M1.8 H06 observed 291 migration IDs. M1.11A PA01 reverified the staging project identity and PA08 reconfirmed selected inherited dependencies and zero of the nine then-candidate IDs.
- M1.13 SC01–SC05 observed `betweener-staging`, exact ref `xsgzxadwuxuziubglvps`, `eu-north-1`, `ACTIVE_HEALTHY`, and PostgreSQL build `17.6.1.166`. At `2026-11-21 07:59:46.586 UTC`, the ledger still matched all 291 M1.8 IDs. All 27 inherited IDs were present. Zero of the 12 candidate IDs were applied. The candidate feed, generation state, recovery authority and traversal tables were absent.
- The backup dashboard shows branch `main` and available physical backups. The retained receipts contain no project-scoped restore, PITR, branch replacement or import history that covers the relevant period. The same ledger can survive a rewind or replacement. Migration 10 can also initialize segment 1 on a database that previously underwent a restore, and a physical rewind can preserve the system identifier. Neither health status nor the later segment check establishes uninterrupted history.
- A signed, dated owner/operator attestation tied to the project and active database target, backed by available redacted provider events and internal change records, can establish continuity. Disclose any coverage gap. If a target-affecting event occurred or coverage remains insufficient, hold ordinary qualification pending a specific lineage decision. Leave recovery activation disabled.

[M1.8 ledger](chat-m1-8-staging-readonly-preflight.md#c-staging-migration-ledger-and-dependencies) · [M1.11A receipt summary](chat-m1-11a-package-a-inspection.md) · [M1.13 execution and catalog findings](chat-m1-13-staging-continuity-preflight.md) · [Generation initializer](../../supabase/migrations/20261120215258_chat_recovery_generation.sql#L38)

## Backup eligibility and recovery coverage

| Evidence level | Result | Operational meaning |
| --- | --- | --- |
| Backup existence and completed status | **VERIFIED as of the screenshot** | The Product Owner's latest dashboard evidence for `xsgzxadwuxuziubglvps` lists the physical backup at **20 November 2026, 23:25:00 UTC** as **COMPLETED** under **Restore to new project**. Earlier completed physical backups remain listed. The previous Package B evidence established PITR was disabled at that observation. |
| Current restore eligibility | **NOT FULLY VERIFIED** | The restore-to-new-project option is visible. Confirm that the selected point remains eligible at the planned change cutoff and supply its expiry or applicable retention. Check freshness against the proposed 24-hour limit. |
| Hosted restore success | **NOT VERIFIED** | No eligible isolated hosted restore has been executed. First-boot containment for inherited automation and measured hosted recovery time are open. The synthetic logical restore committed and matched 14 table digests. Its authenticated historical feed returned 0/12 expected events. |
| Storage object recovery | **NOT VERIFIED** | Physical database backups cover database metadata and exclude Storage API object bytes. Establish an independently recoverable object point, or obtain explicit acceptance of scoped synthetic object loss and keep historical and view-once restrictions. |

The latest screenshot advances the verified completed point by nearly a day. Its backup timestamp reaches 24 hours at **21 November 2026, 23:25:00 UTC**. Check eligibility at the planned cutoff and select a newer completed point if that cutoff falls later. The earlier observed cadence included a 24-hour-and-4-second gap. A strict rolling 24-hour loss limit requires separate capability evidence. If acceptable for the ordinary-only synthetic cohort, the Owner must state maximum database and object loss, maximum downtime, and the compatible forward-repair or stop procedure. This is a recovery-risk decision. A hosted restore would require separate consent and proven first-boot isolation.

[Backup dashboard evidence, cadence and Storage exclusion](chat-package-b-recovery-evidence-addendum.md#recovery-evidence-matrix) · [Package B committed local restore and feed result](chat-package-b-local-recovery-rehearsal.md#L114)

## Three legacy receipt RPCs

SC05 recorded effective EXECUTE for `anon`, `authenticated` and `service_role` on all three functions. Each returns `integer` and is a `postgres`-owned `SECURITY DEFINER`. MD5 digests here link the retained `pg_get_functiondef` output to the fixture definitions. They establish equality with the captured catalog, separate from subsequent hosted behavior.

| Public RPC | SC05 definition digest | Existing authorization and effect | Observed anonymous result |
| --- | --- | --- | --- |
| `rpc_mark_chat_thread_read(uuid)` | `54e5a92fe7cea6c823e5927c3bf139d2` | Requires `auth.uid()`, rejects null or self peer, and updates messages received by the caller from that peer. May clear only the same caller-owned peer summary. | Baseline SQLSTATE `42501` with `unauthenticated`. Candidate `42501` at EXECUTE. |
| `rpc_mark_message_read(uuid)` | `87423b41eb9b2b8c663fa5b26d9fb746` | Requires `auth.uid()`. Updates a selected message only where its receiver is that user. | Baseline `P0001` with `unauthenticated`. Candidate `42501` at EXECUTE. |
| `rpc_mark_messages_read(uuid[])` | `8791e3732f94b18fc323d858129b2d2e` | Requires `auth.uid()` before even the empty-list return. Updates only selected messages received by that user. | Baseline `P0001` with `unauthenticated`. Candidate `42501` at EXECUTE. |

The captured anonymous EXECUTE grants expose unnecessary invocation of privileged functions. With an unauthenticated session and no subject, the verified bodies reject before meaningful receipt writes. Migration 1 revokes EXECUTE from `PUBLIC` and `anon` for these exact identities and retains the authenticated signatures. The fixture also observed preserved service-role grants. Migration 4 narrows direct message writes. Migration 5 protects canonical recipient receipt fields with a dedicated writer and makes legacy normalization honor receipt privacy preferences.

The retained authenticated legacy bodies still operate on legacy read/delivery fields. They do not share the canonical RPC's explicit hidden-message, tombstone and current consent/block checks. The legacy thread-wide summary update has separate unread effects. Existing legacy badges and receipt displays therefore need scoped mixed-version qualification and must stay outside any canonical receipt claim. Separately verify Supabase Auth anonymous sign-in policy. The SQL role `anon` tested here represents a caller without a verified user subject. Any remaining direct-API or legacy cohort bypass found during qualification needs a separately scoped correction. No additional migration is indicated for the three anonymous grants.

[Baseline thread body](../../supabase/migrations/20260713034644_remote_production_baseline.sql#L22197) · [Baseline single and batch bodies](../../supabase/migrations/20260713034644_remote_production_baseline.sql#L22368) · [Migration 1 revocation](../../supabase/migrations/20261119120000_chat_conversation_authority.sql#L16) · [Migration 4 write authority](../../supabase/migrations/20261119123000_chat_message_write_authority.sql#L5) · [Migration 5 canonical/legacy protections](../../supabase/migrations/20261119124000_chat_canonical_receipts.sql#L142)

### Disposable fixture verification

The approved local check reused the certified schema-only PostgreSQL 17.6 catalog and pinned cached Docker image. The fixture had network mode `none`, no published ports or persistent mounts, a read-only root, and a private temporary filesystem for PostgreSQL. It loaded synthetic rows only. The harness compared current SC05 definition fingerprints, checked anonymous behavior before any proposed migration, applied the inherited relationship prerequisite and all 12 frozen migrations inside this fixture, and repeated the three permission and invocation checks. The fixture was stopped and retained at exit. No other Docker resource was changed.

- Three baseline digest matches and three before/after anonymous invocation pairs passed. All authenticated and service-role grants, integer result types, definer ownership, and definition digests remained consistent. Across the combined fixture the intended changed privilege is anonymous EXECUTE.
- Conversation authority suite passed. Canonical receipts passed **45** assertions and mutation feed passed **35**, with zero skips. Guarded normal discovery and private replay privileges passed **6** assertions, overlapping-commit horizon passed **2**, and **22/22** selected API signatures were preserved.
- The ordinary client calls authenticated `rpc_chat_mutation_page(text,text,integer)` in a compatible segment 1. Canonical receipt acknowledgement and private seen/unread have independent owner-scoped APIs. Migration 1's narrower EXECUTE does not interrupt guarded v1. This fixture tested normal generation discovery. No recovery activation was performed.

[Fixture runner](../../.tmp/chat-m1-13a-evidence-reconciliation/run-legacy-rpc-fixture.cjs) · [Fixture log and actual test results](../../.tmp/chat-m1-13a-evidence-reconciliation/fixture-run.log) · [Isolation and command receipt](../../.tmp/chat-m1-13a-evidence-reconciliation/normal-sql-candidate/commands.jsonl) · [Ordinary client v1](../../lib/chat/sync/chat-owner-mutation-sync.ts#L45)

## Deployment dependencies

The observed empty candidate prefix requires the entire ordered chain if separately approved. Migrations 1–4 establish conversation, attachment, relationship and direct-write authority. Migration 5 establishes canonical receipts. Migrations 6–9 cover media publication, v1 mutation/private seen, terminal authority and the seven-day decision clock. Migration 10 seeds normal state and guards v1; 11 and 12 remain inert in intact segment 1. Confirm named migration-operator authority, lock window, scoped cohort containment, and stage isolation before writes. Hold Chat through the database-first rollout and metadata readback. Then deploy only the separately approved compatible core bundles in order, guarded send, finalizer, atomic consume.

| Edge dependency | SC03 version / JWT | Database and release gate |
| --- | --- | --- |
| `private-message-guard-send` | v42 / On | Migrations 3–4, guarded core deployment first |
| `chat-attachment-finalize` | v62 / On | Migrations 2–3, 6, 8–9, guarded photo/publication and terminal outcomes |
| `chat-attachment-consume` | v38 / On | Migration 2 and inherited claim contract, atomic view-once |
| `chat-attachment-retention` | v38 / On | Migrations 2, 6, 8 and inherited cleanup. Keep unscheduled. Existing cron secret alone does not satisfy the JWT gateway. |
| `moderation-evidence-retention` | v38 / Off | Migrations 8–9 and inherited worker authorization. The active stage schedule needs artifact and migration 9 claim/168-hour cutoff compatibility proof before database writes. |
| `push-notifications` | v29 / Off | Migrations 5, 7 and inherited push provenance and worker verification. Separate shared worker qualification. |

All six version IDs and JWT modes are retained metadata. Immutable candidate, active and forward-repair bundle provenance and resolved external bytes remain open. The frozen manifest includes a floating push dependency selector, so local SHA-256 values cannot close this gap. Confirm hosted Auth issuer, callbacks and provider bindings; stage-only Expo, APNs and FCM routing and signed device provenance remain separate. Keep unresolved historical recipient bindings and pending legacy view-once uploads denied or quarantined. Runtime testing of legacy paths, push and exact signed binaries requires separate approval. Recovery activation and production remain outside scope.

[Full ordered chain and staged stop conditions](chat-m1-13-staging-continuity-preflight.md#c-ordered-migration-compatibility) · [Six Edge artifact manifest](../../.tmp/chat-m1-11-staging-operational-readiness/edge-artifact-manifest.json) · [Current scheduler metadata](chat-m1-13-staging-continuity-preflight.md#d-edge-artifacts-and-workers)

## Minimum evidence for the staging decision

Supply one redacted evidence packet for **`betweener-staging`, ref `xsgzxadwuxuziubglvps`, branch `main`**. The completed status of the 20 November physical backup is already recorded.

1. **Lineage** · Show the exact target identity and any available restore, PITR, clone or branch-replacement history. Add a dated operator attestation covering project bootstrap or the last independently verified target initialization through the evidence cutoff. Include dashboard, API/support and internal change records for replacement, rewind, reseed and logical imports affecting Chat or feed data. For each event give UTC time, category, affected target and outcome. Separate target replacement from a clone that only used staging as its source. State the review window, evidence source, known gaps, signer role and UTC timestamp. State explicitly if no target-affecting events were found.
2. **Backup and risk** · State the planned UTC change cutoff. Confirm the selected point's eligibility through that cutoff and its expiry or applicable retention. Provide a newer completed point only if the recorded point is stale at the cutoff. Record the existing recovery prerequisite or the Owner's explicit synthetic-data recovery-risk decision, covering database and Storage object loss, downtime, and the approved stop or forward-repair procedure. Use redacted evidence and leave the Restore action untouched.
3. **Execution gates** · Close the outstanding operator and scoped cohort checks, stage Auth and push isolation, immutable Edge bundle and active moderation worker compatibility, and historical media restrictions listed above. Keep attachment retention unscheduled. Record the hosted legacy-RPC runtime and signed-device checks as separate synthetic qualification gates.

Limit the packet to redacted metadata and an attestation. Exclude credentials, tokens, private rows and object contents. If a provider confirmation is later needed, request authorization for that exact metadata read separately. **Deployment remains blocked.** This update used the Owner's screenshot observations and existing local reports. No hosted query, restore, deployment or product-code change was performed. Candidate writes, Edge deployment, device and push tests or restoration each require separate approval.
