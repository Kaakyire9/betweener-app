# Betweener Chat M1.12E safe recovery completion

**Verdict** LOCAL BLOCKED  
**Verified locally** Proof-bound mobile live continuation, crash-safe SQLite staging, and independent pending-send quarantine  
**Held** Canonical promotion, recovered media access, and ordinary Chat synchronization

## Baseline and boundary

Branch `feature/betweener-live` at `efc49b4d058de10e49955975fb8dfa9b871858a3`, with 186 initial Git status entries. All eleven existing Chat migrations and the M1.12D candidate matched the frozen hashes at entry. The retained archive remained SHA-256 `e7e21bb6f8df3940f27b94924cf3da61bc8565ae1bca7b69a1bf08ff0c1944c3`. Existing work and prior test and restore receipts were preserved. The baseline 34-case client run staged the actual M1.12D proof and reproduced the retained old cursor and ordinary Chat hold. [Baseline status](../../.tmp/chat-m1-12e-safe-recovery-completion/baseline-status.txt) · [Baseline hold](../../.tmp/chat-m1-12e-safe-recovery-completion/baseline-hold.log) · [M1.12B server contract](chat-m1-12b-server-recovery-generation.md) · [M1.12C admission](chat-m1-12c-generation-aware-client.md) · [M1.12D proof](chat-m1-12d-authorized-recovery-contract.md)

## Proof-bound live continuation

