# Chat M1.6 Integrated Foundation Certification

**Verdict: FAIL.** The combined migration chain and the main candidate text and photo workflows passed isolated checks. Two client defects remain. Thread hydration can hide a durable pending message, and an authoritative consent denial can leave a draft queued for automatic retry. An unchanged 1.1.1 population also cannot move to the full proposed backend in one backend-first cutover.

Certification was local on 19 November 2026. Hosted staging, hosted production, installed binaries, and physical iOS and Android devices remain unverified. No hosted or device action was performed. The findings below require separate authorization for product changes and release execution.

## A. Baseline and implementation inventory

- Repository branch `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`. Baseline captured at `2026-11-19T18:04:52.495Z`, with 101 dirty or untracked paths, zero staged changes and a clean `git diff --check`. The local candidate is the captured working tree plus HEAD.
- The [baseline manifest](../../.tmp/chat-m1-6-certification/baseline-20261119T180452495Z-71880.json) records Git status and SHA-256 for each available file at that baseline, including 15 retained Chat 360° artifacts. Section K lists the exact paths. The retained audit includes selective backend catalog exports, production Edge v35 source copies, media and UI reproduction findings and original test logs. These establish point-in-time observations. Installed app behavior, complete production catalog and current hosted state require separate evidence. The reviewed historical 1.1.1 source is `ac672bd796c5e42f174e5be5a736af5eee85c66f`.
- The five accepted local engineering reports are [M1.1 integrity](chat-m1-1-message-integrity.md), [M1.2 authorization](chat-m1-2-authorization-privacy.md), [M1.3 receipts](chat-m1-3-canonical-message-receipts.md), [M1.4 media](chat-m1-4-photo-media-compatibility.md) and [M1.5 offline sync](chat-m1-5-offline-sync-recovery.md).
- The artifact includes no native or package manifest changes. Relevant existing manifest versions are Expo ~57.0.32, React Native 0.86.3, Expo SQLite ~57.0.4, FileSystem ~57.0.5, Crypto ~57.0.4, Notifications ~57.0.25, NetInfo 12.0.1, Supabase JS 2.119.0, TUS ^4.3.1 and MMKV ^4.3.2. Native packaging remains a separate check.

| Milestone | Implementation and overlap |
|---|---|
| M1.1 | UI and quick reply call the same durable enqueue, writing the pending message and operation in one SQLite transaction. Outbox ownership is persisted and session generation fences dispatch and settlement. The composer was exercised through source-level and React Native interaction fixtures. |
| M1.2 | Four migrations fence conversation projections, attachment authority, mutual consent and canonical writes. Guarded message submission and media publication call these authorities. The account-retained SQLite outbox can encounter consent changes after local acceptance. |
| M1.3 | A separate recipient receipt projection supplies Delivered and public Read. The candidate push worker updates transport state independently. The server role and receipt RPCs are reused by M1.5. |
| M1.4 | The finalizer and immutable publication helper validate uploads, client contract, approved media references and canonical identity. TUS settlement, its base SQLite outbox operation and the approved canonical replay path share the retry identity. |
| M1.5 | The outbox drains up to four pages of 25 per pass and schedules further eligible work. SQLite v11 applies account-scoped canonical mutations and the cursor together. The client uses timestamp plus ID for history and UUIDs for new message identities. Private seen state is separate from shared Read. A separate local hydration helper still compares legacy IDs across both authors. |

## B. Integrated architecture and findings

1. The composer queues the message and operation together. A successful enqueue establishes durable pending state, while the outbox claims work for the active owner and foreground lifecycle. The SDK client or media transport rechecks session identity before sensitive work and again before applying the result. Canonical sent state is grounded in server persistence and replay of the sender's stable client ID.
2. The guard and authoritative SQL check participant identity, mutual consent and bilateral blocks for new sends. A photo or album may use a staging upload and moderation receipt. Finalization writes the canonical message and attachment bindings together, with a stable retry key. A successful transport or staged file does not imply publication. Retained media reads require current authoritative binding, including the view-once claim path.
3. The recipient synchronizes the canonical message through the owner-scoped feed. Recipient acknowledgement can establish Delivered. An eligible view establishes private seen state, and a permitted authenticated read acknowledgement establishes public Read. Neither the push worker's provider result nor presence or typing constitutes evidence.
4. Each feed page uses the server's XID and event cursor. The snapshot horizon withholds later commits while earlier transactions can still commit ahead of them. SQLite advances the cursor with the local changes. Client history uses `(created_at, id)`; duplicates and out-of-order updates do not replace a newer canonical projection. Long open transactions can delay synchronization and growing feed storage requires an operational budget. [PostgreSQL snapshot and transaction functions](https://www.postgresql.org/docs/17/functions-info.html)

### D1. Pending message hidden by a peer's legacy client ID

