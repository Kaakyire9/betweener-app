# Betweener Chat M1.12D authorized recovery contract

**Verdict** LOCAL BLOCKED for end-to-end client recovery  
**Verified scope** Authenticated, owner-scoped server traversal and transactional client staging. Ordinary Chat and prior outbox dispatch stay held.

## Frozen baseline

Branch `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`, with 182 initial Git status entries. All ten prior SQL migrations, the M1.12C candidate and the protected reports and synthetic archive matched their pinned hashes before implementation. The archive remains SHA-256 `e7e21bb6f8df3940f27b94924cf3da61bc8565ae1bca7b69a1bf08ff0c1944c3`. [Baseline Git status](../../.tmp/chat-m1-12d-authorized-recovery-contract/baseline-status.txt) · [M1.12A design](chat-m1-12a-restore-generation-design.md) · [M1.12B server contract](chat-m1-12b-server-recovery-generation.md) · [M1.12C client baseline](chat-m1-12c-generation-aware-client.md)

M1.12B supplies owner-scoped archived events and a live cursor boundary in PostgreSQL. The authenticated mobile role has no permission to execute those routines. M1.12C can discover a new generation, preserve the old numeric checkpoint and hold the UI, dispatch and private media. Authenticated clients previously had no verified way to stage a canonical message scope, traverse the bounded ranges or receive evidence of their traversal.

## Authenticated server interface

The forward migration [20261120232814_chat_authorized_recovery_contract.sql](../../supabase/migrations/20261120232814_chat_authorized_recovery_contract.sql) adds one authenticated RPC, `rpc_chat_recovery_step(p_generation_id, p_target_id, p_recovery_id, p_ack)`. Caller ownership comes from authenticated claims, with the Auth session verified against the matching live, unexpired account/session row. The endpoint checks generation and target under the same lock boundary as a generation change. A traversal is bound to that owner, Auth session, generation, target and an independently supported, expiring privacy evidence record. A missing, expired or changed authority keeps the RPC closed. Mobile can pass references to a traversal and page ACK only. Evidence, internal functions and mutation tables remain private. This migration creates no authority record and includes no activation procedure.

