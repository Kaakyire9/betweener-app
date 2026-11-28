# Chat M1.6C moderation notice identity isolation

**M1.6C verdict — LOCAL PASS.** The original N1 collision is resolved. Moderation settles the exact owning operation and leaves canonical peer visibility and receipt state intact. Terminal photo recovery stays local once the decision is recorded. D1, D2 and R1 passed on the candidate. The frozen local aggregate passed all 253 tests. Staging remains blocked pending independent recertification and the earlier release decisions.

## Baseline and preserved evidence

- Branch `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`. The starting worktree had 136 modified or untracked paths and zero staged changes. The pre-edit manifest records Git status, SHA-256 for existing changes, all seven proposed migrations and 138 prior evidence files. The M1.6R baseline manifest was unchanged at SHA-256 `3b89957ca92754efdb1d3b907800347916bf008edaef117dfbb286f412116bdf`. [Pre-edit manifest](../../.tmp/chat-m1-6c-moderation-identity/baseline.json)
- Baseline decisions and prior reproducers were recovered independently. M1.6A addressed hydration and consent denial. M1.6B addressed account-scoped media cache publication. M1.6R found a separate failure in the screen's moderation subscriber. [M1.6 certification](chat-m1-6-integrated-certification.md) · [M1.6A](chat-m1-6a-integrated-defect-remediation.md) · [M1.6B](chat-m1-6b-private-media-cache-isolation.md) · [M1.6R](chat-m1-6r-integrated-recertification.md)
- The post-edit inventory confirmed the same branch and HEAD, zero staged changes, no unexpected paths, all 138 protected evidence files intact, and no drift outside the eight listed deliverables. [Final SHA-256 inventory](../../.tmp/chat-m1-6c-moderation-identity/final-preservation.json)

## Reproduction and root cause

The original M1.6R fixture passed two controls and failed the cross-author collision. A pending owner photo and the peer's canonical photo shared a legacy `temp-image-…` client ID. The notice had the correct thread and owner, yet the screen discarded both rows and returned `[]` where the assertion required the peer's canonical UUID. After the repair, all three original assertions passed. The after fixture is a separate copy with the new VM bindings and functional state setter. It uses the same rows, event and outcome assertions. [Original fixture](../../.tmp/chat-m1-6r-recertification/media-rejection-author-scope.test.cjs) · [Before](../../.tmp/chat-m1-6c-moderation-identity/n1-before.log) · [After fixture](../../.tmp/chat-m1-6c-moderation-identity/n1-after-fixture.test.cjs) · [After result](../../.tmp/chat-m1-6c-moderation-identity/n1-after.log)

The second failure was at the local settlement boundary. A synthetic authoritative photo rejection followed by an injected SQLite abort escaped to the generic outbox error handler. The outbox reset the operation to `queued`. Retrying a definitive decision could invoke publication again. A separate regression reproduces this before the product correction. [Disk-fault reproduction](../../.tmp/chat-m1-6c-moderation-identity/moderation-outbox-storage-fault-first-run.log)

The finalizer returns a conclusive image-policy result such as `image_content_not_allowed` or `image_review_required`. The outbox retains the authenticated owner, peer thread, stable local ID and attachment references from the original operation. SQLite settles and notifies its owner-scoped thread listeners. The notice bus forwards the safe reason and operation identity alongside hydration. The screen's original subscriber lost the sender boundary when it filtered the existing message list by client alias. The direct view-once publisher shares that subscriber. [Notice contract](../../lib/chat/moderation/chat-media-rejection-notice.ts) · [Outbox settlement](../../lib/chat/outbox/chat-outbox-service.ts#L263)

## Identity and settlement contract