**Confirmed, high severity, blocks local certification.** The actual thread hydration path suppresses an optimistic row if any canonical row has the same client message ID, without first matching author identity. The backend allows the same client ID for different senders. Historical timestamp-derived IDs remain supported even though new IDs use UUIDs. [Hydration call site](../../lib/chat/hooks/use-chat-thread-local-state.ts#L77) · [Reconciliation helper](../../lib/chat/message-list-reconciliation.ts#L149) · [Database uniqueness scope](../../supabase/migrations/20260713034644_remote_production_baseline.sql#L33209)

The synthetic fixture preserves an outgoing pending photo and adds a canonical peer message with the same legacy ID. Thread hydration renders only the peer message. The corresponding same-author canonical message still correctly replaces its pending row. The test supplied the original pending row on both runs. SQLite data loss and submission loss were not demonstrated. A hidden send can still drain, and the user may manually resend after seeing it disappear. [Regression fixture](../../__tests__/chat-m1-6-hydration.certification.cjs) · [Failing evidence](../../.tmp/chat-m1-6-certification/hydration-certification-20261119T180452495Z-initial.log)

Separate correction milestone: scope optimistic/canonical reconciliation to the thread, sender and stable client ID, preserve distinct messages and recheck same-author replay and legacy hydration across restarts.

### D2. Terminal consent denial becomes a retryable queued send

**Confirmed, high severity, blocks local certification.** In the client integration runner, the real composer enqueues offline under a valid session. After reconnect, the installed SDK invokes the synthetic endpoint with the exact backend response contract, HTTP 403 with `code: MESSAGING_BLOCKED`. The outbox handles the SDK's HTTP error before the typed response classification. The operation stays `queued` as `send_failed` with a scheduled retry deadline. The expected result is a visible, durable, terminal failure with the consent reason and no automatic retry. The original content survives, and the combined SQL suite separately proves the backend denies publication. No authorization bypass or content loss was demonstrated. [Client reproduction](../../__tests__/chat-message-integrity.regression.test.cjs#L747) · [Guard response](../../supabase/functions/private-message-guard-send/index.ts#L232) · [Client SDK handling](../../lib/chat/outbox/chat-outbox-service.ts#L677) · [Client retry decision](../../lib/chat/outbox/chat-outbox-service.ts#L874) · [Failing run](../../.tmp/chat-m1-6-certification/20261119-181529-877-client-lifecycle-all.log)

Separate correction milestone: classify authenticated guard denials at the owned SDK boundary, retain the draft with a terminal reason and no retry deadline, and preserve bounded retry and original identity for network and server transient failures.

### R1. Previous-account attachment cache residue

**Open defensive finding, retained synthetic evidence.** A pending signed-media download can finish after logout cleanup lists cached files, and recreate the previous owner's plaintext cache file and manifest entry. Current source retains the same download completion and cleanup ordering. The retained run proved local residue. No disclosure through the next account's UI was demonstrated. The related image and video stores have analogous ordering to review. [Retained media findings](../../.tmp/chat-production-audit-20261119/media-findings.json#L75) · [Attachment file store](../../lib/offline/attachment-file-store.ts#L139) · [Logout cleanup](../../lib/auth-context.tsx#L1793)

Separate correction milestone: retire stale download leases and ensure completion releases or deletes any temporary output after an account change. Qualify cleanup on both platforms under process death and storage pressure.

## C. Combined migration verification

The runner restored the **schema and roles from the pre-milestone local database** into a fresh PostgreSQL 17.6 container from the installed Supabase 17.6.1.003 image. The disposable container used `--network none` and `--pull=never`. It excluded cron, GraphQL and publication/subscription definitions and seeded synthetic users and relationships. The schema artifact SHA-256 was `d7e10a29ffe9eac258fe38d781a7b398bc3f99dca5fa30e1c60e93c1b2c74517`. Catalog restore, migration application, seed and assertions ran without manual database changes.

| Order | Migration | Dependency or certification point |
|---|---|---|
| Prerequisite | `20261028064220_relationship_acceptance_authority.sql` | Builds and verifies mutual acceptance proofs for guarded paths. Direct legacy writes need a compatibility decision. |
| 1 | `20261119120000_chat_conversation_authority.sql` | Rebuilds invalid derived conversation summaries, curtails client privileges and applies participant-scoped visibility. |
| 2 | `20261119121000_chat_attachment_authority.sql` | Depends on baseline storage and media publication schema. Canonical ownership supplies retrieval authority. |
| 3 | `20261119122000_chat_relationship_authority.sql` | Requires the mutual-acceptance prerequisite. Aligns new message and media publication permission. |
| 4 | `20261119123000_chat_message_write_authority.sql` | Protects server-owned identity and metadata and reuses the prior relationship and participant checks. |
| 5 | `20261119124000_chat_canonical_receipts.sql` | Adds narrow receipt-role ownership and authenticated acknowledgement authority. Qualify the target migration executor's role and schema privileges first. |
| 6 | `20261119125000_chat_media_publication_recovery.sql` | Requires the staging media policy, moderation receipts and the M1.2 authorities. Adds exact replay and guarded retention decisions. |
| 7 | `20261119126000_chat_mutation_feed.sql` | Tracks canonical metadata and receipts and keeps private seen owner-scoped. The feed dependency is downstream of M1.2–M1.4. |

**Local migration chain PASS.** All seven migrations applied in order. Nineteen selected function signatures remained present. RLS and RPC tests exercised participant, owner, identity, consent and blocking checks. The integrated suite used canonical submission replay, receipt monotonicity, media authorization and mutation replay in the same database. Separate real overlapping transactions tested the commit horizon. Privilege and RLS replacement, derived projection repair and new roles/triggers change the forward state. No table or column removal, truncate, historical ID rewrite or file deletion was found in this seven-migration chain. Application of the chain and executing the retention worker have different consequences.

**Exact production baseline BLOCKED.** The audit retained a filtered schema/ledger readback and v35 source, with no complete production catalog, grants, role ownership, published subscriptions, data inventory or worker schedule. The production ledger slice omits `20260915131000_v1_2_media_publication_boundaries`, `20260919120000_chat_album_cancellation_staging_hardening`, `20260921120000_chat_image_moderation_receipts`, `20260921123000_chat_media_publication_provenance` and `20260922100000_chat_image_album_rate_limit`. The retained staging ledger includes them and its bucket snapshot includes `chat-attachment-staging-v1-2`. The production slice shows only `chat-media`, `voice-messages` and `view-once-moderation` for this review. Reconcile each prerequisite against a fresh separately authorized metadata inventory. In particular, qualifying the older v1.2 media publication boundary must happen before the tighter M1.2 policy it could replace. The PostgreSQL harness cannot establish hosted PostgREST routing, Storage policies as exercised through the API, scheduler or Realtime behavior. [Retained catalog evidence](../../.tmp/chat-production-audit-20261119/backend-findings.json) · [Final migration run](../../.tmp/chat-m1-6-certification/migration-integrated-575bacd6fe3e4ae89803cc7466aec00a.log)

## D. Cross-milestone regression results

Client integration uses the actual composer, outbox, SDK call boundary, sync and SQLite repository with synthetic Auth/HTTP responses and local SQLite. PostgreSQL independently executes the real SQL authority against the same lifecycle assumptions. This covers both layers and their tested contracts. A full native client → Edge network → PostgREST/Realtime run remains outstanding.

| Scenario | Local result and evidence |
|---|---|
| Account switch during upload | **PASS** at the client boundary. Starting TUS under A and switching account before the next asynchronous step keeps A's pending operation and prevents publication or settlement under B. |
| Logout during pending acknowledgement | **PASS** for client generation fencing. The receipt suite fences in-flight delivery settlement across owner change; the UI fixture fences a late successful read response after logout. |
| Network failure after canonical persistence | **PASS** across synthetic client transport and actual SQL. The durable operation retains the original ID; canonical replay returns one persisted row. |
| Attachment publication response loss | **PASS** across outbox, synthetic finalizer and SQL replay. Restart reconciles the existing canonical publication and its exact immutable attachment set. |
| Consent revoked during offline retry | **FAIL** across the tested boundary. PostgreSQL rejects publication, while the SDK/outbox applies a retryable queue state instead of a terminal failure. See D2. |
| Block arrives before publication | **PASS** in finalizer and combined SQL fixtures. No canonical publication proceeds while blocked; current mutual consent is required after unblock. |
| Restart with 100 queued messages | **PASS** in the actual SQLite client harness. Concurrent drain attempts settle one operation per logical message across tied ordering and reopen. |
| Concurrent sends at identical timestamps | **PASS** for queue and tuple history order. **FAIL** for hydration when authors share a legal legacy client message ID, D1 above. |
| Disconnected edits and deletions | **PASS** in combined SQL and synthetic owner worker. Edits and tombstones arrive after the saved cursor; replay does not resurrect deleted content. |
| Duplicate/out-of-order events | **PASS** for synthetic event processing and SQL cursor visibility. Live mixed-client Realtime transport is **NOT VERIFIED**. |
| Read acknowledgement while offline | **PASS** for avoiding inferred acknowledgement. An eligible connected view can submit later. Durable retry after leaving the screen is **UNSUPPORTED** in the current implementation. |
| Private seen without public Read | **PASS** for owner-only seen state, unchanged peer public Read and candidate inbox unread convergence. Legacy and push badge reconciliation remains **BLOCKED**. |
| Legacy receipt history | **PASS** for preserving legacy status fields while excluding untrusted delivery hints from canonical receipts. Evidence-free legacy messages remain Sent in the candidate. |
| Media cancellation and cleanup | **PASS** for prepublication cancel/replay, expired candidate uploads and retaining ambiguous historical objects in SQL and media fixtures. Hosted retention-worker scheduling remains **NOT VERIFIED**. |
| Stale authenticated session | **PASS** for owner/generation checks on client dispatch/receipt and authenticated participant checks in SQL. Device-side auth refresh remains **NOT VERIFIED**. |
| Pending view-once expiry | **PASS** for candidate rejection of synthetic expired receipts before publication. Unexpired pre-cutover v35 pending media fails candidate provenance validation. See blocker C. |
| Historical attachments without proven binding | **PASS** for refusing unauthorized retrieval and preserving ambiguous bytes in local tests. A supported recovery path for real history is **BLOCKED** on authoritative metadata and approval. |

### Executed checks

Node and Jest checks used the repository's offline guard and synthetic data. The test groups overlap, so the counts should not be added together.

| Command or group | Result | Evidence |
|---|---|---|
| `npm.cmd run test:chat-logic` | 233 passed | [Chat logic](../../.tmp/chat-m1-6-certification/chat-logic-20261119T180452495Z-initial.log) |
| M1.1–M1.5 supplemental Node group. Exact file list in the command appendix. | Baseline 179 passed. Final 183 passed, 1 failed, no skips. The only failure was D2. | [Baseline](../../.tmp/chat-m1-6-certification/foundation-node-20261119T180452495Z-initial.log) · [Final](../../.tmp/chat-m1-6-certification/foundation-node-20261119T180452495Z-final.log) |
| `npm.cmd run test:rn -- --runTestsByPath __tests__/chat-attachment-lifecycle.interaction.test.ts __tests__/chat-attachment-policy.test.ts` | 2 suites, 13 passed | [React Native](../../.tmp/chat-m1-6-certification/rn-chat-20261119T180452495Z-initial.log) |
| `node scripts/test-chat-authorization-local.cjs --integrated-certification` | 19 selected signatures, three manual M1.2 suites and 215 numbered assertions. The latter include 27 attachment, 45 receipt, 57 media, 35 mutation, 49 integrated and 2 concurrent assertions. No skips. | [Combined SQL](../../.tmp/chat-m1-6-certification/migration-integrated-575bacd6fe3e4ae89803cc7466aec00a.log) |
| `node --test __tests__/chat-message-integrity.regression.test.cjs` | Original suite 46 passed. Three added scenarios passed in the targeted rerun. Both full extended runs had 49 passed and 1 failed. Product defect D2. | [Original](../../.tmp/chat-m1-6-certification/20261119-180518-420-client-lifecycle-original.log) · [Targeted rerun](../../.tmp/chat-m1-6-certification/20261119-181346-387-client-lifecycle-three-scenarios-rerun.log) · [Full extended run](../../.tmp/chat-m1-6-certification/20261119-181529-877-client-lifecycle-all.log) · [Network-guarded rerun](../../.tmp/chat-m1-6-certification/client-lifecycle-20261119T180452495Z-guarded-final.log) |
| `node --test __tests__/chat-m1-6-hydration.certification.cjs` | 1 passed, 1 failed. Product defect D1. | [Hydration](../../.tmp/chat-m1-6-certification/hydration-certification-20261119T180452495Z-initial.log) |
| `node --test __tests__/chat-m1-6-read-ui.certification.cjs` | 2 passed | [Read UI](../../.tmp/chat-m1-6-certification/read-ui-20261119T180452495Z-initial.log) |
| `node --test __tests__/chat-photo-finalizer-compatibility.regression.test.cjs __tests__/chat-push-receipt-separation.regression.test.cjs` | 19 passed, includes pending v35 and expiry scenarios | [Edge and push](../../.tmp/chat-m1-6-certification/finalizer-push-20261119T180452495Z-m16.log) |
| `npm.cmd run typecheck` | Exit 0 | [TypeScript](../../.tmp/chat-m1-6-certification/typecheck-20261119T180452495Z-initial.log) |
| Scoped ESLint on captured app/Chat/related baseline TS, TSX, CJS files | Exit 0. Edge Deno files were exercised through the handler model; this is app lint. | [Baseline lint](../../.tmp/chat-m1-6-certification/lint-baseline-20261119T180452495Z-initial.log) |
| Scoped ESLint on the five JavaScript certification fixtures and runner paths | Exit 0 | [Certification lint](../../.tmp/chat-m1-6-certification/lint-certification-20261119T180452495Z-final.log) |
| `npm.cmd run test:chat-media-rejection`, `test:chat-bubble-frame` | 4 and 6 passed respectively | [Media rejection](../../.tmp/chat-m1-6-certification/chat-media-rejection-20261119T180452495Z-final.log) · [Bubble frame](../../.tmp/chat-m1-6-certification/chat-bubble-frame-20261119T180452495Z-final.log) |
| `npm.cmd run test:vibes-logic`, `test:intent-logic`, `test:liveness-logic` | 56, 2 and 6 passed respectively | [Vibes](../../.tmp/chat-m1-6-certification/vibes-logic-20261119T180452495Z-initial.log) · [Intent](../../.tmp/chat-m1-6-certification/intent-logic-20261119T180452495Z-initial.log) · [Liveness](../../.tmp/chat-m1-6-certification/liveness-logic-20261119T180452495Z-initial.log) |

**Earlier attempts preserved.** The first SQL launch hit the Windows Docker sandbox boundary, then used approved local Docker access. The first combined SQL attempt had a fixture collision with the M1.2 conversation test's expected empty pair. Giving historical fixtures a separate synthetic pair resolved that error. [Initial Docker launch](../../.tmp/chat-m1-6-certification/migration-baseline-441599ea219949079da22b30dbcbbedb.log) · [Docker diagnosis](../../.tmp/chat-m1-6-certification/migration-docker-sandbox-diagnostic-0f2a732b40ed4f4a808fa353f6edd77b.log) · [First combined SQL run](../../.tmp/chat-m1-6-certification/migration-integrated-760bf6bc7c464aa98b5ddd33602f4ed4.log)

The initial JS extension also exposed harness issues with retry time, an incomplete auth seam, a publication interruption simulation and a diagnostic query limit. Later fixture runs tightened those seams. The hydration failure remains a product result. [First JS run](../../.tmp/chat-m1-6-certification/20261119-181013-366-client-lifecycle-integration-first.log) · [Retry rerun](../../.tmp/chat-m1-6-certification/20261119-181040-826-client-lifecycle-integration-rerun.log) · [Diagnostic run](../../.tmp/chat-m1-6-certification/20261119-181135-798-client-lifecycle-integration-diagnostic.log) · [Session rerun](../../.tmp/chat-m1-6-certification/20261119-181221-976-client-lifecycle-integration-session-rerun.log) · [Three-scenario first run](../../.tmp/chat-m1-6-certification/20261119-181313-005-client-lifecycle-three-scenarios.log)

The full repository suite was outside the locally vetted command set because it contains native/build and subprocess/provider paths. The retained Chat 360° runs recorded unrelated Circle React Native failures (15 failed and 481 passed) and Connect/Metro Node failures (23 failed and 2,609 passed overall). They were not rerun in M1.6. [Retained RN run](../../.tmp/chat-production-audit-20261119/rn-tests.log) · [Retained Node run](../../.tmp/chat-production-audit-20261119/node-regressions.log)

## E. Mixed-version compatibility matrix

Each PASS below is for the stated local contract.

| Client and backend | Scope | Status |
|---|---|---|
| Installed 1.1.1 + existing production backend | Full installed-binary operation on retained production contracts | **NOT VERIFIED**. Archived source and selected catalogs provide point-in-time contract evidence. |
| Legacy single-photo wire + v35 and proposed finalizer | Exact synthetic supported legacy single-photo contract with authorized, bound media | **PASS**. Candidate handler preserves the compatible shape. This does not qualify an entire installed client. |
| Installed 1.1.1 + complete upgraded backend | Legacy profile-signal write and push registration | **FAIL**. Direct match DML and five-argument push registration conflict with the hardened authorities. |
| Historical 1.1.1 Intent acceptance RPC + upgraded DB | Pre-existing valid decision-RPC workflow | **PASS** for the proven SQL acceptance path. Install-level routing and follow-on UI remain **NOT VERIFIED**. |
| Candidate 1.2.0 + production v35 finalizer | Photo preflight and staging upload | **FAIL**. v35 rejects the new operation; its upload contract also differs. |
| Candidate 1.2.0 + pre-M1.5 backend | Durable edit, deletion and reaction reconnection | **UNSUPPORTED**. Legacy timestamp catch-up cannot certify this guarantee. |
| Candidate 1.2.0 + proposed integrated foundation | Ordinary text, bound photo and owner-scoped receipts | **PASS** in the covered happy paths. **FAIL** for full certification because of D1 and D2. |
| 1.1.1 and candidate 1.2.0 mixed with upgraded backend | Durable offline mutation replay and ordered live Realtime | Durable convergence on 1.1.1 **UNSUPPORTED**. Live mixed version **NOT VERIFIED**. |
| Legacy 1.1.1 client + any compatible backend | Canonical-only delivery ticks | **UNSUPPORTED** in the existing client. Its display logic can still infer legacy ticks. Candidate sender plus legacy-only recipient can legitimately remain Sent. |
| Proven historical binding + proposed backend | Exact owner, participant and object lineage | **PASS** in local retrieval and retention fixtures. Ambiguous binding **BLOCKED** pending approved data assessment. |
| In-flight v35 view-once + candidate finalizer | Resume uncommitted legacy encrypted path | **FAIL**. Previously completed canonical replay **PASS** where exact publication identity is verified. |
| Candidate private seen + legacy unread or current push counters | Read-sharing toggle, badges and cross-device reconciliation | **BLOCKED**. Keep the preference gated. |
| Candidate staging variant + provenance registration | Versioned registration and hardened worker | **PASS** for the local contract. Installed staging registration and delivery **NOT VERIFIED**. |
| 1.1.1 or candidate 1.2.0 production variant + strict provenance | Push registration | **FAIL**. Both production paths use the legacy five-argument call. |

**Backend-first decision.** The compatible finalizer protocol can be qualified before enabling candidate photo sending. Promoting the entire hardened backend ahead of unchanged installed clients would break legacy profile-signal acceptance and, with strict provenance enabled, legacy production push registration. A release floor must cover authoritative acceptance, canonical receipt display and production-capable v2 registration, or each remaining capable legacy workflow must be individually qualified. The current 1.2.0 production variant lacks the required push registration path.

## F. Security and privacy invariant verification

| Invariant | Verified boundary | Remaining gap |
|---|---|---|
| No visible queued state before commit | Atomic SQLite and failure/quarantine fixtures cover durable enqueue, quick reply and retained composer state. | D1 hides a row after durable enqueue through a different read-model path. |
| Originating account owns dispatch and settlement | Generation/owner checks, same-account queue recovery and cross-account TUS/receipt scenarios pass. | R1 retains previous-account local media after cleanup in one prior synthetic race. |
| Private conversation and media authorization | Combined SQL covers participants, mutual consent, bilateral block, immutable identity and bound attachment access. | D2 misclassifies a terminal consent denial on the client. Exact production grants, signed URL lifecycle and ambiguous historical metadata are unverified. |
| Authoritative receipt provenance | SQL rejects sender acknowledgements and direct receipt forgery. Candidate push and recipient suites separate transport, canonical delivery, private seen and public Read. | Installed 1.1.1 ticks and legacy worker fields are mixed-client blockers. |
| Convergent mutations without visibility leaks | SQL owner scope, tombstones, duplicate replay, XID horizon and SQLite cursor atomicity pass. | Realtime resubscription, long open transaction behavior under load and legacy offline convergence need qualification. |
| Durable media publication and retention | Moderation, exact owner/path proof, idempotent publication and preservation of uncertain historical media pass locally. | Pending v35 and historical remedy need data assessment, policy decision and rehearsal. |

## G. Release blockers and decisions

| Gate | Exact finding and impact | Safest remedy and remaining proof | Promotion consequence |
|---|---|---|---|
| A. Legacy direct match | **FAIL.** 1.1.1 profile-signal acceptance can mark a signal responded and then attempt direct `matches` writes. The prerequisite revokes that authority and requires verified acceptance. Another legacy profile path tries its match write before marking the response. The older ordinary Intent decision RPC already has an authorized server path. Signal users could see incomplete acceptance or lose access to an expected chat. [Acceptance authority](../../supabase/migrations/20261028064220_relationship_acceptance_authority.sql#L200) | Require the authoritative client flow or an approved reconfirmation path for prior responses. Test all acceptance entry points with both approved binary variants and separate pending/accepted cases. | Blocks mixed-version staging certification and an unchanged backend-first production rollout. |
| B. Historical media lineage | **BLOCKED.** Candidate retrieval requires canonical object and participant provenance or independent exact binding. Some legacy history has unverified recipient binding. Loosening the lookup could expose private media. Strict access can make unresolved historical media unavailable. [Attachment authority](../../supabase/migrations/20261119121000_chat_attachment_authority.sql#L75) | Use approved metadata-only counts, verified independent bindings and a permission-preserving backfill where proven. Retain ambiguous bytes and define controlled restriction and user recovery. | Blocks affected production legacy media support. Prove staged policy and restriction cases before staging certification. |
| C. Pending production view-once v35 | **FAIL.** v35 used a receipt-derived encrypted path. The candidate requires matching approved content-addressed provenance and returns `409 view_once_media_provenance_unavailable`. Canonical completed replay is checked first. Uncommitted media can remain pending across cutover. [Candidate finalizer](../../supabase/functions/chat-attachment-finalize/index.ts#L1294) · [Retained v35](../../.tmp/chat-production-audit-20261119/deployed-production/functions/chat-attachment-finalize/index.ts#L444) | Inventory pending/expired receipts with approved access, stop admitting the old contract at the boundary agreed for cutover, drain or deliberately retire incomplete work, and authorize re-selection only after exact canonical lookup. Preserve view-once claim and cleanup rules. | Blocks candidate finalizer production cutover until disposition is agreed. Rehearse pending, consumed and expired cases in staging. |
| D. Candidate photo versus v35 | **FAIL.** v35 returns `400 invalid_attachment_request` for `moderate_image_batch` and lacks the candidate staging upload contract. Photo sends can stop at preflight. | Deploy the compatible dual-contract finalizer only after its DB and storage prerequisites; require both protocol smoke tests before candidate photo traffic. | Blocks targeting v35 with candidate photo enabled and blocks staging photo certification until the compatible handler is qualified. |
| E. Inferred delivery ticks | **FAIL** for canonical-only experience on old binaries. 1.1.1 can promote a tick from local signals. v35 records legacy delivery on a push ticket. The candidate uses separate evidence and a recipient that never authenticates a canonical acknowledgement leaves the message legitimately Sent. [Retained push v35](../../.tmp/chat-production-audit-20261119/deployed-production/functions/push-notifications/index.ts#L619) | Require the candidate UI for the canonical experience; qualify mixed-version semantics explicitly. Consider a separately authorized minimal worker bridge for stopping legacy receipt writes when production window requires it. Historical provider fields must not become canonical proof. | Blocks canonical receipt claims on mixed old UIs and an end-to-end receipt promotion gate. |
| F. Read sharing and unread badges | **BLOCKED.** Candidate inbox counts private seen, while old inbox and current push counts still use `is_read`. An offline view that ends before reconnect may require another eligible view. Gating public read sharing protects opt-out semantics. [Push count](../../supabase/functions/push-notifications/index.ts#L234) | Keep the toggle off. Qualify read opt-out and badge/inbox convergence across push, devices and legacy versions before an approved enablement. | Blocks enabling the preference and making badge parity claims. Staging certification may test the safe default. |
| G. Realtime mutations | **UNSUPPORTED** for 1.1.1 offline mutation convergence. Timestamp-only catch-up misses old edits and timestamp-tied pagination can omit items. Mixed-version live Realtime remains **NOT VERIFIED**. | Establish minimum version for durable offline convergence. On staging verify order, deduplication, deletes and receipts across disconnected candidate devices alongside the approved old-client compatibility subset. | Blocks offline parity claims for 1.1.1 and mixed-client staging certification until smoke and device evidence exists. |
| H. Push registration and provenance | **FAIL.** 1.1.1 and the 1.2.0 production variant call the old five-argument RPC. Provenance enforcement revokes it and quarantines unqualified registrations. Candidate staging calls v2. The old worker does not enforce the replacement provenance contract. Shared project identity alone does not establish environment isolation. [Registration routing](../../lib/notifications/push.ts#L381) · [Push SQL boundary](../../supabase/migrations/20261006150000_push_environment_provenance_hardening.sql#L288) | Qualify a production-capable v2 build, environment-specific credentials/installation IDs and qualified re-registration before enabling enforcement. Preserve existing tokens until an authorized disposition, without deriving provenance from assumptions. | Blocks strict push production cutover and full backend-first compatibility. Candidate staging v2 still needs isolated real push tests under separate authorization. |

D1 and D2 block integrated promotion. R1 requires a separate corrective decision and device acceptance before a privacy-certified production claim.

## H. Physical-device certification checklist

**DEVICE NOT VERIFIED.** Execute under separate approval using one physical iPhone and one physical Android, distinct synthetic A and B accounts, plus synthetic C for account switching and nonparticipant checks. Sequentially use A on the second device for same-account convergence. Record binary version, commit/build profile, OS version, per-device native identifier, staging project, network state, timestamps, cursor, client and canonical ID, and redacted evidence for each observed state. Test candidate-to-candidate and each approved old/new pair. Use signed staging-targeted binaries or a qualified staging equivalent of 1.1.1. An installed production app must never be pointed at staging through a shared configuration change.

| Run | Steps and expected result |
|---|---|
| Device and identity | Verify platform permission states and environment-specific project, registration and account identifiers. Send A→B both ways. Confirm queued/sending while timing conditions apply, canonical Sent after persistence, Delivered only after authenticated recipient sync and Read only after eligible view. Repeat with peer online/typing without receipt. |
| Airplane mode and termination | Queue text and media, toggle airplane mode mid-send and force-stop before reconnect. Relaunch, verify retained drafts, one canonical row per ID after recovery, then repeat with 100 queued sends and a process restart. Pause/restore data during reconnect and duplicate taps. |
| Account isolation | Pause A on upload, receipt and media download. Logout, sign in as C, reopen, reconnect and return to A. Check that work resumes only for A and local downloads cannot recreate A's files after cleanup. Confirm nonparticipants cannot view B's conversation or retrieve media. |
| Background and push | Exercise foreground active/inactive chat, background and killed app, denied permissions followed by recovery, tap/deep-link into the correct authenticated account, stale token and app-account switch. Confirm one eligible notification and reconcile badge counts. Capture delivery receipts separately from provider push results. |
| Seen and read | View offline, navigate away, reconnect and view again. Test same-account second device, privacy-safe default, notification badges and opt-out only in an authorized staging test configuration. Verify private seen effects stay account-scoped and public Read follows policy. |
| Native media | Interrupt single photo, album TUS, view-once prepublication and voice send with bandwidth loss, process death, cancellation and expired access. Simulate constrained storage using device-safe synthetic files. Require one canonical identity, authorized retrieval and appropriate local cleanup. Interrupt voice capture/playback using an OS audio event. |
| History and accessibility | Seed deep conversations and tied history. Edit, react and delete while the peer is disconnected, then reconnect and paginate across boundaries. Verify no duplicate, missing or resurrected message. Check VoiceOver, TalkBack, enlarged text, focus order, composer controls and spoken delivery/failure states. |

## I. Staging rollout, recovery and release sequencing

**STAGING AND PRODUCTION NOT VERIFIED.** The steps here are execution plans only.

1. **Product Owner approval 1 — scope and evidence.** Approve a separate correction milestone for D1 and D2, decide the R1 corrective scope, and approve read-only staging and production metadata assessment with authorized teams and windows. Obtain a schema/role/ledger export without message payloads, function and worker versions, RLS/grant records, deployment profiles, cron leases, provenance summary and version adoption. Size unresolved historical bindings and unfinished v35 work using metadata only.
2. **Product Owner approval 2 — compatibility policy.** Approve the minimum installed version, legacy acceptance reconfirmation, retention of uncertain historical media, any verified binding backfill, view-once drain or retirement, a production-capable registration timeline, and the read-sharing safe default. Require independent review of any one-way data transformation.
3. **Product Owner approval 3 — staged execution.** Lock a reviewed artifact set and staging window. Verify staging has independent credentials, token registration, provider destinations and worker schedule. Record prepared build/revision identifiers, approved snapshots and a rollback rehearsal. Check and resolve retention leases before changing candidate cleanup behavior. Reconcile earlier media and consent prerequisites, then apply the exact M1.2 → M1.3 → M1.4 → M1.5 SQL sequence. Check grants and guards after each phase and run synthetic positive and negative SQL/API smoke cases.
4. Qualify backend contracts before opening candidate traffic. Deploy the dual-contract finalizer after its SQL and storage prerequisites and verify old single-photo plus new preflight/upload/album before installing or enabling the candidate. Confirm the same endpoint names and payloads for guarded send, signed retrieval and view-once consume. Roll out receipt-safe push handling separately from strict provenance: enforce provenance only once tested registration covers the selected population and environment. Do not route old unqualified tokens through the strict workflow.
5. Install the approved staging builds only after backend smoke checks. Run the mixed-version matrix and the physical-device checklist, including legacy signal behavior and planned rejection cases. Fix and rerun any unresolved in-scope failure before staging certification. Rehearse pausing client writes, worker activity and a compatible forward repair, including the old-build behavior with SQLite v11 and durable queue retention.
6. Establish monitoring before production consideration. Track queue age and retry backlog, duplicate identity, publication replay or 409 spikes, unexpected access denials or cross-account results, receipt progression and false positives, cursor lag and long transactions, retention leases, token-registration failure, badge drift and environment mismatches. Review alert thresholds, ownership, on-call and incident runbooks with release engineering. A confirmed unauthorized access, cross-account dispatch or fabricated canonical receipt is an immediate emergency stop.
7. **Product Owner approval 4 — production canary.** Require a clean integrated rerun, completed staging and device evidence, signed compatibility and minimum-version decision, database backup/restore rehearsal, notification isolation, a tested emergency control and monitoring thresholds. Obtain separate approval for production migration, Edge cutover, build distribution and canary window. Start with the approved build cohort, verify metrics and hold at gates. **Product Owner approval 5** is required for expansion or any changed customer/data disposition.

**Rollback boundaries.** Reversible controls include halting candidate rollout and staging canary traffic, pausing the affected worker/retention schedule under operations approval, and restoring a prequalified compatible Edge artifact. Validate any rollback against the upgraded schema, current canonical IDs and in-flight work first. The legacy v35 finalizer cannot serve active 1.2.0 preflight or migrated view-once contracts, and v35 push cannot meet canonical/provenance certification as-is. Keep additive receipt and feed data, SQLite v11 outbox, access grants and signed media authority intact. The safe default after SQL application is a reviewed forward correction. Projection rebuilds, newly created proof/receipt state, completed view-once consumption and deleted objects cannot in general be recovered by reverting code. Destructive cleanup or a historical-binding backfill needs its own approval, a verified backup or compensating path and approved treatment of writes during recovery. Emergency incident controls may be executed only within the separately approved runbook.

## J. Final verdict

**M1.6 FAIL.** The five milestones provide a verified local SQL authority chain and pass covered canonical send, publication, receipt and offline convergence workflows. They fail integrated queued-message visibility and terminal denial recovery. The current artifacts cannot support blanket backend-first promotion for installed 1.1.1 clients. Resolve both product defects in a bounded correction, rerun integrated certification, and qualify exact legacy and production contracts before staging certification and release approval.

## K. Exact inventory and command appendix

Evidence logs are under `.tmp/chat-m1-6-certification/`. The SHA-256 manifest is the initial working-tree anchor. The implementation file inventory below attributes the captured paths collectively to the integrated baseline; earlier milestone reports document ownership of overlapping changes.


### App, components and authentication

- `app/(tabs)/chat.tsx` (modified)
- `app/_layout.tsx` (modified)
- `components/ChatDeliveryReceiptAcknowledger.tsx` (deleted)
- `components/ChatRealtimeHydrator.tsx` (modified)
- `components/InAppToasts.tsx` (modified)
- `components/chat/ChatScreen.tsx` (modified)
- `components/chat/types.ts` (modified)
- `lib/auth-context.tsx` (modified)
- `lib/auth/application-chat-owner.ts` (untracked)
- `lib/auth/native-session-owner.ts` (modified)
- `lib/supabase.ts` (modified)

### Chat modules

- `lib/chat/attachment-lifecycle.ts` (modified)
- `lib/chat/attachments/chat-attachment-error.ts` (modified)
- `lib/chat/attachments/chat-attachment-preview.ts` (modified)
- `lib/chat/attachments/view-once-attachment.ts` (modified)
- `lib/chat/attachments/view-once-pre-encryption-service.ts` (modified)
- `lib/chat/canonical-receipts.ts` (untracked)
- `lib/chat/chat-thread-remote-service.ts` (modified)
- `lib/chat/delivery-receipts.ts` (modified)
- `lib/chat/hooks/use-chat-list-local-state.ts` (modified)
- `lib/chat/hooks/use-chat-list-row-presentation.ts` (modified)
- `lib/chat/hooks/use-chat-list-sync.ts` (modified)
- `lib/chat/hooks/use-chat-messages.ts` (modified)
- `lib/chat/hooks/use-chat-thread-local-state.ts` (modified)
- `lib/chat/hooks/use-chat-thread-state-sync.ts` (modified)
- `lib/chat/list/chat-list-model.ts` (modified)
- `lib/chat/loading/thread-message-state-merge.ts` (modified)
- `lib/chat/local/chat-db.ts` (modified)
- `lib/chat/local/chat-message-write-batch.ts` (modified)
- `lib/chat/local/chat-migrations.ts` (modified)
- `lib/chat/local/chat-mutation-write.ts` (untracked)
- `lib/chat/local/chat-outbox-query.ts` (modified)
- `lib/chat/local/chat-repository-mappers.ts` (modified)
- `lib/chat/local/chat-repository.ts` (modified)
- `lib/chat/local/chat-schema.ts` (modified)
- `lib/chat/local/chat-snapshot-migration.ts` (modified)
- `lib/chat/local/chat-thread-local-revision.ts` (modified)
- `lib/chat/local/chat-thread-summary-repository.ts` (modified)
- `lib/chat/message-list-reconciliation.ts` (modified)
- `lib/chat/message-mappers.ts` (modified)
- `lib/chat/message-state.ts` (modified)
- `lib/chat/messages/chat-message-identity.ts` (untracked)
- `lib/chat/messages/chat-message-service.ts` (modified)
- `lib/chat/outbox/chat-outbox-dispatch.ts` (untracked)
- `lib/chat/outbox/chat-outbox-drafts.ts` (modified)
- `lib/chat/outbox/chat-outbox-model.ts` (modified)
- `lib/chat/outbox/chat-outbox-service.ts` (modified)
- `lib/chat/sync/chat-canonical-message.ts` (untracked)
- `lib/chat/sync/chat-history-cursor.ts` (untracked)
- `lib/chat/sync/chat-list-sync-service.ts` (modified)
- `lib/chat/sync/chat-mutation-recovery.ts` (untracked)
- `lib/chat/sync/chat-owner-mutation-sync.ts` (untracked)
- `lib/chat/sync/chat-sync-service.ts` (modified)
- `lib/chat/sync/chat-sync-types.ts` (modified)
- `lib/chat/thread-behavior.ts` (modified)
- `lib/chat/transfer/chat-upload-transport.ts` (modified)

### Shared offline and SQLite storage

- `lib/offline/attachment-file-store.ts` (modified)
- `lib/offline/chat-store.ts` (modified)
- `lib/offline/mutation-queue.ts` (modified)
- `lib/storage/sqlite.ts` (modified)

### Edge Functions and shared Edge helpers

- `supabase/functions/_shared/immutable-media-publication.ts` (modified)
- `supabase/functions/chat-attachment-finalize/index.ts` (modified)
- `supabase/functions/push-notifications/index.ts` (modified)

### Forward migrations

- `supabase/migrations/20261119120000_chat_conversation_authority.sql` (untracked)
- `supabase/migrations/20261119121000_chat_attachment_authority.sql` (untracked)
- `supabase/migrations/20261119122000_chat_relationship_authority.sql` (untracked)
- `supabase/migrations/20261119123000_chat_message_write_authority.sql` (untracked)
- `supabase/migrations/20261119124000_chat_canonical_receipts.sql` (untracked)
- `supabase/migrations/20261119125000_chat_media_publication_recovery.sql` (untracked)
- `supabase/migrations/20261119126000_chat_mutation_feed.sql` (untracked)

### Database test fixtures

- `supabase/tests/chat_attachment_authority_m12.sql` (untracked)
- `supabase/tests/chat_canonical_receipts_m13.sql` (untracked)
- `supabase/tests/chat_conversation_authority_m12.sql` (untracked)
- `supabase/tests/chat_media_publication_m14.sql` (untracked)
- `supabase/tests/chat_message_write_authority_m12.sql` (untracked)
- `supabase/tests/chat_mutation_feed_m15.sql` (untracked)
- `supabase/tests/chat_relationship_authority_m12.sql` (untracked)

### Node and React Native tests

- `__tests__/chat-atomic-send-ui.regression.test.cjs` (untracked)
- `__tests__/chat-attachment-error.regression.test.ts` (modified)
- `__tests__/chat-attachment-production-hardening.regression.test.ts` (modified)
- `__tests__/chat-attachment-queue.regression.test.ts` (modified)
- `__tests__/chat-expressions.regression.test.ts` (modified)
- `__tests__/chat-local-mutation-repository.regression.test.cjs` (untracked)
- `__tests__/chat-message-integrity.regression.test.cjs` (untracked)
- `__tests__/chat-message-state.regression.test.ts` (modified)
- `__tests__/chat-mutation-recovery.regression.test.ts` (untracked)
- `__tests__/chat-outbox-auth-retention.regression.test.cjs` (untracked)
- `__tests__/chat-owner-mutation-sync.regression.test.cjs` (untracked)
- `__tests__/chat-photo-finalizer-compatibility.regression.test.cjs` (untracked)
- `__tests__/chat-push-receipt-separation.regression.test.cjs` (untracked)
- `__tests__/chat-recipient-receipts.regression.test.ts` (untracked)
- `__tests__/chat-upload-transport-m14.regression.test.cjs` (untracked)
- `__tests__/thread-message-state-merge.regression.test.ts` (modified)
- `__tests__/trust-safety-media-behavior.test.ts` (modified)
- `__tests__/view-once-attachment.regression.test.ts` (modified)

### Local SQL harness and prior engineering reports

- `docs/releases/chat-m1-1-message-integrity.md` (untracked)
- `docs/releases/chat-m1-2-authorization-privacy.md` (untracked)
- `docs/releases/chat-m1-3-canonical-message-receipts.md` (untracked)
- `docs/releases/chat-m1-4-photo-media-compatibility.md` (untracked)
- `docs/releases/chat-m1-5-offline-sync-recovery.md` (untracked)
- `scripts/test-chat-authorization-local.cjs` (untracked)

### M1.6 changes and baseline preservation

| Change | Exact paths |
|---|---|
| New client certification fixtures | `__tests__/chat-m1-6-hydration.certification.cjs`, `__tests__/chat-m1-6-read-ui.certification.cjs` |
| Extended existing test fixtures | `__tests__/chat-message-integrity.regression.test.cjs`, `__tests__/chat-photo-finalizer-compatibility.regression.test.cjs` |
| Opt-in combined SQL runner and fixtures | `scripts/test-chat-authorization-local.cjs`, `supabase/tests/chat_integrated_foundation_m16.sql`, `supabase/tests/fixtures/chat_certification_legacy_m16.sql` |
| New report | `docs/releases/chat-m1-6-integrated-certification.md` |

Final comparison reconciled 106 paths: 98 original baseline entries unchanged, three existing test/harness files updated and five new files. All 15 retained audit files preserved their SHA-256, with unchanged branch, HEAD and staging area. Product sources, migrations and prior reports matched their baseline hashes. No commit or new migration was made. [Final baseline reconciliation](../../.tmp/chat-m1-6-certification/final-baseline-verification-20261119T180452495Z.json)

### Supplemental Node command

Run from the repository root with the existing Node 24 toolchain. The environment values below select synthetic fixture paths.

```powershell
$env:NODE_OPTIONS = '--require=./test/offline-network-guard.cjs'
$env:EXPO_PUBLIC_ENVIRONMENT = 'staging'
$env:EXPO_PUBLIC_LIVE_PRODUCT_ENABLED = 'true'
node --no-warnings=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types `
  --disable-warning=ExperimentalWarning --test --test-concurrency=2 `
  __tests__/chat-atomic-send-ui.regression.test.cjs `
  __tests__/chat-message-integrity.regression.test.cjs `
  __tests__/chat-outbox-auth-retention.regression.test.cjs `
  __tests__/chat-local-mutation-repository.regression.test.cjs `
  __tests__/chat-mutation-recovery.regression.test.ts `
  __tests__/chat-owner-mutation-sync.regression.test.cjs `
  __tests__/thread-message-state-merge.regression.test.ts `
  __tests__/chat-recipient-receipts.regression.test.ts `
  __tests__/chat-push-receipt-separation.regression.test.cjs `
  __tests__/chat-photo-finalizer-compatibility.regression.test.cjs `
  __tests__/chat-upload-transport-m14.regression.test.cjs `
  __tests__/chat-attachment-error.regression.test.ts `
  __tests__/chat-media-storage-paths.regression.test.ts `
  __tests__/push-environment-provenance.regression.test.ts `
  __tests__/push-notification-compatibility.regression.test.ts `
  __tests__/push-notification-security.regression.test.ts `
  __tests__/push-notification-expiry-lifecycle.regression.test.ts `
  __tests__/trust-safety-media-behavior.test.ts
```

The 179-pass result was captured before extending the client and finalizer fixtures. The final run included them and records the D2 failure. D1 runs in its standalone certification fixture.

### Scoped lint commands

```powershell
$baseline = Get-Content .tmp/chat-m1-6-certification/baseline-20261119T180452495Z-71880.json -Raw | ConvertFrom-Json
$inputs = $baseline.worktree.path | Where-Object {
  $_ -match '\.(ts|tsx|cjs)$' -and $_ -notmatch '^supabase/functions/' -and
    (Test-Path -LiteralPath $_ -PathType Leaf)
}
node node_modules/eslint/bin/eslint.js $inputs
node node_modules/eslint/bin/eslint.js `
  __tests__/chat-m1-6-hydration.certification.cjs `
  __tests__/chat-m1-6-read-ui.certification.cjs `
  __tests__/chat-message-integrity.regression.test.cjs `
  __tests__/chat-photo-finalizer-compatibility.regression.test.cjs `
  scripts/test-chat-authorization-local.cjs
```