The owner evidence row declares the expected sealed owner event count from trusted recovery verification. The start, sealed range completion and final proof compare it with restored event rows. This detects missing rows relative to that declared count. It is not a substitute for verifying the artifact and independently reconciling privacy and authorization changes after the recovery point. Production evidence issuance and revocation remain operations prerequisites. [PostgreSQL function snapshot rules](https://www.postgresql.org/docs/17/xfunc-volatility.html) · [Supabase row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security)

## Snapshot, archived replay and completion

| Stage | Invariant |
| --- | --- |
| Manifest | Capture H0 before scanning the owner’s message IDs. A bounded UUID keyset walks through its recorded upper ID. A current projection includes only authorized participants' visible messages. New records and edits encountered during the scan are covered by the active interval. |
| Archive | Traverse sealed generations in segment and original event order. Treat events as owner-scoped invalidations with current canonical projections. Use payload-free removals for deleted or inaccessible records. |
| Catch-up | After manifest and archive acknowledgements, capture H1. Exhaust the active interval from H0 inclusive to H1 exclusive. Live PostgreSQL reads keep the existing strict snapshot horizon. The private feed can resume at H1 inclusive after completion. |
| Proof | The server records the exact issued page digest and random acknowledgement. Acks advance only the locked current traversal. Immutable range boundaries and a durable last acknowledgement make loss of the latest response idempotent. Final evidence includes the server-stored proof and signed resume cursor only after all three stages are acknowledged. |

Pages contain up to 16 scoped entries and obey a size limit. The server recalculates the pending projection at acknowledgment, so a changed page cannot be certified against stale content. An authenticated refetch can obtain the corrected page and fresh ACK. The API keeps stage state and digests rather than storing old page plaintext. It certifies traversal and acknowledgement, with SQLite durability enforced by the client write-before-ACK protocol.

Message projections enforce participant identity, live peer existence, owner hides, deleted timestamps and hidden-peer visibility. The visibility fingerprint invalidates a traversal if that out-of-feed authority changes. Legitimately retained participant text remains available under the existing block policy, without conferring consent for new sends. Canonical delivery and Read timestamps, separate private seen state and participant reactions use existing authority. The endpoint issues no storage URI, URL, encrypted key, preview, location payload, provider reference or view-once capability. Recognized legacy media encodings, locators and link-carrying bodies are left without a body for later authorized hydration. Media entries explicitly require reauthorization. Broader conversation preferences and message enrichment still require a complete authoritative client projection before reopening.

## Client checkpoint and pending work

SQLite v13 stores a quarantined staged projection, traversal id, page checkpoint, pending ACK and final proof under the owner and verified generation/target. Entries and checkpoint are committed in the same serialized transaction. A restart resumes the durable ACK only after Auth and generation checks. A pending page revision can be reissued and its own SQLite contribution replaced atomically, including omitted rows. A different account or retired session cannot commit its response. The old v1 cursor, canonical cache, pending outbox rows, stable client operation IDs, drafts and media references stay intact.

The client enters a visible reconciliation state while staging. A completed traversal remains held. It does not activate canonical cache or write/read dispatch, publish ordinary Realtime readiness, sign media or retry potentially dispatched operations. Expired or changed server authority and missing local progress hold recovery. Explicit sign-out clears that owner's staged bodies and ACKs. A reissued Auth session and an orphaned traversal require a fresh authorized restart pathway. No client boolean can create a proof or ordinary access. Prior healthy-generation v1 behavior remains covered by the existing negotiation path.

## Exact change inventory

| Area | Files |
| --- | --- |
| Server | `supabase/migrations/20261120232814_chat_authorized_recovery_contract.sql` |
| Client transport and admission | `lib/chat/sync/chat-historical-recovery.ts`, `lib/chat/sync/chat-generation-admission.ts` |
| SQLite stage and cleanup | `lib/chat/local/chat-schema.ts`, `lib/chat/local/chat-migrations.ts`, `lib/chat/local/chat-repository.ts`, `lib/storage/sqlite.ts` |
| Verification | `scripts/test-chat-authorized-recovery-local.cjs`, `__tests__/chat-local-mutation-repository.regression.test.cjs`, `__tests__/chat-generation-admission.regression.test.cjs`, `__tests__/chat-message-integrity.regression.test.cjs` |
| Documentation | `docs/releases/chat-m1-12d-authorized-recovery-contract.md` |

## Verification and reruns

| Test | Result |
| --- | --- |
| Authenticated PostgreSQL on the hash-pinned archive | **PASS**, 10 scenario groups on the final SQL. All 12 original owner events plus one event from a synthetic second sealed segment, one bounded active event and two additional post-proof live events through the private reader. Covered lost ACK, same-index refetch, cross-owner/session attempts, 18 expected denials, missing sealed row, hidden peer change, attachment metadata and legacy locator redaction, canonical receipts and reactions, private seen and live snapshot ordering. |
| Eleven-migration chain, healthy PostgreSQL | **PASS.** 261 pgTAP assertions, nine overlapping transaction/decision assertions, three authority scripts, six public discovery/privilege assertions and 22/22 retained API signatures. The runner pinned the exact final migration hash. |
| Client admission and SQLite v13 | **PASS**, 33/33 focused tests. The exact SQL wire fixture also passed 1/1 through the production parser and on-disk SQLite. All 34 focused cases, including that SQL wire bridge, passed again after the final parser changes. Authoritative page and ACK durability, restart, replacement with omitted rows, lost refetch, queued work, account fencing and sticky hold were verified. |
| Broader regressions | **PASS**, 307/307 foundation, 235/235 Chat logic and 56/56 React Native across 12 suites. The later page-refetch change is covered by the final foundation run and exact SQL wire fixture. |
| TypeScript and scoped ESLint | Scoped ESLint passed on the integrated candidate and on the final parser rerun. [Final parser lint](../../.tmp/chat-m1-12d-quality/attempt-3/scoped-eslint-receipt.json) The first TypeScript check found TS2322 in the recovery wire validator. The validator now explicitly narrows nullable text and matches the SQL page cap. Final isolated TypeScript no-emit passed with no diagnostics. [Final TypeScript receipt](../../.tmp/chat-m1-12d-quality/attempt-3/types-execution-receipt.json) |

The SQL fixture restored a read-only copy of the pinned synthetic archive into a fresh network-disabled PostgreSQL 17.6 container. It seeded test-only sealed ledger state and synthetic Auth sessions, with zero activation calls. The same owner fixture received all required pages before proof and tested interruption across PostgreSQL connections. It checked the resume cursor with the private reader, while mobile retained the hold. This is a current authenticated traversal test. Actual generation-activation coverage remains in the separate M1.12B receipt. The test containers were stopped and the retained archive stayed intact.

The initial SQL run passed seven groups. The final rerun added valid-but-unrelated owner, legacy object-locator and visibility-scope coverage. No unexpected rejection or timeout was recorded in the targeted SQL or SQLite runs. The first and final quality receipts are retained separately. [Initial TypeScript diagnostics](../../.tmp/chat-m1-12d-quality/attempt-1/typecheck.log)

[Initial SQL run](../../.tmp/chat-m1-12d-authorized-recovery-contract/betweener-chat-m112d-6c8603afc6aa/receipt.json) · [Final authenticated SQL receipt](../../.tmp/chat-m1-12d-authorized-recovery-contract/betweener-chat-m112d-4c7523792f38/receipt.json) · [Final healthy SQL log](../../.tmp/chat-m1-12d-authorized-recovery-contract/normal-sql-candidate/attempt.log) · [Retained M1.12B activation receipt](../../.tmp/chat-m1-12b-server-recovery-generation/betweener-chat-m112b-ec7bb0c66e4e/receipt.json) · [Focused SQLite](../../.tmp/chat-m1-12d-client/focused-attempt-2.log) · [Real wire through SQLite](../../.tmp/chat-m1-12d-client/actual-sql-wire.log) · [Final client rerun](../../.tmp/chat-m1-12d-authorized-recovery-contract/final-client-wire.log) · [Node regression receipt](../../.tmp/chat-m1-12d-quality/attempt-2/logic-execution-receipt.json) · [React Native receipt](../../.tmp/chat-m1-12d-quality/attempt-1/react-native-receipt.json)

## Remaining dependencies and native checks

The SQL proof covers the tested owner message projection and bounded mutation ranges. It does not certify resumed client sync. An authorized mobile v2 live read continuation, promotion of a reconciled canonical conversation projection and separation of ordinary admission from uncertain pre-restore outbox work are required. A recovered app must also invalidate legacy cached snapshots and unverified native media bytes before display or playback. Post-cut deletions, account revocation, consent, terminal denials and view-once consumption need independent evidence. A scoped production authority process must deny access where that evidence is missing. The legacy cross-transport gate remains a separate implementation, including direct APIs, Realtime, receipts, protected media URLs and workers.

Use a separately approved iOS/Android qualification to test interrupted recovery and network-loss retry, SQLite durability, authenticated account changes and device logout, old native media and view-once cleanup, correct receipt state and pending sends, and resumed stream ordering. No signed build, real device, hosted disaster recovery or staging readiness is verified here.

The eleven-migration chain is forward-only. It needs the existing generation tables/functions, exact PostgreSQL roles and Supabase Auth session schema. The two new private tables need governed expiry/revocation and retention before hosted use. A safe rollback holds this endpoint and client. Restoring an old cursor or reopening legacy Chat as a rollback can reintroduce skipped events and unauthorized access. No hosted access, deployment, recovery activation or provider spend occurred.
