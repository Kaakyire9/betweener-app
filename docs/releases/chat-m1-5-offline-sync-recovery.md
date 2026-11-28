# Chat M1.5 — Offline sync and conversation recovery

**M1.5 LOCAL PASS** for the candidate and proposed database. Physical-device, mixed-version staging, and hosted rollout verification remain open.

## Baseline and reproduction

The checkout began at `efc49b4d058de10e49955975fb8dfa9b871858a3` on `feature/betweener-live`. The working tree contained the prior four milestones and the retained Chat 360° evidence under `.tmp/chat-production-audit-20261119/`. M1.5 preserves those changes and reports. [M1.1](./chat-m1-1-message-integrity.md) · [M1.2](./chat-m1-2-authorization-privacy.md) · [M1.3](./chat-m1-3-canonical-message-receipts.md) · [M1.4](./chat-m1-4-photo-media-compatibility.md)

| Confirmed baseline | Root cause and local evidence |
| --- | --- |
| A 26-item outbox drained 25 | The actual SQLite repository and SDK-backed outbox selected one limited batch. The remaining eligible row had no retry deadline, so the scheduler did not wake for it. |
| A historical edit and a tied new arrival were missed | The active thread queried `created_at > cursor`. An edited older message and a separate message with exactly the boundary timestamp produced an empty result in the synthetic query replay. |
| History skipped identical timestamps | The old local and remote history predicates used `created_at < boundary`. With three equal timestamps and a two-row first page, the next SQLite page could never return the third row. |
| Same-millisecond client identity could collide | The same clock value produced the same date-send identifier in two independent executions. Single-media placeholders also used a clock-only ID. Several other existing paths already used secure random IDs. |

## Queue and identity

One authenticated generation drains each owner's eligible queue in stable `(created_at, id)` order. A pass claims up to four pages of 25 operations. An explicit caller limit remains a per-pass cap. A due-time cutoff prevents retry loops within that pass. The repository checks current status when claiming a row, so a stale selection cannot restart a cancelled or settled operation. A short continuation wakes further eligible work. Transient retries keep their persisted deadlines, and known loss of connectivity stops further sends until recovery. Permanent failures remain visible for explicit recovery. Logout or an account-generation change retires network and settlement work without discarding the originating owner's pending operation.

New date, single-media placeholder, quick-reply and compatibility IDs use cryptographically random UUIDs or an existing random attachment identity. Each identity is persisted and reused through retries. Pending and published historical IDs are preserved. Canonical and optimistic records reconcile by sender and client operation ID. Lost media responses still resolve the original published message before retrying the upload or finalization. Very old offline media with a retained ID rejected by the M1.4 format needs canonical lookup and an explicit new selection when the original never published.

## Canonical synchronization and history

PostgreSQL records owner-scoped message invalidations for inserts, edits, deletes, hides, reactions, public receipts, private seen state and view-once status. The feed returns only event and conversation identities. It derives the owner from the authenticated session. The client re-reads exact canonical messages and reactions under participant RLS, verifies every owner and peer binding, then atomically applies the page and cursor in SQLite v11. Delete-for-me and hard removal fence stale cache writes. Delete-for-everyone persists redacted tombstones. Canonical receipt evidence remains monotonic and distinct from private unread state.

The cursor is an exact decimal `transaction-id:event-id` pair scoped to one account. The feed orders by transaction ID and event ID, and only exposes transactions below the oldest in-progress transaction in the database snapshot. This prevents skipping a late commit whose cursor sorts before a transaction that committed earlier. A page advances only after every canonical lookup succeeds and the local projection commits. Repeated invalidations can share the same canonical re-read. An unrecognized or foreign cursor requests reset. The client revalidates cached canonical rows, preserves hide and receipt fences, and replays from `0:0`. Realtime wakes this pull. Foreground polling also covers dropped signals and commits delayed behind the transaction horizon.

History has an independent `(created_at, id)` anchor from the last authoritative remote page. It keeps the original PostgreSQL timestamp precision. Cache paging uses the equivalent normalized UTC tuple. An offline cache page never advances the server history anchor. Recent-page refreshes preserve already loaded history and yield to newer mutation projections. UUID ordering breaks timestamp ties consistently. System notices continue through their existing history and Realtime path.

