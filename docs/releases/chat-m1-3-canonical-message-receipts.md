# Chat M1.3 — Canonical message receipts

**M1.3 PASS for local acceptance.** Physical-device and hosted release readiness remain unverified.

## Baseline

The local baseline was `feature/betweener-live` at `efc49b4d058de10e49955975fb8dfa9b871858a3`. The working tree already contained the uncommitted M1.1 and M1.2 implementations and their acceptance reports. Those changes are part of the tested baseline. See [M1.1 message integrity](./chat-m1-1-message-integrity.md) and [M1.2 authorization and privacy](./chat-m1-2-authorization-privacy.md).

The active thread promoted outgoing rows when the peer appeared online, typed, opened the thread, or sent a subsequent message. Its reconnect reader and several list and cache mappers also accepted legacy `is_read` and `delivered_at`. The mounted root hydrator acknowledged all pending rows on app activation without receiving those messages. Thread focus marked the loaded thread read before individual rows became visible. The push worker set legacy `delivered_at` after an accepted Expo ticket. Its retained production v35 implementation contained the same write.

## State and evidence

| State | Authoritative evidence |
| --- | --- |
| Queued | M1.1 commits the local message and its outbox operation in the same transaction. |
| Sending | The current account is actively attempting an authoritative submission. The state still displays as pending. |
| Sent | An authenticated backend response or protected message read confirms the canonical row. Recovery uses the original client message identity. |
| Delivered | The server stores the first time an eligible authenticated recipient device acknowledges the exact canonical message. The current client first receives the server-persisted envelope, including available media references. Attachment bytes may be fetched separately. |
| Read | The eligible recipient acknowledges an exact message after it qualifies as visible in the foreground thread for 700 ms. The visible-area threshold is 50% of the viewport, with fully visible items also eligible. The server checks the recipient's sharing preference. Viewing a view-once bubble and consuming its media remain distinct events. |
| Failed | The submission attempt failed and needs recovery. A rejected initial local transaction keeps the draft recoverable under M1.1. |

First evidence from any eligible recipient device applies across the account. The canonical recipient is the message's receiver and the database stores no per-device identifier for this receipt. Read also establishes Delivered if needed. PostgreSQL assigns timestamps and preserves the first timestamps on repeated or reordered requests. The sender recognises canonical evidence after Realtime updates or a protected recheck. Legacy rows receive no backfill from ambiguous flags. An eligible later synchronization or view can establish a new timestamp.

## Authority and reconciliation

- `rpc_ack_chat_receipts` derives the actor from `auth.uid()` and takes a peer and at most 200 exact message IDs. The scoped non-login writer uses participant RLS and a trigger that prevents canonical writes through ordinary, legacy, or push clients. Eligibility uses the existing M1.2 relationship lock and consent and block rules. Hidden and deleted messages are skipped. Retained historical access still follows M1.2.
- `rpc_get_chat_read_receipt_preference` and `rpc_set_chat_read_receipt_preference` are self-service. Sharing defaults to enabled. Opt-out suppresses new sender-visible read state, including legacy read writes by that recipient. Already-shared timestamps remain historical evidence.
- Foreground delivery catch-up fetches undelivered envelopes in batches of 100. Realtime inserts schedule targeted fetches. App activation, Realtime subscription, network recovery and renewed session ownership schedule catch-up. Transient failures retry with bounded backoff. Exact scoped RPCs tolerate response loss.
- Thread and list display use canonical timestamps. SQLite v10 persists receipt evidence and removes unverified cached outgoing ranks while retaining queued and failed work. Cache and live merges preserve first evidence for the same canonical ID. The focused thread and receipt transport use the M1.1 session binding and reject retired async results. Realtime receipt payloads trigger an authenticated canonical read before active-thread advancement.
- The push worker keeps existing ticket accounting and notification retry behavior. Notification transport outcomes remain available to operators. Chat receipt fields are independent.

## M1.3 change inventory

| Area | Files |
| --- | --- |
| Database and fixture | `supabase/migrations/20261119124000_chat_canonical_receipts.sql`, `supabase/tests/chat_canonical_receipts_m13.sql`, `scripts/test-chat-authorization-local.cjs` |
| Active thread and receipt transport | `components/chat/ChatScreen.tsx`, `components/ChatRealtimeHydrator.tsx`, `lib/chat/delivery-receipts.ts`, `lib/chat/sync/chat-sync-service.ts`, `lib/chat/sync/chat-sync-types.ts`. Removed the unused `components/ChatDeliveryReceiptAcknowledger.tsx`. |
| List and view state | `app/(tabs)/chat.tsx`, `components/chat/types.ts`, `lib/chat/hooks/use-chat-list-local-state.ts`, `lib/chat/hooks/use-chat-list-row-presentation.ts`, `lib/chat/hooks/use-chat-list-sync.ts`, `lib/chat/hooks/use-chat-messages.ts`, `lib/chat/hooks/use-chat-thread-local-state.ts`, `lib/chat/list/chat-list-model.ts`, `lib/chat/sync/chat-list-sync-service.ts` |
| Receipt and outbox projection | `lib/chat/canonical-receipts.ts`, `lib/chat/message-list-reconciliation.ts`, `lib/chat/message-mappers.ts`, `lib/chat/message-state.ts`, `lib/chat/outbox/chat-outbox-model.ts`, `lib/chat/outbox/chat-outbox-service.ts` |
| Local persistence | `lib/chat/local/chat-message-write-batch.ts`, `lib/chat/local/chat-migrations.ts`, `lib/chat/local/chat-repository-mappers.ts`, `lib/chat/local/chat-repository.ts`, `lib/chat/local/chat-schema.ts`, `lib/chat/local/chat-snapshot-migration.ts`, `lib/chat/local/chat-thread-local-revision.ts`, `lib/chat/local/chat-thread-summary-repository.ts` |
| Push and regressions | `supabase/functions/push-notifications/index.ts`, `__tests__/chat-message-integrity.regression.test.cjs`, `__tests__/chat-message-state.regression.test.ts`, `__tests__/chat-push-receipt-separation.regression.test.cjs`, `__tests__/chat-recipient-receipts.regression.test.ts` |
| Release evidence | `docs/releases/chat-m1-3-canonical-message-receipts.md` |

