# Betweener Chat M1.12C generation-aware client

**Verdict** M1.12C LOCAL BLOCKED  
**Implemented and verified** Generation discovery, scoped healthy v1 sync, durable incompatibility hold and recovery work fencing  
**Blocker** Mobile has no admitted archive and live transport, authoritative owner-scoped canonical snapshot, or reconciliation completion proof. Full recovery and staging remain blocked.

## Baseline and verified server contract

Branch `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`. The initial worktree had 175 Git status entries. All nine original Chat SQL migration hashes and the tenth Package 1 migration match the retained M1.12B receipt. The synthetic recovery archive and pinned reports and evidence matched. [Baseline status](../../.tmp/chat-m1-12c-generation-aware-client/baseline-git-status.txt) · [M1.12A design](chat-m1-12a-restore-generation-design.md) · [M1.12B result](chat-m1-12b-server-recovery-generation.md)

| Actual Package 1 surface | Mobile behavior |
| --- | --- |
| Authenticated `public.rpc_chat_recovery_generation()` | Accepts `normal` with `recoveryRequired: false` and verified UUIDs `generationId` and `targetId`. A valid recovered identity is `recovery_required` with `recoveryRequired: true`. `hold` carries no IDs. Missing, malformed or unavailable responses grant no permission. |
| `public.rpc_chat_mutation_page(text,text,integer)` | The healthy server retains the v1 numeric cursor contract. The client probes it before granting first admission, and revalidates generation and target before applying an incremental page or baseline turnover. The recovered server raises `CHAT_CLIENT_UPGRADE_REQUIRED`. No legacy timestamp or raw feed fallback is used to bypass a hold. |
| `private.chat_recovery_start(uuid)`, `private.chat_recovery_capture_live_boundary(uuid)`, `private.chat_recovery_mutation_page(uuid,text,text,integer)` | Restricted to the private recovery reader. Mobile cannot execute them. The finite live pass's `complete` and `resumeCursor` prove a feed range only. Archived events are invalidations or removals against current authorization. They cannot establish a complete canonical projection. |

Fresh synthetic PostgreSQL 17.6 applied the ten frozen SQL migrations and confirmed public discovery plus the missing authenticated EXECUTE grants. The actual SQL JSON was passed through the real client admission parser and scope logic in the offline fixture. The retained Package 1 restore receipt independently proves 12 archived events and native `748:64`, and 15 events across two segments on the second restore. That evidence used privileged test roles. [Server migration](../../supabase/migrations/20261120215258_chat_recovery_generation.sql) · [Current SQL run](../../.tmp/chat-m1-12c-generation-aware-client/sql/attempt-1.log) · [Actual discovery response](../../.tmp/chat-m1-12c-generation-aware-client/sql/actual-generation-response.json) · [Retained restore receipt](../../.tmp/chat-m1-12b-server-recovery-generation/betweener-chat-m112b-ec7bb0c66e4e/receipt.json)

## State machine and durable checkpoints

| State | Client behavior |
| --- | --- |
| `NORMAL` | The authenticated session has verified generation and target, the v1 contract and a persisted per-owner binding. Incremental cursor use is scoped to that identity. A pre-existing unversioned cursor is reset with its baseline markers in the same transaction as first healthy binding, then the ordinary owner-scoped canonical baseline rebuilds. |
| `GENERATION_MISMATCH` | A changed target/generation or authoritative `recovery_required` retires active permission leases. Persist the new observed identity and retain the previous active identity, cursor and data for later reconciliation. |
| `RECOVERY_BLOCKED` | While startup discovery cannot prove compatibility, the app hides cached Chat content and pauses remote Chat work. Network errors, malformed metadata and server `hold` are retried without writing a fictitious generation. Confirmed incompatibility latches durably and cannot clear after restart or an apparent return to the old normal identity. |
| `RECONCILING` | Reserved for an authenticated, server-admitted historical traversal with a completeness boundary. The current mobile/server pairing cannot enter it. |
| `RECOVERED` | Reserved for atomic promotion of a reconciled projection and compatible live cursor after a proven barrier. The current repository rejects this transition. |

SQLite schema v12 adds owner-scoped generation state. The active binding, observed identity, phase and numeric checkpoint are read under the serialized repository and written with compare-and-set inside SQLite transactions. The same transaction checks generation for mutation application, then writes canonical updates/removals, thread summary and cursor together. Fresh generation admission requires the durable write and healthy feed check. An authentication lease and an independent generation permission lease retire asynchronous results when either changes. Storage failures leave permission closed. Ordinary account switching preserves queued work and recorded holds. Explicit local account erasure includes its generation row. No production SQL migration was changed.

## Historical reconciliation and live resumption

