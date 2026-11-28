# Chat M1.1 — Message integrity foundation

**Owner** Nyansapa Ltd  
**Baseline** `efc49b4d058de10e49955975fb8dfa9b871858a3` on `feature/betweener-live`  
**Scope** Local implementation and isolated tests  
**Verdict** M1.1 **PASS** for the local acceptance criteria

The baseline checkout had no tracked or non-ignored uncommitted changes. The retained Chat 360° fixture and report are under `.tmp/chat-production-audit-20261119/`. Before editing, the fixture was replayed against the baseline with its evidence-writing step disabled and the SDK network calls routed to fixtures. Both failures reproduced. The saved audit files were preserved.

## Root causes

- **P0-A — Wrong account at dispatch.** The outbox loaded a batch by the old account’s SQLite owner, then sent each item through the shared Supabase client. That client reads the current session when it makes a request. An account switch could therefore change the sending credential without changing the queued payload. A network completion and a queued SQLite write could also outlive the session that started them.
- **P0-B — A draft could be lost at enqueue.** Text and quick reply wrote the message and outbox separately. The composer could catch failed writes, clear the text, and show a queued bubble without a durable operation to retry. The baseline fixture confirmed the empty draft and phantom queued bubble after both writes failed.

## Implementation

- **Durable acceptance.** Outgoing queued rows and outbox operations share the existing SQLite transaction. The repository checks owner, recipient, and local/protocol identity before writing. A repeated enqueue under the same identity preserves the original operation. A cross-owner ID collision rejects the whole operation. Composer and quick-reply state only clear after commit. Drafts stay available on storage errors, and a send in progress suppresses repeated taps. The same persistence contract covers text, emoji, mood stickers, provider references, photos/albums, voice, and supported encrypted queued attachments.
- **Dispatch authority.** A flush captures an SDK-backed account and session generation. Supabase requests and resumable upload requests check that generation and use its token. Results recheck the generation before entering local settlement. The SQLite transaction checks it again when scheduled and at the end of async transaction work. Canonical settlement checks sender, recipient, and client message ID before replacing the pending row. Same-session token refresh stays in generation. Logout, account switches, or a suspended session retire prior work. A valid session can then recover that account’s own rows.
- **Recovery and compatibility.** Same-owner flushes coalesce. Interrupted `sending` rows check for canonical acceptance before resubmission. Persisted retries can be scheduled again after restart or reauthentication. Ordinary logout and switching retain pending and retryable sends and their owner-scoped staged files. Ordinary message cache and actual account-deletion cleanup keep their distinct policies. Legacy sends migrate by explicit sender into the same transaction. Historical orphan rows hydrate as failed with their content present. Temporary snapshot entries cannot assert durable queue state on their own.
- **Online-only operations.** The initial live-location and moderated view-once photo paths use session-bound requests while retaining their online-only contracts. View-once plaintext does not enter the durable outbox. Date Plans remain a dedicated online RPC flow outside the durable queue.

## Verification

The deterministic fixtures use Node SQLite, the installed Supabase SDK over fake fetch, and controlled media adapters. The tests describe local contract evidence. Physical hardware, signed app binaries, and deployed service behavior require separate evidence.

| Check | Local result |
|---|---|
| Retained baseline reproduction | Both P0 failures reproduced without modifying the retained fixture or output. |
| New M1.1 regressions | 35 passed. Covers SQLite success and rollback, capacity failure, repeated Send taps, owner and protocol mismatch, legacy orphan hydration, recoverable composer and quick-reply failures, lost server response, logout, switch and switch-back, token refresh and expiry, stale completion inside the async transaction, process restart, duplicate dispatch, expressions, and retained photo/voice references. |
| Chat logic | 234 passed. Includes Realtime reconciliation, cached message mapping, stable message identifiers, expressions, and attachment contracts. |
| React Native interaction checks | 24 passed in four Chat suites. An initial parallel run had one reaction-test timeout. The rerun passed with a 20-second test budget. |
| Notification routing, SQLite lock policy, attachment contracts | 44 passed with isolated staging feature labels and external networking denied. Three Live routing cases require the staging test label. |
| Retry, thread behavior, composition, attachment queue | 44 passed in a standalone network-denied run. |
| Auth and compatibility | 55 existing Connect product regression checks and four shared offline queue interaction checks passed. No Connect or Circle product flows were changed. |
| TypeScript, ESLint, and diff validation | `npm.cmd run typecheck`, ESLint for all changed code and test files with zero warnings, and `git diff --check` passed. |

All implementation and verification stayed local. The broader repository test suites were outside this run. The retained audit reports unrelated Connect, Metro, and Circle failures from those suites.

## Remaining verification

- **DEVICE NOT VERIFIED.** On physical iOS and Android, verify duplicate taps, native SQLite disk pressure, kill/restart, offline/backoff recovery, logout and switch-back during TUS and finalization, session refresh, and native file retention under storage pressure. Retained media staging uses the existing OS cache-backed location. Physical eviction can require the user to select the source again.
- An in-flight request already submitted under its correct account can finish at the server after local retirement. Local stale completion is fenced. Callers recover via the canonical client ID when that account resumes.
- Online-only view-once photos, live-location initiation, and Date Plans retain their existing online contracts. Durable response-loss recovery applies to sends that enter the outbox.
- The retained production photo-finalizer incompatibility and the broader Chat 360° authorization, receipt, and notification findings remain separate release gates. There is no new production or staging evidence in this milestone.

## Change inventory

| Area | Files |
|---|---|
| Chat and app coordination | `app/_layout.tsx`, `components/chat/ChatScreen.tsx`, `components/InAppToasts.tsx`, `lib/chat/messages/chat-message-service.ts`, `lib/chat/thread-behavior.ts` |
| Auth and request fencing | `lib/auth-context.tsx`, `lib/auth/application-chat-owner.ts`, `lib/auth/native-session-owner.ts`, `lib/supabase.ts`, `lib/chat/outbox/chat-outbox-dispatch.ts` |
| Durable persistence and recovery | `lib/chat/local/chat-repository.ts`, `lib/chat/local/chat-thread-summary-repository.ts`, `lib/chat/outbox/chat-outbox-drafts.ts`, `lib/chat/outbox/chat-outbox-service.ts`, `lib/offline/mutation-queue.ts`, `lib/storage/sqlite.ts` |
| Attachments and staged files | `lib/chat/attachment-lifecycle.ts`, `lib/chat/attachments/chat-attachment-preview.ts`, `lib/chat/attachments/view-once-pre-encryption-service.ts`, `lib/chat/transfer/chat-upload-transport.ts`, `lib/offline/attachment-file-store.ts`, `lib/offline/chat-store.ts` |
| Regression evidence | `__tests__/chat-atomic-send-ui.regression.test.cjs`, `__tests__/chat-message-integrity.regression.test.cjs`, `__tests__/chat-outbox-auth-retention.regression.test.cjs`, `__tests__/chat-expressions.regression.test.ts` |
| Engineering report | `docs/releases/chat-m1-1-message-integrity.md` |
