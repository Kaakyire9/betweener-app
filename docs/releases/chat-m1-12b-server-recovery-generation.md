# Betweener Chat M1.12B server recovery generation

**Owner** Nyansapa Ltd  
**Verdict** PACKAGE 1 LOCAL PASS  
**Scope** Package 1 local server migration and disposable synthetic PostgreSQL verification

## Baseline and root cause

Work began on `feature/betweener-live` at `efc49b4d058de10e49955975fb8dfa9b871858a3` with 172 existing Git status entries. All nine existing Chat migration hashes and the 33 pinned recovery artifacts matched. The 6,198,784-byte Package B archive remains SHA-256 `e7e21bb6f8df3940f27b94924cf3da61bc8565ae1bca7b69a1bf08ff0c1944c3`. The rehearsal read the archive and used fresh disposable databases. Retained Docker resources and evidence were preserved. [M1.12 diagnosis](chat-m1-12-mutation-feed-restore-safety.md) · [Approved M1.12A design](chat-m1-12a-restore-generation-design.md) · [Package B recovery](chat-package-b-local-recovery-rehearsal.md)

The M1.5 feed stores `write_xid` as application data. Logical restore preserved source XIDs `13262–13337` in committed rows while allocating destination transactions from a different history. Comparing those source XIDs with destination `pg_snapshot_xmin` hid all 12 expected events. The existing numeric cursor `13337:63` independently skipped the committed destination event `741:64`. [Original RPC predicates](../../supabase/migrations/20261119126000_chat_mutation_feed.sql#L134) · [PostgreSQL snapshot functions](https://www.postgresql.org/docs/17/functions-info.html#FUNCTIONS-PG-SNAPSHOT)

## Implementation inventory and migration

| File | Purpose |
| --- | --- |
| [20261120215258_chat_recovery_generation.sql](../../supabase/migrations/20261120215258_chat_recovery_generation.sql) | Forward-only tenth Chat migration. Adds a private generation ledger and singleton, segment-based event identity and index, cutover and cursor functions, authenticated discovery, and the legacy feed guard. |
| [test-chat-mutation-restore-local.cjs](../../scripts/test-chat-mutation-restore-local.cjs) | End-to-end SQL rehearsal from the retained synthetic archive using the pinned PostgreSQL 17.6 image. |
| This report | Evidence, regression results and remaining release gates. |

The migration follows `20261119131000_chat_terminal_decision_retention.sql`. It depends on the M1.5 event table and sequence, original v1 function and capture triggers, Auth users, canonical messages and owner hides, PostgreSQL `xid8` / snapshot functions, `pg_control_system()` and pgcrypto in `extensions`. The migration adds segment 1 to existing rows without changing their source tuples or canonical IDs. The owner-leading primary key becomes `(owner_user_id, segment, write_xid, event_id)`. Existing capture triggers, private seen, receipt, consent and media authorities keep their existing server contracts. [Frozen predecessor migration hashes](../../.tmp/chat-m1-12-mutation-feed-restore-safety/artifact-inventory.json)

## Generation authority

- A normal cluster starts with random generation and target identifiers plus a private cursor-signing key. The active state records PostgreSQL's system identifier. Ordinary principals have no table or key access. Authenticated discovery validates the current owner in `auth.users` and publishes generation and target status only.
- The restricted `NOLOGIN` recovery operator can activate an externally approved operation. The SQL call binds operation ID, expected predecessor and target, supplied new generation and target, archive digest, event count and maximum event ID. It records the invoking database session principal and timestamp. A matching retry at the active generation is idempotent. Stale or mismatched inputs fail. A new restore requires a new approval and generation.
- Activation acquires the event table writer barrier before the singleton lock. Pending event writers make the cutover fail immediately. The operator verifies stable event inventory and sequence state, then records the audit row and advances the active segment in the same transaction. The insert trigger locks the generation through writer commit and stamps newly written events with the actual local transaction ID. The external barrier must also drain work that has not reached these locks and stop exposure during first boot.
- A mismatched PostgreSQL system identifier holds database discovery/feed and captured event writes until verified activation. This check corroborates a logical cluster change. An independently authorized restore remains required for same-lineage physical rewinds. A pre-generation archive requires first-boot isolation through the migration and seal because it has no stored lineage to compare before then. The database compares the sealed inventory to the trusted operator's inputs. Evidence that those inputs match the backup, target and current privacy authority belongs to the external recovery tooling. [PostgreSQL locking](https://www.postgresql.org/docs/17/explicit-locking.html)

## Feed and enforcement contracts

| Surface | Contract |
| --- | --- |
| `public.rpc_chat_recovery_generation()` | Authenticated discovery returns normal, recovery-required or hold state. No message or cursor key data. |
| `private.chat_activate_recovery_generation(...)` | Audited rotation and seal. Execute grants are restricted to the recovery operator and function owner. |
| `private.chat_recovery_start(uuid)` | Trusted reader gets an archived-start cursor and active lower snapshot boundary H0 for the authenticated owner. |
| `private.chat_recovery_capture_live_boundary(uuid)` | Trusted reader captures an upper snapshot boundary H1 for a finite active pass. |
| `private.chat_recovery_mutation_page(uuid,text,text,integer)` | Archive ranges page separately in segment/tuple order. Bounded active pages cover H0 inclusive to H1 exclusive. After that range is proven exhausted, a resume cursor starts live at H1 inclusive. Live pages continue using the transaction snapshot horizon. |
| `public.rpc_chat_mutation_page(text,text,integer)` | Exact existing healthy-cluster signature and implementation behind a guard. Recovered generation calls explicitly fail `CHAT_CLIENT_UPGRADE_REQUIRED`, including an initial `0:0` request. The original helper is private and its client grants were revoked. |

Sealed events use ordinary restored-row MVCC and retain their source tuples. Only the active segment applies the strict snapshot horizon so an earlier unresolved transaction cannot be skipped when a later one commits. Segment order gives deterministic replay across histories. It does not reconstruct historical commit order. Cursors carry an authenticated signature over generation, target, owner, purpose and exact tuple or boundary. Keys rotate with recovery. An old numeric cursor, stale generation, wrong owner, invalid anchor or tampered token cannot establish a fresh checkpoint.

Only the private recovery reader role can execute v2 replay primitives. The feed returns owner-scoped canonical invalidations. It checks the current participant pair, hide state and tombstone before including a peer key. Removals for historic owner keys carry no peer or message content. Existing canonical authorization still governs subsequent reads. Private seen does not change the authoritative public receipt. [Supabase API security](https://supabase.com/docs/guides/api/securing-your-api)

## Restore and regression evidence

### Three actual logical restores

| Scenario | Result |
| --- | --- |
| Reproduce unmodified v1 | Destination horizon `741`. Returned **0/12** archived events. Cursor `13337:63` skipped authorized `741:64`, which a fresh v1 cursor could see. |
| Apply migration, verify and seal the original artifact | The operator verified 57 event rows across owners and highest event ID 63. The recipient recovered **12/12** exact tuples `13262:42` through `13337:63` in segment 1. Interrupted two-event pages resumed without gaps, and repeating an input returned the same event identities. |
| Native write after the verified cutover | Authenticated private seen produced active-segment `748:64`, assigned naturally by the destination PostgreSQL cluster. It stayed outside archived replay and appeared in bounded live replay. The migration and seal consume destination XIDs, so the repaired run uses its observed native XID. Public receipt timestamps did not change and repeating private seen created no new event. |
| Live safety and archive barrier | The seal refused a conflicting writer lock without advancing state. A later authorized write committed while the lower XID remained open. Both events stayed behind the live horizon, then replayed in order as `749:65`, `750:66`. A separate rolled-back hide remained absent. |
| Ownership, current authority and cursor rejection | Private catalog and event-table RLS and grants matched the intended roles. Anonymous, missing and nonexistent actors, unauthorized activation and direct authenticated replay were rejected. Old generation, tampered and cross-owner cursors failed. Edits, reactions, tombstones and receipts were preserved under canonical auth. Owner hides became removals without peers and preserved the other participant's permitted history. |
| Restore the versioned database into a second initialized cluster | Distinct PostgreSQL lineage verified. Discovery returned hold, and the v1 feed, v2 replay and a captured event write all refused before new activation. A verified second activation advanced to segment 3 and replayed all **15** owner events across sealed segments 1 and 2. |

The final harness passed all **9 scenario groups** across **3 real logical restores** in **105.913 seconds**. It stopped its own fixture and rechecked the original archive hash. [Final restore receipt and command log](../../.tmp/chat-m1-12b-server-recovery-generation/betweener-chat-m112b-ec7bb0c66e4e/receipt.json) · [Network isolation proof](../../.tmp/chat-m1-12b-server-recovery-generation/betweener-chat-m112b-ec7bb0c66e4e/fixture-isolation.json)

### Combined regression

| Verification | Result |
| --- | --- |
| Combined PostgreSQL 17.6, inherited relationship prerequisite + ten Chat migrations | **PASS.** 261 pgTAP assertions, nine additional concurrency/decision assertions, three authority scripts and 22/22 retained legacy signatures. The scope includes M1.2 authorization/grants, M1.3 receipts, M1.4 media, M1.5 feed concurrency, integrated M1.6, M1.6D publication locking and M1.10A retention. |
| M1.1–M1.6D Node foundation | **PASS**, 285/285. |
| Chat logic | **PASS**, 235/235. |
| React Native interaction suites | **PASS**, 54/54 across 11 suites. |
| TypeScript and scoped ESLint | **PASS.** TypeScript no-emit and 14-path scoped lint exited zero. |
| New standalone recovery harness | Node syntax check and focused lint rerun passed. |

The application suites used the existing offline test network guard. SQL ran over Unix sockets on the cached PostgreSQL 17.6 image with disabled Docker networking, zero published ports, no persistent mounts and tmpfs-managed data. The retained Package B fixture was never started or changed. [Combined SQL first attempt](../../.tmp/chat-m1-12b-server-recovery-generation/normal-sql/attempt-1.log) · [Combined SQL passing run](../../.tmp/chat-m1-12b-server-recovery-generation/normal-sql/attempt-2.log) · [Local quality receipt](../../.tmp/chat-m1-12b-quality/execution-receipt.json) · [Coverage summary](../../.tmp/chat-m1-12b-quality/verification-summary.json)

### Failed attempts and reruns

- The first restore harness attempt stopped at Docker's local named-pipe permission check before creating a container. The authorized local Docker execution path then ran the offline fixtures. [Attempt receipt](../../.tmp/chat-m1-12b-server-recovery-generation/betweener-chat-m112b-ae014fc9e3a7/receipt.json)
- First combined and restore migration attempts stopped at a malformed SQL function delimiter. The new migration was corrected and the combined run passed. The original archive remained hash-verified. [Restore SQL parse failure](../../.tmp/chat-m1-12b-server-recovery-generation/betweener-chat-m112b-d87d1383428d/receipt.json)
- The next restore runs reached 12/12 historical replay and native event recovery. Synthetic message and reaction concurrency inputs were then correctly refused by existing consent enforcement on the deliberately revoked pair. The harness was corrected to model authorized writes. Product consent controls were preserved. [Message input refusal](../../.tmp/chat-m1-12b-server-recovery-generation/betweener-chat-m112b-2d37f15952e0/receipt.json) · [Reaction input refusal](../../.tmp/chat-m1-12b-server-recovery-generation/betweener-chat-m112b-9e594b7a2184/receipt.json)
- Standalone harness lint found one missing CommonJS global declaration. The annotation was corrected and focused lint passed. No application or combined SQL test timed out. [Focused lint first run](../../.tmp/chat-m1-12b-server-recovery-generation/restore-harness-eslint.log) · [Focused lint rerun](../../.tmp/chat-m1-12b-server-recovery-generation/restore-harness-eslint-rerun.log)

## Rollback, remaining dependencies and readiness

Before any staging proposal, confirm the managed migration role can create the two restricted cluster roles and use the required system identification function. Verify managed Data API schema-cache and legacy RPC resolution after the proposed migration. Measure the primary-key rebuild, validation locks and steady-state writer contention on representative data. A logical recovery artifact needs the restricted roles and grants provisioned in the destination before restoring ownership. Restoring a database file alone does not recreate cluster roles.

A failed deployment must keep the target closed and use a verified authoritative restore point or a forward correction. After a seal, reopening v1 or relabelling segments can reintroduce the original loss. Each database rewind requires external lineage verification and an independently authorized recovery operation. Recovery of Storage bytes, same-lineage hosted physical backup/PITR and first-boot containment remain unverified.

| Readiness | Result |
| --- | --- |
| Package 1 server contract | **PACKAGE 1 LOCAL PASS.** Archived and live mutation visibility, authorization, cursor rejection and generation authority passed the synthetic PostgreSQL scope. |
| End-to-end recovery and legacy gate | **BLOCKED.** Package 2 must persist authenticated generation/checkpoints and reconcile canonical manifest, archived invalidations, live ranges, owner-scoped pending work and cache atomically. The SQL completion flag proves a bounded feed range only. Package 3 must enforce session-scoped admission, current visibility proof and upgrade behavior across direct private reads and writes, receipts, Edge, Realtime, Storage and signed media. Existing 1.1.1 and 1.2.0 binaries are generation-unaware. |
| Staging deployment and restored-service reopen | **BLOCKED.** Package 4 must verify archive provenance and privacy evidence outside the rewind, establish first-boot ingress/egress and writer controls, and manage auditable rotation. Package 5 must certify integrated recovery and installed binaries. Managed migration prerequisites, hosted isolation and operational approval remain separate. |

No hosted project was accessed or changed. No Edge, app, Realtime, Storage or media gates were deployed. Provider spend was US$0. Work stops at Package 1.