An authoritative restore puts the owner out of ordinary synchronization. The worker preserves the old cursor, avoids mixing it with new tuples, and stops outbox dispatch and receipt writes. The list and thread withhold cached conversation and media projection. Same-owner holds keep the composer mounted. Owner-bound media leases and view-once requests retire on admission change. Old Realtime callbacks cannot wake a newly admitted session. In-app Chat message and reaction toasts also retire with their captured admission, including queued toasts and pending notification hydration. In a verified healthy generation, Realtime wakes canonical pulls, while current authorization and canonical receipt fields continue to govern projection. Foreground and reconnect reverify. Previously admitted local work can remain available during ordinary foreground network loss until a recheck is required. A cold offline start with no authoritative current verification stays held.

No recovered archive page was applied by mobile in this milestone. Reconstructing via cached keys or treating private SQL range completion as recovery success could preserve stale rows or resurrect deleted or subsequently revoked content. The required authoritative mechanism must provide an owner-scoped canonical manifest and version/visibility evidence, H0 before the manifest, ordered archive replay, H1 after the manifest/archive scan, and a current, session-scoped completion/admission proof. Only then can the client commit a reconciled projection and its new-generation live cursor together. Account switches, lost pages, pending `outbox` authority, tombstones, receipts and attachment permissions must remain bound to that proof. The protocol may reuse the existing SQL range primitives. It requires a separately approved server-facing contract before the client can promote.

Pending text/media references, stable operation IDs, terminal denials and existing private-media cleanup remain under the prior repository, outbox and Auth ownership controls. The generation hold adds no delete or retry path. It neither grants signed media or view-once access nor fabricates Sent, Delivered or Read. Draft preservation is verified for the tested state and existing local fixtures. Native picker, recorder and temporary filesystem lifecycle require device verification.

## Changed-file inventory

| Area | Exact paths |
| --- | --- |
| Generation discovery, dispatch and ordered worker | `lib/chat/sync/chat-generation-admission.ts`, `lib/chat/sync/chat-owner-mutation-sync.ts`, `lib/chat/outbox/chat-outbox-dispatch.ts` |
| SQLite v12 | `lib/chat/local/chat-schema.ts`, `lib/chat/local/chat-migrations.ts`, `lib/chat/local/chat-repository.ts`, `lib/storage/sqlite.ts` |
| Chat UI and lifecycle | `app/_layout.tsx`, `app/(tabs)/chat.tsx`, `components/ChatRealtimeHydrator.tsx`, `components/InAppToasts.tsx`, `components/chat/ChatScreen.tsx`, `components/chat/ChatRecoveryStatus.tsx`, `lib/chat/chat-list-actions-service.ts`, `lib/chat/hooks/use-chat-list-sync.ts`, `lib/chat/hooks/use-chat-recovery-admission.ts`, `lib/chat/hooks/use-chat-thread-message-ui.ts` |
| Regression tests | `__tests__/ChatRecoveryAdmission.interaction.test.tsx`, `__tests__/chat-generation-admission.regression.test.cjs`, `__tests__/chat-local-mutation-repository.regression.test.cjs`, `__tests__/chat-message-integrity.regression.test.cjs`, `__tests__/chat-outbox-auth-retention.regression.test.cjs`, `__tests__/chat-owner-mutation-sync.regression.test.cjs` |
| Documentation | `docs/releases/chat-m1-12c-generation-aware-client.md` |

## Regression results

| Verification | Result |
| --- | --- |
| Real offline PostgreSQL, inherited relationship prerequisite and 10 Chat SQL migrations | **PASS.** Six mobile discovery/privilege checks, 261 pgTAP assertions, nine concurrency/decision assertions, three authority scripts and 22/22 retained signatures. Recovery was not activated. |
| Package 2 focused generation, worker and real SQLite | **PASS.** 36/36 including actual SQL provider response in the client fixture. Final owner-worker focused rerun 6/6 after liveness fencing. |
| Foundation and Chat logic | **PASS.** 304/304 foundation and 235/235 Chat logic. |
| React Native | **PASS.** 56/56 across 12 suites on broad rerun. After the final Chat toast fence and status edit, the focused recovery interaction suite passed 2/2. The toast module itself was linted and remains a native interaction check. |
| Scoped ESLint and TypeScript | **PASS.** 29-path lint. Final toast/status scope lint also passed. The final isolated TypeScript no-emit check exited zero with no diagnostics. |