1. Canonical records use the server message UUID in the authorized conversation. The author and participant pair give the record its context. Canonical receipt state still comes from authenticated server receipt fields.
2. Pending records belong to one account and conversation. Their local/outbox identity carries the originating sender and stable client message ID. SQLite correlation additionally requires a local-only row. In the screen, `getOptimisticChatClientId` limits correlation to the supported temporary-ID namespace. Same-author canonical reconciliation continues within the scoped thread.
3. A conclusive rejection from the account-bound dispatch settles that exact outbox item. The SQLite transaction changes the operation to `cancelled`, clears any retry deadline, records `MEDIA_POLICY_REJECTED`, deletes the owner's pending projection and related local media/view-once rows, and refreshes that owner's thread summary. A duplicate, already sent, cancelled or nonmatching operation makes no second transition and sends no second notice. Payload metadata and the client identity stay on the terminal outbox record until normal retention expires. Existing moderation policy cleans the rejected staged bytes and previews. The notice carries only safe guidance, so a replacement photo requires a new send.
4. The notice targets only pending photo projections authored by its owner in the committed conversation. Both the callback and queued state updates check the current session generation and thread. A canonical row with the same client alias keeps its contents and receipt state. The notice is transient. A direct view-once rejection may show guidance when no pending bubble exists. A retired account or thread cannot adopt the event.
5. If SQLite cannot commit the discard, the client attempts a durable terminal `failed` marker with no retry deadline. The next eligible flush can complete local settlement and cleanup. Media replacement, album mutation and generic requeue cannot reset this marker. If both writes fail, the live process fences the exact operation by account, thread, client ID and outbox row ID and retries settlement only. The original dispatch generation controls whether recovery can publish a notice. After process death with both writes rejected, no local rejection fact survives. The backend still decides publication. This is an explicit storage-outage limit. [Screen subscriber](../../components/chat/ChatScreen.tsx#L915) · [Outbox](../../lib/chat/outbox/chat-outbox-service.ts#L263) · [Repository](../../lib/chat/local/chat-repository.ts#L1645) · [Reconciliation](../../lib/chat/message-list-reconciliation.ts#L146)

## Exact changed-file inventory

| File | Change |
| --- | --- |
| [`components/chat/ChatScreen.tsx`](../../components/chat/ChatScreen.tsx) | Scopes transient notice updates and legacy failed-photo filtering to the current owner, thread and pending identity. Clears guidance when the owning session retires. |
| [`lib/chat/attachments/chat-attachment-error.ts`](../../lib/chat/attachments/chat-attachment-error.ts) | Recognizes the canonical local policy reason as terminal. |
| [`lib/chat/local/chat-repository.ts`](../../lib/chat/local/chat-repository.ts) | Stores the normalized reason, reports whether the exact discard committed and prevents replacing or requeuing the durable marker. |
| [`lib/chat/outbox/chat-outbox-service.ts`](../../lib/chat/outbox/chat-outbox-service.ts) | Publishes one notice after settlement. Fences failed local settlement, preserves the original operation and retries local cleanup without resubmitting media. |
| [`__tests__/chat-moderation-notice-identity.certification.cjs`](../../__tests__/chat-moderation-notice-identity.certification.cjs) | Executes the real screen notice subscriber with synthetic state, account/thread changes and Realtime reconciliation. |
| [`__tests__/chat-local-mutation-repository.regression.test.cjs`](../../__tests__/chat-local-mutation-repository.regression.test.cjs) | Extends SQLite collision, rollback, session and terminal mutation coverage. |
| [`__tests__/chat-message-integrity.regression.test.cjs`](../../__tests__/chat-message-integrity.regression.test.cjs) | Adds authoritative photo rejection and SQLite recovery fixtures. |
| `docs/releases/chat-m1-6c-moderation-identity-isolation.md` | Records the repair, regression matrix and release limits. |

## Identity-invariant matrix

**PASS** applies to the named local regression boundary. Source inspection and simulations leave the unexercised variants **NOT VERIFIED**.

| Operation | Authoritative identity | Ownership check | Regression evidence | Result |
| --- | --- | --- | --- | --- |
| Atomic enqueue and retry | Owner, thread, sender, stable client ID and outbox row | Enqueue binds sender and receiver. Dispatch pins session and revalidates completion. | Lifecycle and atomic UI suites | PASS |
| Pending settlement and hydration | Same-thread, same-author client correlation. Canonical UUID for confirmed rows. | Exact SQLite owner/author/local-only predicate and scoped hydration | Original D1, adapted N1, dedicated notice and SQLite suites | PASS |
| Moderation notice and legacy failed projection | Owner, thread, sender and temporary photo identity | Generation and thread rechecked on delivery and React state application | Original N1, subscriber tests, notice interaction suite | PASS |
| Failed media and cleanup | Outbox ID and scoped draft/attachment references | Owner generation and committed terminal operation. Local fallback blocks replay. | SQLite fault/restart, stale settlement and photo/album cancellation coverage | PASS |
| Terminal consent failure | Authenticated response tied to the owning pending operation | Generation check and exact guarded denial classification | Original D2, account-switch/duplicate and retry cases | PASS |
| Reactions | Canonical message UUID and reactor user ID | Active thread context and authenticated write policy | React Native reaction and mutation suite. Dedicated dual-author live interaction stays unexercised. [Client](../../lib/chat/chat-thread-remote-service.ts) · [Authority](../../supabase/migrations/20261119123000_chat_message_write_authority.sql#L193) | PASS for exercised boundary |
| Replies and quoted rows | Canonical target UUID | Participant-pair lookup and server validation of quoted parent | Interaction tests and M1.2 SQL. Pending quote retargeting and the collision-specific composition variant remain unexercised. [Authority](../../supabase/migrations/20261119123000_chat_message_write_authority.sql#L46) | PASS for canonical boundary |
| Edit | Exact canonical UUID | Author check in client and message action RPC | Offline mutation and SQL role assertions | PASS |
| Delete for me | Canonical UUID and authenticated viewer | Viewer-scoped hide/tombstone | Mutation and two-account SQL assertions | PASS |
| Delete for everyone | Canonical UUID | Author and conversation checks | Mutations, history recovery and SQL role assertions | PASS |
| Dismiss an unsent local bubble | Pending local ID and owner/thread | Pending operation and scoped row lookup | Source review found that a client alias is also passed to local deletion. Supported pending IDs use `temp-` and canonical IDs use UUIDs. An imported client alias outside this namespace is unverified. [Screen](../../components/chat/ChatScreen.tsx#L7900) | NOT VERIFIED for irregular historical aliases |
| Delivery and read acknowledgement | Canonical UUID and recipient identity | Thread pair, authenticated recipient and current generation | Receipt, private seen, logout and out-of-order cache regressions | PASS |
| Realtime and mutation feed | Canonical UUID, participant pair and mutation order. Author-aware correlation for optimistic rows. | Session, account and conversation fences | D1, out-of-order notice fixture, offline replay and combined SQL | PASS |
| Search | Exact canonical UUID and participant pair | Guarded thread query and stale-request cancellation | Source inspection. Browse interactions cover the media hub. Collision, delayed results and account-transition behavior together remain unexercised. [Screen](../../components/chat/ChatScreen.tsx#L5628) | NOT VERIFIED for collision across navigation |
| Conversation summaries | Owner/thread key and last canonical message UUID | Owner-scoped refresh and authorized RPC | SQLite rollback and refresh, M1.2 SQL | PASS |
| Pagination | Canonical timestamp and UUID tie-breaker | Participant pair and thread-scoped query | Tied timestamps, mutation recovery and previous history cursor checks | PASS |
| Rejected binary reuse | A new authorized send with a new attachment | Existing moderation policy removes rejected bytes from sender staging | Media rejection and cancellation tests | UNSUPPORTED as an automatic retry |

## Required scenario coverage

| Scenario | Local result and boundary |
| --- | --- |
| 1–3. Cross-author legacy collision, rejected pending photo beside peer text, rejected pending text beside peer photo | PASS. The subscriber covers the image notice, and SQLite/outbox covers the genuine guarded text denial. |
| 4–5. Same-author replay and separate threads sharing an alias | PASS. The canonical UUID and receipt remain intact, and another thread's notice leaves the open thread intact. |
| 6–9. Offline rejection, switching, logout and repeated events | PASS at the local boundaries. The D2 reconnect and guarded-error decode are exercised with the outbox. Synthetic image notices and SQLite settlement exercise session retirement and duplicate application. |
| 10–11. Out-of-order Realtime and terminal state after restart | PASS with actual merge functions and disk-backed SQLite. |
| 12–13. Album/photo cancellation and view-once rejection | PASS at the synthetic transport and notice boundaries. Native picker, transfer and view-once behavior remain unverified. |
| 14. Reactions and replies | PASS for canonical UUID behavior. Dedicated paired interaction with a colliding legacy alias remains NOT VERIFIED. |
| 15–16. Delete-for-me, delete-for-everyone, Read/Delivered | PASS at authorization and mutation/receipt reconciliation boundaries. |
| 17. Search and hydration | Hydration PASS. Search uses canonical identity. The collision with in-flight navigation or account switching remains NOT VERIFIED. |
| 18. SQLite error during rejection | PASS for rollback, recorded marker across restart and in-process recovery when both writes fail. See the process-loss limit above. |
| 19–20. Transient retry and terminal consent denial | PASS. Network, 429, 5xx and auth recovery retain identity. D2 denial has no automatic deadline or resend. |

## Combined database check

`node scripts/test-chat-authorization-local.cjs --integrated-certification` passed in a disposable PostgreSQL 17.6 container without network access. It restored the retained pre-milestone schema at SHA-256 `d7e10a29ffe9eac258fe38d781a7b398bc3f99dca5fa30e1c60e93c1b2c74517`, applied the relationship prerequisite and all seven migrations in order, preserved 19/19 selected API signatures and passed 215 numbered assertions plus three M1.2 suites with zero skips. The fixture was removed. The default sandbox run could not open the Docker named pipe. The first approved local attempt timed out before restore completed. The timing-only diagnostic retry kept the harness, limits and assertions unchanged and passed. All 17 SQL boundary hashes match M1.6R. This qualifies the retained synthetic baseline and covered contracts. Installed production schemas and binaries remain outside this proof. [Hashes](../../.tmp/chat-m1-6c-moderation-identity/sql-baseline-hashes.json) · [Permission failure](../../.tmp/chat-m1-6c-moderation-identity/sql-default-db0b67d444cc4d49807ef62af71d874d.log) · [Timeout](../../.tmp/chat-m1-6c-moderation-identity/sql-combined-local-27ed32ecfcc2478193ec63b0267e9eef.log) · [Passing retry](../../.tmp/chat-m1-6c-moderation-identity/sql-combined-local-retry-4d9191f2b80649668c62750750c74dcb.log)

## Local regression and aggregate timeout

The Node and Jest checks ran with an offline network guard. The foundation list reused the 25-file M1.6R command with the new notice file appended. Counts across rows overlap. [Prior command configuration](../../.tmp/chat-m1-6r-recertification/test-commands.json)

| Command or fixture | Result | Evidence |
| --- | --- | --- |
| Original N1 and equivalent before/after command | 2 passed and 1 failed before. 3 passed after. | [Before](../../.tmp/chat-m1-6c-moderation-identity/n1-before.log) · [After](../../.tmp/chat-m1-6c-moderation-identity/n1-after.log) |
| Dedicated subscriber and SQLite repository after initial repair | 25 passed, including 9 notice tests. The additional async SQLite mutation-guard test passed separately and is included in the final foundation run. | [Initial candidate](../../.tmp/chat-m1-6c-moderation-identity/moderation-ui-sqlite-candidate.log) · [Mutation guard](../../.tmp/chat-m1-6c-moderation-identity/moderation-sqlite-restart-mutators-first-run.log) |
| Actual outbox and failed SQLite settlement | The first check reproduced `queued`. Final recovery checks passed 2/2. | [Reproduction](../../.tmp/chat-m1-6c-moderation-identity/moderation-outbox-storage-fault-first-run.log) · [Recovery](../../.tmp/chat-m1-6c-moderation-identity/moderation-outbox-storage-fault-both-candidates.log) |
| Initial post-fix foundation run, `--test-concurrency=2` | 251 passed. The lifecycle case took 14.92 s against its 15 s timeout. | [Concurrent run](../../.tmp/chat-m1-6c-moderation-identity/foundation-concurrency-2.log) |
| Final candidate extended foundation run, `--test-concurrency=1` | 252 passed, 1 cancelled, exit 1. The same existing lifecycle case hit the 15 s timer and reported 56.22 s elapsed. All new moderation, D1, D2 and R1 assertions passed. | [Serial run](../../.tmp/chat-m1-6c-moderation-identity/foundation-concurrency-1.log) |
| Final candidate lifecycle case in isolation | 1 passed in 9.98 s. The fixture's original 15 s timeout stayed in effect. | [Focused rerun](../../.tmp/chat-m1-6c-moderation-identity/lifecycle-timeout-focused.log) |
| Final candidate aggregate, `--test-concurrency=2`, other test runners idle | 253 passed, zero failures, cancellations or skips. The lifecycle case took 3.13 s. Total command time was 36.9 s. | [Final aggregate](../../.tmp/chat-m1-6c-moderation-identity/foundation-final-concurrency-2.log) |
| `npm.cmd run test:rn` with the scoped path list | 11 suites and 53 tests passed. | [React Native interaction results](../../.tmp/chat-m1-6c-moderation-identity/rn.log) |
| `npm.cmd run test:chat-logic` | 235 passed, zero skips. | [Chat logic](../../.tmp/chat-m1-6c-moderation-identity/chatlogic.log) |
| `npm.cmd run typecheck` | Exit 0, no diagnostics. | [TypeScript](../../.tmp/chat-m1-6c-moderation-identity/typecheck.log) |
| `node node_modules/eslint/bin/eslint.js` on the seven changed source and test files | Exit 0, no diagnostics. | [Scoped lint](../../.tmp/chat-m1-6c-moderation-identity/lint.log) |

M1.6R already recorded this exact case timing out at 17.32 s in the aggregate and passing standalone at 9.06 s. The M1.6C serial timeout shows that file-level test concurrency alone cannot explain the issue. The focused rerun and the final aggregate both completed the affected lifecycle with the original timeout. Cold TypeScript transforms, resource contention and event-loop scheduling are plausible. These runs did not measure their individual contributions, and the exact cause remains **undetermined**. No sustained deadlock was observed. Carry the recorded cancellation into recertification as an aggregate stability risk. [M1.6R aggregate](../../.tmp/chat-m1-6r-recertification/foundation.log) · [M1.6R isolated lifecycle](../../.tmp/chat-m1-6r-recertification/lifecycle.log)

## Remaining release and device gates

- M1.6C adds no migration, backend API change, Edge Function, or receipt contract. It repairs candidate client behavior. Already installed clients retain their existing subscriber and status presentation until upgraded. Existing canonical IDs and prior schema ordering are preserved.
- Keep the M1.6R blockers for direct profile-signal acceptance on 1.1.1, legacy push registration and provenance, candidate photo preflight against production v35, pending legacy view-once, ambiguous historical recipient binding, old inferred ticks, private seen/public Read/badge convergence, legacy offline mutations and pre-upgrade native cache residue. A future clean recertification should freeze the exact candidate and evaluate those deployment decisions separately. [M1.6R release register](chat-m1-6r-integrated-recertification.md#compatibility-adjudication)
- On physical iOS and Android, exercise a seeded cross-author collision with a photo and with an album, reconnect after rejection, terminate and relaunch, switch A → B → A during moderation and in-flight rendering, dismiss a loading view-once item, and check the notice's accessibility announcement and focus. In the same runs verify canonical peer receipt state, native storage pressure, sender staging cleanup and R1 voice/image/thumbnail/upgraded-cache boundaries. Use synthetic accounts on two devices in a separately authorized staging environment. The local verification used real client modules, desktop SQLite/PostgreSQL and mocked native/provider boundaries.