The new forward-only [mobile live migration](../../supabase/migrations/20261120235124_chat_recovery_mobile_live.sql) adds `rpc_chat_recovery_live_step(p_generation_id, p_target_id, p_recovery_id, p_proof, p_ack)`. It reuses the authenticated M1.12D traversal validation. Every request verifies the current owner, Auth session, generation, target, visibility, evidence and stored completion proof. Direct mutation tables and internal recovery roles remain private. The new RPC grants access to scoped recovery pages only. [Supabase RLS guidance](https://supabase.com/docs/guides/database/postgres/row-level-security)

The first page starts at the exact signed M1.12D boundary. The server fixes the pending event range before issuing its ACK and reprojects that range through current visibility on retry. A newly appended event cannot change an already issued range. A changed projection needs a fresh ACK. A missing event in the range invalidates the request. Each accepted ACK advances the server cursor once. An idle response reuses the last acknowledged cursor. It can be empty while a lower XID is still unresolved, so it does not grant permission to open Chat. The PostgreSQL reader still uses its strict snapshot horizon. [PostgreSQL snapshot functions](https://www.postgresql.org/docs/17/functions-info.html#FUNCTIONS-PG-SNAPSHOT)

The client checks generation, target, traversal, proof, page index and fixed ranges. It rejects duplicate or descending live tuples and projections unrelated to a page's event IDs. SQLite v14 commits each staged row and its pending ACK together under the exact historical proof and owner scope. A restart can resend only the last durable ACK. A refetch can replace the same pending contribution atomically. Idle persists the signed boundary separately and leaves the last ACK intact. The old v1 cursor, ordinary canonical cache, drafts and media references remain held. [Client transport](../../lib/chat/sync/chat-historical-recovery.ts) · [SQLite repository](../../lib/chat/local/chat-repository.ts)

## Recovery phases and promotion

| Phase | Implemented transition or gate |
| --- | --- |
| HELD, represented by the existing `RECOVERY_BLOCKED` phase | Unknown authority, invalid proof, stale generation, retired session, network failure or an unmet promotion prerequisite keeps ordinary Chat closed. |
| RECONCILING | M1.12D processes authenticated historical pages and durable ACKs. A completed historical pass still holds ordinary access. |
| LIVE_CATCHUP | The client confirms the stored proof and stages authorized live invalidations, including canonical metadata and tombstones. It checks the Auth and recovery lease before and after callbacks and within SQLite writes. |
| PROMOTION_READY | Unreachable on this contract. Recovery messages lack authoritative current conversation membership/summary/preferences coverage and complete generation-scoped media authority. An idle page cannot satisfy those conditions. |
| RECOVERED | Unreachable on this contract. The existing ordinary route selects the v1 sync path and legacy cached list/media paths. Opening it would require a verified v2 handoff and a coordinated generation-safe view. |

The implemented transactions establish **staging and checkpoint** atomicity. They do not change the authoritative visible projection. Verified staged text and tombstones stay separate from old canonical data. An old checkpoint is never cleared by a UI callback. Existing M1.12C view-once and notification lease guards stay in effect throughout the hold. No signed media is minted or reinstated by the new RPC.

Safe promotion requires the following sequence once its inputs exist.

1. Revalidate owner, session, generation, the authoritative conversation/visibility snapshot and durable v2 handoff. Resolve or preserve the per-operation send quarantine separately.
2. Fence all legacy snapshot imports, old private-file lookups, signed URLs and active viewers. Prepare any new generation-specific derived media under a current attachment access lease with separate temporary ownership for view-once. Keep the staged object and old file namespaces inaccessible during preparation.
3. Commit the new owner-bound projection, validated references, current checkpoint and admission marker in one SQLite transaction. Write the post-commit cleanup journal in the same transaction. A failed commit leaves the old projection held. The client does not resume any retired generation callbacks.
4. After commit, open only generation-aware transports. Revalidate media at access, discard rejected temporary outputs, and retry managed old-generation cache cleanup separately on restart. Skip paths still owned by pending media or drafts. Filesystem changes and SQLite commit require separate fencing and cleanup evidence.

[Legacy list import](../../lib/chat/hooks/use-chat-list-local-state.ts) · [Ordinary thread mutation worker](../../lib/chat/sync/chat-owner-mutation-sync.ts) · [Owner-only private media keys](../../lib/offline/private-media-cache.ts) · [View-once lease cleanup](../../lib/chat/hooks/use-chat-thread-message-ui.ts)

## Pending-send quarantine

The v14 owner/operation quarantine marker is written atomically when a verified incompatible generation is recorded. A backfill protects held v12/v13 data and a trigger catches new local enqueues while held. Original client ID, owner, prior/recovery generation binding, payload, status, terminal evidence and media references remain intact. Due queries, retry claims and write/delete paths exclude marked operations. Explicit owner erasure removes that owner's held data. Routine cleanup and ordinary logout preserve it.

| Existing evidence | Recovery behavior |
| --- | --- |
| Confirmed canonical publication already settled before the restore | Preserve the existing result and do not dispatch it again. Historical publication is distinct from a new recipient receipt or current restored visibility. |
| Confirmed authoritative terminal refusal | Keep the terminal state and its reason. A restore does not clear terminal consent or moderation evidence. |
| Unknown text or photo outcome | Hold the original operation. Absence of a restored server row provides no basis to resend or re-upload it. |
| Locally failed, recoverable draft | Retain its failure state, original content and files. A local failure without independent outcome proof does not authorize retransmission. |

The recovery UI explains that uncertain delivery stays held. A restored-generation, operation-bound **status-only** lookup is still required before changing outcomes on evidence. The earlier normal attachment outcome route is bound to ordinary admission and a discarded ledger may omit the answer. The milestone implements no release or resend decision. A deliberate future resend requires a separately agreed owner decision, a duplicate warning when history is unknowable, and fresh current consent and moderation authority. Even then, lost history prevents an exactly-once guarantee.

Ordinary incoming sync could eventually reopen with unknown sends still held if its independent promotion gates pass. The SQLite/outbox fixture deliberately simulated an independent ordinary permit and verified that only new unmarked work drained. No product path sets that recovered permit today. [Quarantine schema and triggers](../../lib/chat/local/chat-outbox-recovery.ts) · [Outbox test](../../.tmp/chat-m1-12e-outbox/full-outbox-attempt-1.log)

## Exact change inventory

| Area | Paths |
| --- | --- |
| Server | `supabase/migrations/20261120235124_chat_recovery_mobile_live.sql` |
| Recovery transport and UI | `lib/chat/sync/chat-generation-admission.ts`, `lib/chat/sync/chat-historical-recovery.ts`, `components/chat/ChatRecoveryStatus.tsx` |
| SQLite and quarantine | `lib/chat/local/chat-schema.ts`, `lib/chat/local/chat-migrations.ts`, `lib/chat/local/chat-repository.ts`, `lib/chat/local/chat-outbox-query.ts`, `lib/chat/local/chat-outbox-recovery.ts`, `lib/storage/sqlite.ts` |
| Outbox dispatch | `lib/chat/outbox/chat-outbox-service.ts` |
| Regression tests | `scripts/test-chat-mobile-live-recovery-local.cjs`, `__tests__/chat-generation-admission.regression.test.cjs`, `__tests__/chat-local-mutation-repository.regression.test.cjs`, `__tests__/chat-message-integrity.regression.test.cjs`, `__tests__/chat-outbox-auth-retention.regression.test.cjs` |
| Documentation | `docs/releases/chat-m1-12e-safe-recovery-completion.md` |

## Verification and retained failures

| Verification | Outcome |
| --- | --- |
| Frozen M1.12D baseline | 34/34 focused cases, including actual D pages through SQLite. The proof still left the old cursor and ordinary hold intact. |
| Authenticated PostgreSQL restore-shaped fixture using the pinned synthetic archive | **PASS**, 15 groups. Recovered all 12 original archive events and a second sealed segment. Authenticated mobile calls staged six ordered live events. Tested late writes after idle, fixed ranges during ACK, tombstone reprojection, lost ACK and a long-running transaction. Stale proof, wrong owner/session, revoked Auth, missing pending event and hidden peer changes left authority closed. |
| Healthy PostgreSQL twelve-migration chain | **PASS**, 261 pgTAP assertions, nine concurrency/order/retention assertions, three authority scripts, six mobile discovery/privilege assertions and 22/22 retained signatures. |
| Live client and SQLite | **PASS**, 13/13 admission cases and 37/37 SQLite, media and exact authenticated SQL-wire cases. The latter included durable ACK before network use, disconnect and restart, idle reconciliation and a new live event, and a failed final staging/idle transaction that preserved the old cursor and canonical rows. |
| Pending-send and auth retention | **PASS**, 79/79. Unknown text and interrupted photo, definitive canonical and terminal evidence, locally failed draft, independent queue isolation and no automatic resend. |
| Broad application regression | **PASS**, 315/315 foundation and 235/235 Chat logic on the rerun. 56/56 React Native interactions in 12 suites. |
| TypeScript and scoped ESLint | Scoped ESLint passed. The initial TypeScript run found incomplete narrowing in the live checkpoint types under the repository's null-checking settings. An explicit completed-proof type and SQLite row discriminant corrected it. Final TypeScript no-emit and scoped lint passed with no diagnostics. [Final TypeScript](../../.tmp/chat-m1-12e-quality/attempt-3/typecheck-receipt.json) · [Final scoped lint](../../.tmp/chat-m1-12e-quality/attempt-4/scoped-eslint-receipt.json) |

Actual canonical promotion, interrupting its final SQLite commit, and ordinary sync after a recovered promotion remain **BLOCKED**. An independent staged checkpoint failure was verified. No UI mock or private reader role was counted as successful ordinary recovery.

- The first live SQL run hit an exclusive diagnostic filename collision on its second writer. The fresh fixture used distinct filenames and passed the full targeted suite. [Initial SQL receipt](../../.tmp/chat-m1-12e-live-continuation/betweener-chat-m112e-0669e9d2e12c/receipt.json) · [Final authenticated SQL receipt](../../.tmp/chat-m1-12e-live-continuation/betweener-chat-m112e-69dc165d4cee/receipt.json) · [Healthy SQL run](../../.tmp/chat-m1-12e-live-continuation/normal-sql-candidate/attempt.log)
- The first live-client run failed two assertions. The mock checkpoint compare-and-set now compares structural values, as SQLite does. The production guard now rejects a retired recovery scope before running callbacks, preserving the strict scope-retired assertion. [First live-client log](../../.tmp/chat-m1-12e-safe-recovery-completion/live-client-attempt-1.log) · [Passing live-client log](../../.tmp/chat-m1-12e-safe-recovery-completion/live-client-attempt-2.log)
- Initial SQLite fixture attempts hit an invalid inherited temporary directory and a null-prototype assertion. The corrected shell rerun and exact SQL wire replay passed. The initial outbox focused test used a denial-only recorder to count a successful case. The fixture was corrected, and focused and broad outbox runs passed. [SQLite first attempt](../../.tmp/chat-m1-12e-promotion/sqlite-attempt-1.log) · [SQLite verification receipt](../../.tmp/chat-m1-12e-promotion/verification-receipt.json) · [Real wire and SQLite](../../.tmp/chat-m1-12e-promotion/actual-live-sql-final.log) · [Post-fix SQL wire and SQLite rerun](../../.tmp/chat-m1-12e-promotion/actual-live-sql-typefix-rerun.log) · [Outbox first attempt](../../.tmp/chat-m1-12e-outbox/focused-attempt-1.log) · [Outbox focused rerun](../../.tmp/chat-m1-12e-outbox/focused-attempt-2.log)
- The broad Chat logic first run found a missing TypeScript extension in the new query import under the existing Node ESM harness. The import was corrected without changing the assertions. [Initial broad receipts](../../.tmp/chat-m1-12e-quality/attempt-1-runner.log) · [Broad logic rerun](../../.tmp/chat-m1-12e-quality/attempt-2-runner.log) · [Initial TypeScript diagnostics](../../.tmp/chat-m1-12e-quality/attempt-1/typecheck.log)


## Release and device prerequisites

Product promotion still requires authoritative conversation membership, summary and visibility coverage, generation-safe attachment/media authorization, a recovered ordinary v2 route and fenced legacy cache imports. Package 3 remains separate. The new RPC does not gate old clients' direct APIs, legacy Realtime, sends or bearer URLs. First-boot isolation, post-cut privacy/consent/media evidence, activation and any hosted rollout remain separate approvals.

Physical iOS and Android qualification must cover native SQLite commit interruption, process kill before and after a stage ACK, reconnection with a long-running transaction, fresh canonical promotion and old Realtime rejection, logout/account switching during staging, generation-scoped native file caches, view-once dismissal and temporary-file sweep, retained capture/picker drafts, signed-media expiry and an unknown photo that never re-uploads. Signed builds, native promotion, ordinary recovered sync and staging were unavailable for verification.

The new SQL is forward-only. A safe rollback keeps the client held and leaves the old cursor and quarantine untouched. No recovery activation, hosted operation, build, release or provider spend occurred.