[PostgreSQL run](../../.tmp/chat-m1-12c-generation-aware-client/sql/attempt-1.log) · [Focused verification](../../.tmp/chat-m1-12c-generation-aware-client/focused-final.log) · [Worker final rerun](../../.tmp/chat-m1-12c-generation-aware-client/owner-worker-final.log) · [Broad logic receipt](../../.tmp/chat-m1-12c-quality/attempt-3/logic-execution-receipt.json) · [Broad React Native receipt](../../.tmp/chat-m1-12c-quality/attempt-3/react-native-receipt.json) · [Scoped lint receipt](../../.tmp/chat-m1-12c-quality/attempt-3/scoped-eslint-receipt.json) · [Final focused RN](../../.tmp/chat-m1-12c-quality/toast-focused-rn.log) · [Final focused lint](../../.tmp/chat-m1-12c-quality/toast-focused-eslint.log) · [Final TypeScript receipt](../../.tmp/chat-m1-12c-quality/attempt-4/types-execution-receipt.json)

| Requested scenarios | Current evidence |
| --- | --- |
| Initial discovery, healthy same generation, malformed and missing responses, network loss | Passing generation/dispatch and worker tests. A real PostgreSQL healthy discovery is accepted. Pre-admission v1 failure holds remote work. |
| Old `13337:63`, target mismatch, logout, A→B→A, background/foreground and restart | Passing admission, serialized SQLite, paused-worker and interaction tests. No stale callback or saved numeric checkpoint authorizes work in another scope. Restart with pending photo retains the hold, old cursor and pending operation. |
| Tombstones, receipts, reactions, pending sends, media and privacy | Passing healthy Chat regressions and existing authorization, receipt and media suites. Held projections and late Realtime callbacks are tested with local React Native fixtures. Native view-once lifecycle, private-cache bytes and recorder interruption remain device checks. |
| Archive replay of 12, two sealed segments, interruption and duplicate replay, concurrent live event `748:64` | Private server semantics verified in the retained M1.12B SQL fixture. Mobile verifies incompatibility and blocks these pages. Canonical snapshot recovery, restart after partially applied archive, live promotion and a no-gap end-to-end proof are **BLOCKED**. |

### Attempt history

- The first SQLite run still expected schema v11. The assertion was updated for the intended v12 migration and the real SQLite rerun passed 21/21. [Initial SQLite log](../../.tmp/chat-m1-12c-checkpoint/sqlite-attempt-1.log) · [Passing SQLite log](../../.tmp/chat-m1-12c-checkpoint/sqlite-attempt-2.log)
- One early integrated restart test hit its existing 10-second threshold when run alongside lint. An isolated rerun passed with the same threshold, and the final broad Node run also passed. [Timeout](../../.tmp/chat-m1-12c-generation-aware-client/integrity-focused-first.log) · [Isolated rerun](../../.tmp/chat-m1-12c-generation-aware-client/integrity-isolated-rerun.log)
- The first broad React Native run failed one new test because its hoisted mock captured an undefined Realtime export. The mock was corrected and all 12 suites passed. [Initial RN receipt](../../.tmp/chat-m1-12c-quality/attempt-2/react-native-receipt.json) · [Passing RN receipt](../../.tmp/chat-m1-12c-quality/attempt-3/react-native-receipt.json)

## Compatibility, approval boundary and native checks

| Client and backend pairing | Result |
| --- | --- |
| M1.12C with healthy Package 1 backend | Healthy operation after authenticated negotiation, verified v1 feed and local v12 binding. |
| M1.12C with backend predating discovery | Chat held. Absence of the RPC cannot prove compatibility. |
| M1.12C with a recovered Package 1 backend | Chat held. Public discovery is available, while owner-scoped replay, manifest and completion authority need the admitted gateway and server contract. |
| 1.1.1 or 1.2.0 with healthy backend | Existing server behavior as previously verified. This milestone did not build or retest installed binaries. |
| 1.1.1 or 1.2.0 with recovered backend | Existing v1 RPC rejects as designed. Direct Chat reads/writes, Edge, Realtime, Storage and bearer media require Package 3 enforcement. Restored service stays closed. |

A future client may present the authoritative generation and target plus a versioned, opaque checkpoint under a server-verified owner and Auth session. Package 3 must establish that scope and capability per request and return a safe upgrade/hold to unsupported clients. Self-reported versions or generation IDs cannot grant authority. Package 4 must verify restored target lineage and first-boot isolation, and Package 5 must certify full data recovery after these dependencies are available. The missing manifest and completion contract require explicit server scope before implementing any recovered-client promotion.

Physical iOS and Android follow-up includes offline cold start/resume, background/foreground and reconnect with old sockets, A→B→A and logout mid-fetch, queued text/photos/voice with process termination, photo picker and recorder activity across native AppState transitions, terminal denial after restart, view-once dismissal during download, and temporary-file and revoked-attachment cleanup. Record signed build identity and per-device SQLite, screen and request traces. Real hosted and native recovery remain unverified.

No hosted access, recovery activation, Edge work, native builds or provider spending occurred. Work stops at Package 2.
