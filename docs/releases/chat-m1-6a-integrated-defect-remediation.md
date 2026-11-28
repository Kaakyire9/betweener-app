# Chat M1.6A Integrated Defect Remediation

**M1.6A LOCAL PASS.** Both original regressions now pass. The candidate preserves distinct legacy-ID messages, reconciles same-author canonical replays and records authoritative consent denials as durable failures with the draft retained. The original M1.6 certification verdict remains FAIL pending an integrated recertification.

## Baseline

The working tree was captured on 19 November 2026 at branch `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`. It contained 106 modified, deleted or untracked paths and zero staged changes. The 98 paths with unchanged certified hashes matched the M1.6 manifest. The three prior harness edits and five additions listed by M1.6 had no final hashes in that report. Their status was checked, their differences or roles reviewed, and their current contents hashed for M1.6A. The baseline records the SHA-256 of 47 retained audit and M1.6 evidence files. [M1.6 certification report](chat-m1-6-integrated-certification.md) · [M1.6A baseline](../../.tmp/chat-m1-6a-remediation/baseline.json)

Both preserved fixtures reproduced before edits. D1 returned only the peer's canonical message despite having both SQLite rows available for hydration. D2 recorded an authenticated consent rejection as `queued / send_failed` with a retry deadline. Separate SQLite tests demonstrated that the same legacy ID collision could change a canonical peer row to `sending` or delete it while discarding an unrelated rejected draft. [D1 before](../../.tmp/chat-m1-6a-remediation/d1-before.log) · [D2 before](../../.tmp/chat-m1-6a-remediation/d2-before.log) · [SQLite before](../../.tmp/chat-m1-6a-remediation/d1-sqlite-before.log)

## D1. Keep distinct messages visible and intact

The original hydration helper collected canonical client IDs without the sender. The visible list also used the client ID as a shared deduplication key. Client IDs from the legacy clock-based scheme can collide across senders. The database keys client IDs by the sender. The client must also reconcile within the active thread.

Pending identity is scoped by the owner, conversation, originating sender and stable client ID. Hydration filters the active owner and peer before mapping rows and uses structured SQLite columns for identity. Render, refresh and Realtime merges yield a pending row only to its own canonical counterpart. They retain independent peer rows and keep tuple history ordering. The fallback refresh no longer guesses identity based on message content or nearby timestamps.

The local repository updates the originating outgoing pending row only, including attempt, failure, manual requeue, album metadata and rejected-draft cleanup. Canonical settlement and local cleanup preserve distinct peer rows and their confirmation state. The SQLite fixture reopens the same file, checks both peer threads after a failure and settles the original send with the same client ID. [SQLite after](../../.tmp/chat-m1-6a-remediation/d1-sqlite-after.log)

## D2. Keep definitive consent denials terminal