## Multi-device consistency and privacy

| Surface | Convergence rule |
| --- | --- |
| Message content, edits and deletion | Each device eventually reads the current authorized server row. Existing backend edit and deletion rules determine accepted changes. M1.5 recovers changes committed elsewhere during disconnection. Existing edit and delete-for-everyone actions still require a successful server request. |
| Reactions | The current per-user canonical reaction set wins. An authorized empty set removes stale reactions. The device retries or re-reads after disconnection. |
| Sent, Delivered and Read | Sent requires server publication. Public Delivered and Read use M1.3 recipient acknowledgements and timestamps. A delayed snapshot cannot manufacture or lower receipt state. |
| Private seen and unread | Viewing an exact incoming message records owner-only seen state. The candidate inbox reads its owner-scoped unread counts. Private updates neither mark public Read nor go to the other participant. Already established legacy read evidence still counts for this account. |
| Read-sharing preference | **GATED.** Legacy 1.1.1 clients and existing push badge jobs still use legacy unread fields. The read-sharing toggle stays unavailable pending mixed-version and push counter convergence. A message viewed while fully offline may need a later eligible view before private or public acknowledgement can reach the server. |
| Outbox | Each device owns its own durable pending queue. Concurrent flush signals coalesce per owner on that device. Canonical operation identity and existing database idempotency resolve repeated requests. |

## Compatibility and deployment

| Combination | Behavior and dependency |
| --- | --- |
| Installed 1.1.1 and additive M1.5 database | Existing endpoints, columns, receipts and legacy media contracts remain. Installed clients retain their original offline and pagination behavior. They do not consume the new cursor or private unread endpoint. |
| Candidate 1.2.0 with all migrations | Receives durable mutation catch-up, deterministic history, private seen, and updated draining. Qualify account history, Realtime, local migration and multi-device behavior together. |
| Candidate 1.2.0 and pre-M1.5 backend | A missing feed leaves bounded recent history requests and existing Realtime available. Older missed mutations cannot be guaranteed by that backend. Deploy and validate the feed before qualifying or promoting the candidate. |
| Existing media and workers | M1.4 publication, upload origins, signed-access and storage authority stay in force. The new sync reads canonical references and preserves matching local files for authorized history. View-once still requires the existing claim. The M1.4 finalizer, retention and legacy-history rollout gates still apply. |
| Historical cached content | First use revalidates canonical IDs already in SQLite. PostgreSQL does not fan out all historical data. After baseline completion the thread uses SQLite instead of older unversioned warm snapshots. Earlier history without a SQLite entry loads through normal history pages. Pre-cutover offline uploads and historical source records retain existing identities and authority requirements. |

Deploy the verified historical prerequisites and the ordered M1.2, M1.3 and M1.4 changes before `20261119126000_chat_mutation_feed.sql`. Validate RPC visibility, RLS, owner-scoped cursor queries, transaction horizon, account-switch behavior, and feed growth in isolated staging under separate authorization. The append-only feed ships without pruning. A future retention policy must preserve active anchors or use the reset contract. Verify indexing and read latency with representative volume and long-lived transactions.

