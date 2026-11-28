# Betweener 1.2.0 — release path comparison

**25 November 2026 — local evidence only. Neither path is ready for release.**

The smaller release is the simpler path to investigate next, because it can start from the recorded 1.1.1 source and retain its existing backend contracts. It would preserve the existing legacy push risks and may include substantially fewer fixes. A full mixed-version release needs a new, reviewed compatibility and trust design; the current migrations and worker do not supply one.

| | Smaller source slice | Guarded mixed-version transition |
| --- | --- | --- |
| App basis | Recorded 1.1.1 reference `ac672bd796c5e42f174e5be5a736af5eee85c66f`, including its four recorded hotfix commits. Port independently qualified changes onto an isolated copy. | Provisional 1.2.0 candidate and explicitly designed 1.1.1 coexistence. |
| Backend/push | Retain the recorded legacy RPC/client contract and assess its existing owner-conflict and provenance risks. A version bump, configuration, build and the actual current production worker still need verification. | Needs an ordered migration and compatible worker design that admits old and new clients without letting v1 alter v2 registrations. Sending to unverified legacy tokens would be a separate explicit risk choice. |
| Features | Exact set is **not yet selected**. The reference has no `app/connect`, `app/live` or `features/live` tree, and its production `index.js` only loads Expo Router. This is not complete proof of absent features or provider egress; inspect all routes, dependencies, native config and signed devices. | Retains more candidate Chat work in principle, subject to its full database, worker, media, account-deletion, issuer-binding and mixed-client qualification. |
| Current blocker | Store/OTA source identity is not established. Each proposed fix must be assessed and ported with tests; no smaller candidate has yet been built. | Legacy registration and delivery cannot currently coexist under the proposed strict provenance rules. Account switching, rotation, worker handoff, legacy push trust and real provider/device behavior remain unresolved. |

The optional `f21cec0` Vibes/Intent filter fix touches seven files and is **not** a clean backport: an isolated patch check fails at `hooks/useVibesFeed.ts`. Its related suggested-moves code adds a profiles query and server-authorization dependencies. Treat the filter and Intent portions independently and qualify any manual port. The provisional candidate changes far more than push, including Chat, media and account-deletion contracts; reverting only `lib/notifications/push.ts` is not a compatible smaller release.

## Synthetic guarded-writer experiment

The [experiment-only SQL](../../supabase/tests/push_coexistence_writer_experiment.sql) changes the five-argument writer **only in the disposable local fixture**. It accepts a new syntactically valid legacy token into quarantine, preserves same-owner legacy refresh, and rejects claims against another owner or a v2-bound row. Direct client writes remain revoked in the fixture. It does not establish token issuer or device ownership, does not implement delivery, and deliberately does not satisfy the strict migration's legacy-RPC preflight. It is not a deployable migration or an approved relaxation.

The [local concurrency harness](../../scripts/test-push-coexistence-local.cjs) observed actual overlapping locks between PostgreSQL connections, not only sequential calls. The [run log](../../.tmp/push-transition-fixture-20261125/coexistence-concurrency.log) records:

- A new legacy token and same-owner retry remain quarantined. An attempted other-owner claim is rejected. A new token for the same supplied legacy device leaves both rows: the old identifier may be a shared OS build ID or null, and cannot safely identify an installation for cleanup.
- After a same-owner v2 upgrade, the experimental old writer cannot change that row. An account switch on a previously owned token is rejected; the newly signed-in user needs a separate safe recovery path.
- Two legacy users racing for an unknown token leave it owned by the first committer. V2-first and different-owner legacy-first races preserve their respective owners. A same-owner legacy-first race causes the v2 attempt to fail initially; a later retry succeeds. The test confirmed the second connection waited on a database lock.

These are selected scenarios on a retained synthetic PostgreSQL 16.6 fixture, not the exact hosted PostgreSQL 17 environment. They do not prove all write, logout, account-switch, token-expiry, deadlock, recovery or delivery races. Both local fixture servers were stopped. The worker still rejects these quarantined rows, so **1.1.1 delivery is not preserved by the experiment**.

## Deletion and worker handoff

In a separate [synthetic deletion fixture](../../.tmp/push-deletion-test-20261125/session-retirement-test.cjs), the exact candidate migration's session FK/trigger fragment and actual provenance helper passed 16 assertions, including two setup checks. Removing two synthetic sessions quarantined their v2 registrations; the other user's registration stayed eligible. A sessionless legacy row remained present and was rejected by the candidate helper. Merely marking `deleted_at` without removing sessions did not quarantine the bound row. [Retrospective result and hashes](../../.tmp/push-deletion-test-20261125/result.json).

The current upstream [Supabase Auth soft-delete implementation](https://github.com/supabase/auth/blob/master/internal/api/admin.go) calls session logout within the deletion transaction. The test models the resulting session deletion; it did not run that Auth service or establish the hosted Auth version, exact deployed schema, in-flight transport behavior, or cleanup of sessionless legacy registrations. Do not claim that the database FK on the user performs a cascade for a soft-deleted user.

The candidate worker snapshots a token and payload before reservation. The [offline worker-function experiment](../../scripts/test-push-delivery-retirement-local.cjs), with a mocked reservation and transport, reproduced old-snapshot handoff when the modeled row was quarantined or its token rotated after selection. The mock models the underlying reservation's token-ID/owner check; it is not the real database wrapper or a real provider send. The [log](../../.tmp/push-transition-fixture-20261125/stale-delivery-mock.log) shows a **failed safety criterion**, not a passing release gate. The actual timing, deployed worker and all dispatch paths need further testing. An already handed-off notification cannot be recalled; any fix must define a realistic final authorization/handoff boundary and cover queued and in-flight work.

The candidate worker also limits the recipient query before filtering provenance, so a large number of newer quarantined rows could crowd eligible rows out of the result. This is a source-level risk that needs a behavioral test and a design accounting for legitimate multi-device users. Legacy delivery would need separate review of title, body, rich media, metadata and badge across immediate, retry and campaign routes.

## Next step

Create an **isolated, provisional** smaller-release source candidate from `ac672bd`, inventory candidate fixes against real backend dependencies, and manually port only a first independently testable client-side fix. Run its targeted tests and production-mode/provider-gate checks, recording exactly which fixes are included and excluded. In parallel, design and locally test a worker handoff repair for rotation/session retirement using synthetic reservation and transport; do not imply that an external notification already handed off can be recalled. Preserve all existing work, do not publish or alter staging/production, and keep the Connect and Live holds.