The guarded send used the SDK's generic HTTP exception before reading the guard's typed response. The authenticated function returns 403 and `MESSAGING_BLOCKED` after a relationship or bilateral-block check. The replacement reads only the configured guarded-send HTTP response, validates the typed denial and fences durable settlement to the current dispatch generation. The original draft row and operation remain available with a terminal failure and a cleared retry deadline. [Guard contract](../../supabase/functions/private-message-guard-send/index.ts#L232) · [Supabase SDK error handling](https://supabase.com/docs/guides/functions/error-handling#client-side-error-handling)

| Guarded send result | Client handling |
|---|---|
| Session-bound HTTP 403 and exact JSON `MESSAGING_BLOCKED` | Keep the stable ID, content and eligible attachment references. Mark the draft failed, clear the retry deadline, and exclude it from scheduled dispatch. A later explicit retry uses the original identity. |
| HTTP 401 | The existing session-bound transport requests auth recovery. The queued item keeps bounded retry behavior while waiting for a valid owner session. |
| HTTP 429, HTTP 408 or server errors, fetch and relay failures | Keep the existing bounded backoff and original message identity. A retry still checks for the same canonical row before resubmitting. |
| Malformed, unrecognized or mismatched response | Preserve the draft with bounded fallback behavior. Only the expected authenticated response shape establishes a consent denial. |

The failed bubble shows an accessible conversation-level reason and removes the immediate tap-to-retry hint. The reason does not identify which participant acted. The separate attachment finalizer keeps its existing contract and retention handling.

## Changed files

| Area | Exact paths |
|---|---|
| D1 screen and reconciliation | `components/chat/ChatScreen.tsx`, `lib/chat/hooks/use-chat-thread-local-state.ts`, `lib/chat/loading/chat-thread-local-merge.ts`, `lib/chat/loading/thread-message-state-merge.ts`, `lib/chat/message-list-reconciliation.ts` |
| D1 SQLite identity | `lib/chat/local/chat-repository.ts`, `lib/chat/message-mappers.ts` |
| D2 dispatch and failure presentation | `lib/chat/outbox/chat-outbox-service.ts`, `lib/chat/moderation/chat-guard-error-presentation.ts`, `components/chat/ChatFailedRetryHint.tsx`, `components/chat/MessageRowItem.tsx` |
| Extended regressions | `__tests__/chat-local-mutation-repository.regression.test.cjs`, `__tests__/chat-m1-6-hydration.certification.cjs`, `__tests__/chat-message-integrity.regression.test.cjs`, `__tests__/ChatFailedMessageBubble.interaction.test.tsx` |
| Report | `docs/releases/chat-m1-6a-integrated-defect-remediation.md` |

The final baseline reconciliation accounts for all 112 Git paths with the same branch, HEAD and staged state. Ten prior dirty paths received scoped changes, five previously clean paths entered the change set and the report is new. All 47 retained evidence hashes matched. [Final verification](../../.tmp/chat-m1-6a-remediation/final-verification.json)

The preserved D1 and D2 expectations were carried forward. The new D1 cases cover cross-author and same-author replay, cross-thread and account input, cold hydration, a pending photo against peer text, older and UUID-based IDs, restart, tie ordering, late tombstone hydration, out-of-order events and receipt-only updates. D2 adds persisted failure and restart, manual recovery with the original ID, bilateral blockers, retained attachment references, overlapping flushes, logout/account switching during decode, 401 refresh, 429, 5xx, fetch failure and malformed or unexpected replies. The React Native fixture verifies that the consent reason is present with a polite accessibility live region and that the generic retry hint is absent.

## Regression evidence

All application tests used synthetic fixture inputs with external networking denied. Counts overlap across command groups.

| Check | Result | Evidence |
|---|---|---|
| Original D1 and D2 fixtures | Each failed before the repair and passed after the repair. The final D1 focused group passed 33 checks, and the final D2 focused group passed 6. | [D1 before](../../.tmp/chat-m1-6a-remediation/d1-before.log) · [D2 before](../../.tmp/chat-m1-6a-remediation/d2-before.log) · [D1 suite](../../.tmp/chat-m1-6a-remediation/d1-focused-renderer.log) · [D2 focused rerun](../../.tmp/chat-m1-6a-remediation/d2-focused-rerun.log) |
| Real SQLite repository regressions | 13 passed. The two new assertions failed on the original queries and passed after scoping writes. | [Before](../../.tmp/chat-m1-6a-remediation/d1-sqlite-before.log) · [After](../../.tmp/chat-m1-6a-remediation/d1-sqlite-after.log) |
| Full extended client lifecycle | 55 passed with zero skips. Covers the original integrated lifecycle scenarios and the new denial paths. | [Full lifecycle](../../.tmp/chat-m1-6a-remediation/d2-full-client-lifecycle.log) |
| M1.1–M1.5 supplemental Node suites and two M1.6 fixtures | 204 passed with zero skips after the last renderer edit. The command adds the hydration and read UI fixtures to the [M1.6 supplemental Node command](chat-m1-6-integrated-certification.md#supplemental-node-command). | [Earlier green checkpoint](../../.tmp/chat-m1-6a-remediation/foundation-final.log) · [Final supplemental run](../../.tmp/chat-m1-6a-remediation/foundation-candidate.log) |
| `npm.cmd run test:chat-logic` and `npm.cmd run test:chat-media-rejection` | 233 Chat logic checks and 4 media rejection checks passed. | [Chat logic](../../.tmp/chat-m1-6a-remediation/chat-logic-candidate.log) · [Media rejection](../../.tmp/chat-m1-6a-remediation/media-rejection-final.log) |
| `npm.cmd run test:chat-bubble-frame` | 6 passed | [Bubble frame](../../.tmp/chat-m1-6a-remediation/bubble-frame-candidate.log) |
| Two-suite RN retry with 30-second timeout | 8 passed. The earlier five-second budget produced a reaction-summary timeout in both RN launches. | [Two-suite first run](../../.tmp/chat-m1-6a-remediation/d2-failure-ui-rn.log) · [Seven-suite first run](../../.tmp/chat-m1-6a-remediation/react-native-chat-first.log) · [Two-suite rerun](../../.tmp/chat-m1-6a-remediation/d2-failure-ui-rn-timeout-rerun.log) |
| Final seven-suite React Native run with `--testTimeout=30000` | All 42 passed. Attachment policy/lifecycle, failed bubble, thread integration/failure, message variants and composer. The timeout was increased on the command line. | [Full RN rerun and exact command](../../.tmp/chat-m1-6a-remediation/react-native-chat-final.log) |
| `npm.cmd run typecheck` | Final candidate exit 0 | [TypeScript](../../.tmp/chat-m1-6a-remediation/typecheck-candidate.log) |
| `node node_modules/eslint/bin/eslint.js` on the 15 changed code and test paths | Final candidate exit 0. `git diff --check` passed. | [ESLint](../../.tmp/chat-m1-6a-remediation/lint-candidate.log) · [Lint file list](../../.tmp/chat-m1-6a-remediation/lint-files.json) |

The first D2 focused run passed 5 of 6. The test for an account switch reused the same synthetic outbox primary ID across accounts and was stopped by the existing identity guard. The rerun used separately allocated fixture IDs. The consent-denial expectations stayed the same. [First focused run](../../.tmp/chat-m1-6a-remediation/d2-focused-first.log) · [Focused rerun](../../.tmp/chat-m1-6a-remediation/d2-focused-rerun.log)

## Combined PostgreSQL

The existing command `node scripts/test-chat-authorization-local.cjs --integrated-certification` restored the same local schema-only baseline digest, `d7e10a29ffe9eac258fe38d781a7b398bc3f99dca5fa30e1c60e93c1b2c74517`, on PostgreSQL 17.6 in a disposable no-network container. The relationship prerequisite and seven migrations applied in certified order. All 19 selected function signatures and 215 numbered assertions passed, with zero skips. Three additional M1.2 suites passed. The initial launch failed at the Windows Docker named-pipe sandbox boundary. Both approved local runs, including the run after both client fixes were frozen, passed and removed their disposable containers. All seven migration fingerprints matched the M1.6 baseline. The wider boundary check also preserved the prerequisite, SQL fixtures, harness and send guard. [Post-fix SQL run](../../.tmp/chat-m1-6a-remediation/sql-combined-post-fixes-dee9659648c5408898ca94009a62af23.log) · [Earlier local run](../../.tmp/chat-m1-6a-remediation/sql-combined-local-eae9ac30c8b044d38010118ec0606f3b.log) · [Initial SQL launch](../../.tmp/chat-m1-6a-remediation/sql-combined-default-12b9e8c6d00d4842ae0b047af5f96d6b.log) · [Docker diagnosis](../../.tmp/chat-m1-6a-remediation/sql-docker-diagnostic-fe894a399e814a48a7e729fdc0bec39c.log) · [Boundary fingerprints](../../.tmp/chat-m1-6a-remediation/sql-boundaries-after.json) · [Post-fix fingerprints](../../.tmp/chat-m1-6a-remediation/sql-boundaries-post-fixes.json)

## Compatibility and remaining certification

- The repairs are local client changes on the 1.2.0 candidate. They use the existing message IDs, SQLite schema, authenticated send response, Edge handlers and SQL contracts. Installed binaries need a separately approved delivery path to receive the client repairs.
- Exact production catalog compatibility, installed 1.1.1 profile-signal acceptance and push provenance, historical binding and pending v35 view-once disposition, and legacy ticks and read badges remain open under M1.6. The existing [mixed-version matrix and release sequencing](chat-m1-6-integrated-certification.md#e-mixed-version-compatibility-matrix) still apply.
- Staging and physical iOS and Android are **NOT VERIFIED**. During separately approved certification, exercise cold-start hydration with a legacy collision, live peer send ordering, offline revoke and bilateral block, 401 and refresh recovery, app termination after an in-flight denial, same-ID explicit resend after consent is restored, and VoiceOver/TalkBack reading the failure reason. Repeat with active account and thread switches and with both audio and photo staging in progress.
- M1.6A is a correction milestone. Record a separate integrated recertification before changing the M1.6 verdict or pursuing staging promotion.

## M1.6B handoff — R1 attachment cache residue

R1 is an independent privacy certification gate. A late native download from a retired account can publish plaintext to the old account's cache after manifest cleanup. The retained synthetic evidence demonstrates local residue. Disclosure through the next account's UI remains unverified. The attachment cache lifecycle was outside this repair. [M1.6 R1 finding](chat-m1-6-integrated-certification.md#r1-previous-account-attachment-cache-residue)

1. Capture a private download lease with immutable owner, authenticated generation and scoped key before I/O. Give each lease a unique temporary path and registry identity. Preserve existing access checks and leave public-cache identity handling separate where it already is.
2. Invalidate the old generation's leases before sign-out or account-switch cleanup enumerates its manifest. Cancel native work where supported and recheck the lease on late completion, on any await before promotion and inside the serialized manifest mutation. Delete the expired lease's partial or completed temporary file. Releasing an old lease must leave any newer lease for the same key intact, including A → B → A.
3. Publish the final file and manifest in one serialized cache operation with a recovery marker or orphan sweep for process death between steps. Discard the stale output on any ownership mismatch. Review equivalent image and video maps, final paths and manifest writers for the same ordering hazard. [Attachment cache](../../lib/offline/attachment-file-store.ts#L139) · [Image cache](../../lib/offline/image-store.ts#L239) · [Video cache](../../lib/offline/video-store.ts#L231) · [Sign-out cleanup](../../lib/auth-context.tsx#L1793)
4. On physical iOS and Android, throttle a signed download across logout, A → B → A, foreground/background and OS termination. Include disk pressure and death between file promotion and manifest commit. Verify that no old plaintext file or manifest entry survives, no late URI reaches the new account, and both a current-account download and a fresh same-owner lease succeed. Use synthetic media and separately approved staging accounts.
