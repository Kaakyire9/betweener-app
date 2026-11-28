# Betweener Chat M1.12 mutation feed restore safety

Nyansapa Ltd · 20 November 2026 UTC · Bounded local diagnosis and synthetic verification

**M1.12 LOCAL BLOCKED.** The unchanged archive reproduced two failures on a newly initialized PostgreSQL cluster. The recipient recovered **0 of 12** archived events. A surviving pre-restore cursor then skipped a new authorized event **without requesting a reset**. The current client has no restore-generation contract. A safe correction requires a generation-aware recovery client and a server-side gate for older clients on a recovered environment. Product implementation stopped at that compatibility boundary. [Package B failure](chat-package-b-local-recovery-rehearsal.md#final-destination-only-restore) · [New reproduction](../../.tmp/chat-m1-12-mutation-feed-restore-safety/archive-diagnostic-receipt.json)

## A. Verified root cause

Branch `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`, with 170 pre-existing working-tree entries. Reviewed the nine frozen migrations and their boundaries for conversation, attachment, relationship and write authority, canonical receipts, publication, mutation feed and terminal outcomes. Migration `20261119126000` is the one that persists a transaction identity as feed row data and compares it against a snapshot horizon. All nine digests matched. The Package B report, SQL and container receipts, source snapshot and 6,198,784-byte archive were preserved. [Frozen prerequisite chain](chat-m1-11-staging-operational-readiness.md) · [Exact input fingerprints](../../.tmp/chat-m1-12-mutation-feed-restore-safety/artifact-inventory.json)

`private.chat_mutation_events.write_xid` is a normal SQL column of type `xid8`. The writer defaults it to `pg_current_xact_id()`. A logically restored tuple receives the destination cluster's native MVCC metadata, while this column retains the original source value. PostgreSQL assigns transaction IDs using a counter within each cluster. The RPC computes `v_xid_horizon := pg_snapshot_xmin(pg_current_snapshot())` in the destination and evaluates both of these predicates. [Feed column](../../supabase/migrations/20261119126000_chat_mutation_feed.sql#L9) · [Snapshot and anchor](../../supabase/migrations/20261119126000_chat_mutation_feed.sql#L145) · [Page predicates](../../supabase/migrations/20261119126000_chat_mutation_feed.sql#L181) · [PostgreSQL XID assignment](https://www.postgresql.org/docs/17/transaction-id.html)

```sql
and (event.write_xid, event.event_id) > (v_after_xid, v_after_event)
and event.write_xid < v_xid_horizon
```

The destination horizon was `741`. Stored recipient event XIDs `13262–13337` all failed the horizon test even though the restore committed the rows. Separately, a new event with XID `741` and event ID `64` sorts below the intact pre-restore cursor `13337:63`. The owner-scoped anchor lookup accepted that old cursor. An empty successful page therefore hid new progress without signaling a reset. [Historical reproduction](../../.tmp/chat-m1-12-mutation-feed-restore-safety/historical-diagnostic.json) · [Post-restore write reproduction](../../.tmp/chat-m1-12-mutation-feed-restore-safety/post-restore-ordering.json)

## B. Transaction visibility and cursor behavior

On a live cluster, PostgreSQL's snapshot excludes uncommitted tuples. The RPC's additional horizon prevents progress beyond an older active XID whose event could commit later and sort below an already returned cursor. Sequence allocation can also precede commit. Deterministic ordering by `event_id` alone would therefore be insufficient. The overlapping-transaction PostgreSQL regression confirms the stronger horizon behavior. Preserve it for events generated in the active cluster. [M1.5 cursor contract](chat-m1-5-offline-sync-recovery.md#canonical-synchronization-and-history) · [PostgreSQL snapshot functions](https://www.postgresql.org/docs/17/functions-info.html#FUNCTIONS-PG-SNAPSHOT) · [Live SQL evidence](../../.tmp/chat-m1-12-normal-sql/terminal-decision-retention.log)

The current client stores an account-scoped decimal `txid:eventId` and atomically commits its projection with the cursor. `resetRequired` discards the two checkpoint markers, revalidates **already cached** canonical rows under participant authority and relies on replay from `0:0` to recover unseen history. It lacks a generation identifier and an independently complete baseline. A retained anchor still passes the server check. An empty probe also marks ordered sync healthy, causing Realtime subscribers to wake the durable pull instead of directly projecting those changes. Existing tombstones and monotonic receipt fences are useful within one generation. A generation transition must explicitly preserve legitimate privacy fences and reconcile authoritative state. [Client cursor and reset](../../lib/chat/sync/chat-mutation-recovery.ts#L67) · [SQLite baseline and cached keys](../../lib/chat/local/chat-repository.ts#L913) · [Ordered feed probe](../../lib/chat/sync/chat-owner-mutation-sync.ts#L148) · [Realtime selection](../../components/ChatRealtimeHydrator.tsx#L194)

## C. Selected recovery architecture

| Approach | Evaluation |
| --- | --- |
| A. Restore-time reinitialization and full resync with the existing wire contract | A restore barrier is needed, but the current reset cannot identify surviving anchors across restores or recover uncached history from an empty feed. Re-emitting events under native destination XIDs would require a complete rehydration and a collision-proof cursor namespace through repeated restores. The current numeric pair supplies neither. |
| B. Explicit generation layered on the existing feed, activated at recovery | **Selected design.** Keep message identities, the event ledger, authorization and live XID ordering. Add a versioned recovery cursor and separate previously committed archive events from events written by the active cluster. Scope the change to mutation paging, its client checkpoint and recovery admission. |

1. **Fence recovery before traffic.** Perform restore in isolation. Drain any writers, including workers and prepared or long-running transactions, and establish the cut under a barrier shared with mutation writers. Reconcile the canonical visibility and deletion authority before reads reopen. Rotate a generation identifier recorded outside the rewindable recovery point. Seal restored events into immutable historical segments and begin a new active segment. Record segment membership atomically with subsequent event insertion. A repeated restore must establish a fresh client generation even if a copied database already has generation metadata.
2. **Scope and order replay.** An additive versioned RPC derives the owner from the authenticated session. Its position identifies the generation, segment and exact event anchor. Reject stale or foreign noninitial checkpoints explicitly. Traverse sealed historical segments first and the active segment last. Preserve the original `(write_xid, event_id)` order inside each sealed segment as a deterministic replay order. That order does not attest historical commit chronology. Sealed rows were committed in the recovered snapshot and remain subject to destination MVCC and owner-scoped filtering. Retain the local horizon for the active segment so overlapping transactions cannot create a gap. Require bounded, resumable pages and no cursor progress beyond a successfully applied page.
3. **Rebuild the projection by generation.** Fence same-account callbacks from the old generation as well as account changes. Revalidate and hydrate an authoritative participant-scoped canonical baseline, including uncached history, then replay archived and live invalidations. Fence the generation across canonical re-reads and SQLite page application. Preserve unresolved outbound content and attachment references. Reconcile hides, authoritative tombstones, read/delivery receipts and private unread state under their existing authority rules. Realtime and foreground polling wake the same ordered worker only after the new generation is established. Duplicate replay must remain idempotent.
4. **Gate legacy clients at recovery admission.** Keep the old RPC on unchanged, healthy clusters. On a recovered target, require the generation-capable client and verified server-side admission before reopening Chat. The existing version prompt and an RPC error alone do not establish a fence for canonical reads, media access or older Realtime paths. Version gating is a release decision. Remain isolated if older clients must keep seamless access immediately after a restore.

An older backup can omit privacy changes made after its recovery point. A freshly installed client cannot recover a missing deletion, hide, block or access revocation from its own cache. Restore canonical proof from a qualified recovery source or hold affected access closed until reconciliation. A cursor fix can replay available events while preserving their authority. It cannot recreate events or receipt evidence missing from the backup.

## D. Changed-file inventory

Repository deliverable `docs/releases/chat-m1-12-mutation-feed-restore-safety.md`. The supporting local evidence directories are `.tmp/chat-m1-12-mutation-feed-restore-safety/`, `.tmp/chat-m1-12-normal-sql/` and `.tmp/chat-m1-12-quality/`. They contain disposable harness copies, exact command receipts, fingerprints and logs. No product source, production test sources, migrations, retained Package B archive or prior engineering evidence changed. The two new network-disabled fixtures were stopped and retained. Neither original Package B container was accessed or reused. [Exact file and digest inventory](../../.tmp/chat-m1-12-mutation-feed-restore-safety/artifact-inventory.json)

## E. Before-and-after reproduction

| Check | Prior Package B | Independent M1.12 diagnostic |
| --- | --- | --- |
| Restore | Transactional restore committed with schema and 14 table digests matching. | Same unchanged archive restored in **19.445 s** to a new PostgreSQL 17.6 fixture. Schema, all 14 table digests and source authority checks matched. |
| Recipient history | 0 of 2 initial and 0 of 10 resumed. | **0 of 2 initial and 0 of 10 resumed** at destination `xmin=741`. The outsider's anchor was rejected. |
| New post-restore event | Unverified in the retained run. | Authorized private seen wrote one native event `741:64`. The zero cursor returned that event. The surviving `13337:63` returned **zero** with no reset. Repeating the acknowledgement added no row and did not change public receipt timestamps. An outsider could not use the new anchor. |

The new diagnostic exited 0 because it asserted the known failure conditions. No corrected implementation ran, so there is no after-fix result. The initial diagnostic generator was rejected by the local REPL parser before writing files or running Docker. A standalone diagnostic script replaced it. The first actual restore diagnostic completed without a rerun. [Restore and command receipt](../../.tmp/chat-m1-12-mutation-feed-restore-safety/archive-diagnostic-receipt.json)

## F. Historical and native acceptance matrix

| Requirement | Evidence today | Required proof after a correction |
| --- | --- | --- |
| Restore all 12 historical events | **FAIL.** All rows survived, 0 returned. | Generation-scoped initial and resumed pages recover all 12 before native replay. |
| New events, stable cursors and repeated restore | **FAIL** for the retained legacy cursor. New native event visible from zero only. | Native changes after the seal advance in order. A surviving old cursor and a cursor from a repeated restore require resync. No out-of-order application advances the checkpoint. |
| Duplicate replay, edits, deletes and reactions | Repeat private-seen call made no extra write. Normal-cluster suites passed. | Replay duplicate pages and reconnect through restores across archived and native edits, removes and reactions. Verify no resurrection or source of duplicate content. |
| Authorization and canonical receipts | Source authority matched; outsider resets verified; existing public receipt timestamps unchanged. | Verify owner/peer-bound initial, resumed and reset paths, tombstones and publication redaction. Verify canonical Delivered and Read and their private-seen separation across rebuild. |
| Long-running transactions and Realtime | Normal-cluster overlapping-commit test passed. Restore-generation behavior remains unverified. | Test delayed commits, rollback, writes racing the restore seal, stale same-account callbacks, interrupted baseline, polling and modeled Realtime reconnect. Verify the active horizon blocks a gap without dropping eligible events. |

## G. Client and rollout compatibility

The proposal needs an additive forward migration after the nine frozen migrations and a compatible client checkpoint and bootstrap protocol. Design and validate these before rerunning Package B as a recovery qualification. Existing staging clients are unaffected on their current cluster. Their numeric checkpoints cannot qualify a recovered target. Production 1.1.1's legacy offline path cannot supply the recovery guarantee either. An enforceable minimum-client or separate access-containment decision is required before implementation or reopening recovered Chat. [M1.5 client compatibility](chat-m1-5-offline-sync-recovery.md#compatibility-and-deployment)

Any hosted restore barrier, recovered namespace admission, privacy reconciliation or rollout requires separate authorization. No generation was rotated, and no hosted release state changed.

## H. Current regression results

| Baseline suite | Result |
| --- | --- |
| M1.1–M1.6D and relevant foundation fixtures | **285/285** passed, zero skips, first run. Retained 27-file scope under the offline network guard. Raw Node spec output supplied the counts because the receipt's TAP summary parser found no matching lines. No rerun. [Command and exit](../../.tmp/chat-m1-12-mutation-feed-restore-safety/foundation-receipt.json) · [Raw test output](../../.tmp/chat-m1-12-mutation-feed-restore-safety/foundation.log) |
| Chat logic and React Native | **235/235** Chat logic tests and **54/54** React Native interactions across 11 suites. All first-run exits 0. [Commands and logs](../../.tmp/chat-m1-12-quality/execution-receipt.json) |
| TypeScript and scoped ESLint | Both exit 0 with no diagnostics. Scoped lint covered 14 paths. [Quality receipt](../../.tmp/chat-m1-12-quality/execution-receipt.json) |
| Normal PostgreSQL authority and M1.10A | First run exit 0. **261 numbered assertions**, zero skips, **nine** concurrency/control assertions, **three** additional M1.2 authority suites and **22/22** API signatures. Includes the active-cluster overlapping-write horizon and terminal retention checks. The harness used the retained schema-only catalog and a new, network-disabled PostgreSQL 17.6 fixture. [SQL execution receipt](../../.tmp/chat-m1-12-normal-sql/execution-receipt.json) · [SQL test log](../../.tmp/chat-m1-12-normal-sql/terminal-decision-retention.log) |

## I. Hosted recovery limitations

This rehearsal used a logical dump in a newly initialized cluster. Filesystem-level and WAL-based recovery follow a different PostgreSQL path. A hosted physical recovery may preserve more native transaction state, while a point-in-time rewind can still discard later mutations and roll back stored generation metadata. Hosted Supabase behavior, first-boot isolation, Storage object recovery and safe admission of a signed recovery client all remain unverified. [PostgreSQL file-level backup](https://www.postgresql.org/docs/17/backup-file.html) · [Supabase managed restore behavior](https://supabase.com/docs/guides/platform/clone-project)

## J. Final verdict

**M1.12 LOCAL BLOCKED on legacy-compatible recovery admission and generation-aware resynchronization.** The current logical recovery path demonstrably fails. Baseline live ordering and authorization passed. The next decision is whether recovered Chat may require a generation-capable client and a separately approved server-side admission gate. If approved, implement the bounded design and repeat the independent restore certification. No hosted operations, provider spending or retained-container changes occurred.