Keep the additive feed, prior guards and canonical data on rollback. A candidate with authoritative SQLite rows rejects legacy timestamp-only writes through its fallback path. Qualify an app downgrade against SQLite v11 before sharing that cache with older code. Preserve the durable outbox during any cache recovery. Removing the server feed requires a separately qualified client recovery plan. No historical ID rewrite or automatic legacy-media deletion is part of this milestone. [PostgreSQL snapshot and transaction functions](https://www.postgresql.org/docs/17/functions-info.html)

## Verification

| Local evidence | Result |
| --- | --- |
| PostgreSQL | 35 M1.5 assertions and 2 overlapping-commit checks passed. All four M1.2 suites passed again, along with 45 M1.3 and 57 M1.4 assertions. The network-disabled disposable fixture was removed after verification. |
| Queue and identity | 59 tests passed across real SQLite and synthetic SDK tests, including queue sizes 1, 25, 26, 50, 100 and autonomous continuation of a 101st. The suite covers outages, permanent failure, restart, concurrent attempts, and A → B → A retirement. |
| Client recovery and SQLite | 21 tests passed across recovery, history merge, the owner worker and SQLite projection. The suites cover long offline replay, restart, tied history, out-of-order/repeated responses, cursor reset, exact pair checks, private seen, tombstones and transaction rollback. |
| Chat logic | 233 tests passed. |
| Prior local milestone coverage | 135 supplemental Node tests and 13 React Native interaction and policy tests passed. These include UI enqueue, session-scoped outbox, push and receipt separation, photo-finalizer compatibility, immutable media, TUS recovery, signed-access rules and environment provenance. Some individual assertions overlap the queue suite. |
| Static verification | Application TypeScript, scoped ESLint, and diff checks passed. The broader unrelated Connect, Circle, and Live suites were outside this milestone run. |

The SQL suite reproduces with `node scripts/test-chat-authorization-local.cjs --offline-sync`. Client verification uses `npm.cmd run test:chat-logic` and the Node mutation, queue and local-repository fixtures listed below.

## M1.5 file inventory

| Area | Files |
| --- | --- |
| Database and harness | `supabase/migrations/20261119126000_chat_mutation_feed.sql`, `supabase/tests/chat_mutation_feed_m15.sql`, `scripts/test-chat-authorization-local.cjs` |
| Queue and identity | `lib/chat/local/chat-outbox-query.ts`, `lib/chat/local/chat-repository.ts`, `lib/chat/messages/chat-message-identity.ts`, `lib/chat/outbox/chat-outbox-service.ts`, `lib/offline/mutation-queue.ts` |
| SQLite recovery | `lib/chat/local/chat-db.ts`, `lib/chat/local/chat-message-write-batch.ts`, `lib/chat/local/chat-migrations.ts`, `lib/chat/local/chat-mutation-write.ts`, `lib/chat/local/chat-repository-mappers.ts`, `lib/chat/local/chat-schema.ts`, `lib/chat/local/chat-thread-local-revision.ts`, `lib/chat/local/chat-thread-summary-repository.ts`, `lib/storage/sqlite.ts` |
| Synchronization and pagination | `lib/chat/sync/chat-canonical-message.ts`, `lib/chat/sync/chat-history-cursor.ts`, `lib/chat/sync/chat-mutation-recovery.ts`, `lib/chat/sync/chat-owner-mutation-sync.ts`, `lib/chat/sync/chat-sync-service.ts`, `lib/chat/sync/chat-list-sync-service.ts`, `lib/chat/loading/thread-message-state-merge.ts`, `lib/chat/message-mappers.ts`, `lib/chat/message-list-reconciliation.ts`, `lib/chat/chat-thread-remote-service.ts` |
| UI integration | `components/ChatRealtimeHydrator.tsx`, `components/chat/ChatScreen.tsx`, `components/chat/types.ts`, `lib/chat/hooks/use-chat-list-sync.ts`, `lib/chat/hooks/use-chat-thread-local-state.ts`, `lib/chat/hooks/use-chat-thread-state-sync.ts` |
| Synthetic tests | `__tests__/chat-mutation-recovery.regression.test.ts`, `__tests__/chat-owner-mutation-sync.regression.test.cjs`, `__tests__/chat-local-mutation-repository.regression.test.cjs`, `__tests__/thread-message-state-merge.regression.test.ts`, `__tests__/chat-message-integrity.regression.test.cjs`, `__tests__/chat-attachment-queue.regression.test.ts` |
| Release evidence | `docs/releases/chat-m1-5-offline-sync-recovery.md` |

## Remaining physical-device evidence

On physical iOS and Android, verify a mixed 1.1.1/1.2.0 account and two candidate devices after a long offline interval, repeated reconnects, OS termination and A → B → A transitions. Verify deep history across tied pages, live edits and tombstones, private and public read behavior, user-visible queue recovery, native SQLite pressure, TUS resume, expired attachment links, and view-once consumption. Validate staged worker badges before exposing a read-sharing toggle. Hosted convergence, production performance, and native background scheduling remain unverified.