## Local verification

| Layer | Result |
| --- | --- |
| Canonical backend | 45 of 45 synthetic PostgreSQL assertions passed. Tests include actor and scope authorization, immutable identity, duplicate and out-of-order events, preferences, block and deletion handling, and legacy compatibility. |
| M1.2 | All four defensive SQL suites passed again, including 27 of 27 attachment assertions. The runner used a disposable PostgreSQL fixture with networking disabled. |
| M1.1 and SQLite | 38 of 38 isolated regressions passed. This includes the 35 original M1.1 cases and three additions for proof storage, legacy rank removal, and owner-scoped hydration. |
| Push | 39 of 39 offline tests passed, including ticket acceptance, delayed provider status and replay. |
| Recipient transport | 12 of 12 fixtures passed for canonical fetch, exact IDs, retired generations, response loss, reconnect, pagination, and older-schema fallback. |
| Chat logic | 233 of 233 tests passed. The supplemental Chat bubble, media and legacy read-helper run passed 14 of 14. |
| Static checks | Application TypeScript, targeted ESLint and `git diff --check` passed. The repository ESLint config excludes Edge Functions. The push worker was verified through synthetic execution of the worker and its transport tests. |

Reproduce the database checks with `node scripts/test-chat-authorization-local.cjs --receipts` and the Chat logic checks with `npm.cmd run test:chat-logic`. Connect and Circle suites were outside this run.

## Compatibility and rollback

| Combination | Expected behavior and release prerequisite |
| --- | --- |
| Existing installed clients and older backend | Existing RPCs and legacy fields remain in use. Older builds can display their client-side inferred ticks until upgraded. Verify the exact installed app and backend combination. |
| Existing installed clients and M1.3 database | Legacy signatures remain intact. A canonical read mirrors the existing legacy unread fields when sharing is enabled. Delivery evidence is stored separately. Legacy recipients do not supply canonical device acknowledgements, so eligible messages may remain Sent for modern senders until synchronized by an upgraded recipient. |
| M1.3 client and older backend | Compatible message reads fall back to existing fields, so an accepted message can display Sent. Missing receipt authority prevents canonical delivery and read advancement. Promote the database before broadly enabling the client. |
| M1.3 client, database and worker | Expected complete receipt flow. Physical-device and hosted integration tests remain release gates. |

Apply and validate M1.2 first. Review the target database catalog, trigger owners, role-creation permissions, existing private Realtime channel, and PostgREST schema refresh. Test the UUID-keyset catch-up query against realistic account histories and new-column rollout load. A partial receiver and ID index may be appropriate after measuring, using a separate online change if needed. The migration avoids a blocking full-history index build.

After the database, validate the receipt-free push worker before promoting the client. The current repository worker already requires verified environment and token provenance, including `PUSH_DELIVERY_MODE`, `PUSH_APP_ENVIRONMENT`, `PUSH_APPLICATION_ID` and `PUSH_EXPO_PROJECT_ID`. Retained production v35 has a different contract. A separately reviewed receipt-removal patch against the exact production worker is the safe alternative when those prerequisites are absent. Preserve staging and production isolation throughout.

Pause client promotion if compatibility fails. Keep additive columns, restrictive guards and recorded evidence during a client rollback. Keep a compatible receipt-free worker. If authority must be disabled, use a reviewed forward change to suspend authenticated execution of the canonical acknowledgement RPC while preserving the evidence. Verify old-client behavior on the intended runtime.

## Remaining device and lifecycle evidence

- Verify on physical iOS and Android devices with an offline recipient, silent background or terminated push flow, reconnect, account switches and same-account devices. Observe sender ticks, persisted proof after restart, and unread convergence. Verify old and new installed versions together.
- Test partial and fully visible rows, long bubbles, screen transitions, opt-out, view-once and other media payloads. Test lost Realtime events and delayed provider responses alongside existing delivery notifications.
- If a user reads while offline and leaves the thread before reconnecting, public Read can wait until a later qualifying view. Receipt intent currently retries while visible and is independent of the durable message-send outbox.
- The read-sharing API is available locally with no settings UI. Opt-out protects public state but private per-message unread counts and push badges have no durable cross-device projection yet. Keep user-facing opt-out activation gated on that work and its verification.
- Staging, production, standalone mobile binaries, and real push delivery were outside this milestone.
