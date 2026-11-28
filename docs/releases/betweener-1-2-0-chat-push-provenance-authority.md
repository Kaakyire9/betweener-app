# Betweener Chat 1.2.0 push provenance authority correction

**LOCAL BLOCKED for full release acceptance.** The database authority correction passed locally. The existing registration contract lacks independently trusted Expo issuing-project evidence.

## Root cause and verification boundary

The retained staging catalog proved effective INSERT and UPDATE grants on `public.push_tokens` for authenticated clients. The own-row policies constrained `user_id` without reserving the authority columns for the server. The affected fields include the app and environment tuple, Expo project and installation IDs, verification status and timing, and quarantine fields. The inherited v2 RPC checked the owner and configured tuple, but its token/installation conflict paths could reassign a row. Its access control did not check a live Auth session. None of the 18 frozen migrations closed the direct privilege path. [Staging catalog and retained receipt](betweener-1-2-0-chat-staging-final-evidence.md) · [Baseline grants and own-row policies](../../supabase/migrations/20260713034644_remote_production_baseline.sql) · [Original v2 RPC](../../supabase/migrations/20261006150000_push_environment_provenance_hardening.sql#L139)

The disposable preflight checks effective privileges, RLS and policy predicates. It does not exercise a pre-fix provenance forgery. The corrected fixture exercises deny cases through the actual PostgreSQL authority, using synthetic roles, identities, session claims and token placeholders. It does not inspect hosted state or send notifications.

## Correction and exact files

| File | Purpose |
| --- | --- |
| [20261121225121_chat_push_provenance_authority.sql](../../supabase/migrations/20261121225121_chat_push_provenance_authority.sql) | Forward-only migration 19. Revokes direct client mutation, preserves authorized cleanup, and replaces the existing nine-argument v2 RPC in place. |
| [push_provenance_authority_baseline.sql](../../supabase/tests/push_provenance_authority_baseline.sql) | Catalog-only pre-migration privilege and policy proof. |
| [push_provenance_preexisting_seed.sql](../../supabase/tests/fixtures/push_provenance_preexisting_seed.sql) | Synthetic preexisting registration for preservation, quarantine and rebind coverage. |
| [push_provenance_authority.sql](../../supabase/tests/push_provenance_authority.sql) | Authority, lifecycle, installation and preference regressions. |
| This report | Review, evidence, release order and remaining blocker. |

- Authenticated clients retain owner-scoped SELECT and session-scoped DELETE for the existing client’s exact-installation logout. The migration removes table and independent column grants for client writes. It leaves `notification_prefs` and its policies unchanged. [PostgreSQL privilege revocation](https://www.postgresql.org/docs/current/sql-revoke.html)
- The v2 writer derives the owner and session from the verified JWT. It checks the exact configured stage or production app tuple and Auth issuer, looks up and locks a live session for that owner, and requires the device ID to agree with the installation ID. The client RPC name and arguments are unchanged. [Supabase session validation](https://supabase.com/docs/guides/auth/sessions)
- Installation rotation updates a matching owner/session row. A foreign owner, a different active session, or an incompatible app/installation binding is refused. Unique conflicts return a refusal without an ownership-changing upsert. An ordinary A → B switch succeeds after A’s scoped cleanup. If that cleanup cannot be confirmed, the new actor cannot overwrite A’s binding.
- The migration quarantines formerly verified rows without a trustworthy session binding. It retains their rows and associated reservations. Auth session deletion or trusted account reassignment clears the session association and quarantines the previously verified destination. Merely passing a session’s `not_after` value does not itself delete that session row. An existing worker can still hold already selected work, so remote expiry, provider handoff and offline logout are separate release checks.

## Before-and-after privilege evidence

| Authority | After the frozen 18 files | After migration 19 |
| --- | --- | --- |
| Authenticated direct mutation | Effective table INSERT and UPDATE with eight writable provenance columns. Matching permissive write predicates restricted ownership only. RLS was enabled. | Effective INSERT and UPDATE revoked at the table and column levels. Synthetic authenticated statements failed at the privilege check before touching a row. |
| Owner and session isolation | The inherited v2 ABI was granted to authenticated. Legacy v1 was denied on the staged baseline. | ABI and grants preserved. Foreign owner/session, expired or revoked session, known token conflicts and incorrect tuples were denied. |
| Lifecycle and preferences | Existing owner-only SELECT/DELETE and separate owned preference records. | Tested owner reads, exact bound-session DELETE, rotation, re-registration after scoped logout, and own preference insert/upsert. Historical unbound verification was quarantined. |

[Catalog-only preflight](../../.tmp/push-provenance-authority/attempt-3/healthy/push-before.log) · [Corrected regression](../../.tmp/push-provenance-authority/attempt-3/healthy/push-after.log)

## Regression evidence

| Check | Result |
| --- | --- |
| Disposable PostgreSQL 17.6 | **5/5** pre-correction catalog and **38/38** corrected push assertions passed. Both modeled stage and production v2 registrations use a live owner session and canonical tuple. The suite denied development claims, a staging Auth issuer against the production configuration, and a conflicting known stage registration. The tests establish contract-level isolation. |
| Combined Chat SQL | All ten existing assertion groups passed, including **261 pgTAP checks**, **22/22** compatibility signatures, six discovery/replay checks and two overlapping-commit checks. Healthy generation stayed ordinary. |
| Notification and registration suites | **109/109 passed**, including the 17 registration lifecycle cases. |
| Auth and Chat React Native | **19/19 passed** across three suites. |
| TypeScript and scoped ESLint | Both exited 0. |

[Final PostgreSQL receipt](../../.tmp/push-provenance-authority/attempt-3/healthy/receipt.json) · [Combined SQL log](../../.tmp/push-provenance-authority/attempt-3/healthy/suite.log) · [Frozen inputs](../../.tmp/push-provenance-authority/attempt-3/input-hashes.json) · [Client execution receipt](../../.tmp/push-provenance-authority/client/execution-receipt.json)

Attempt 1 used a retained schema projection that lacked the inherited push provenance columns. Attempt 2 applied the inherited push prerequisites and passed **5/5 preflight** and **37/37 corrected push assertions**. Its combined run stopped on a synthetic UUID collision with an existing relationship fixture. Attempt 3 used a distinct synthetic namespace and added the trusted ownership-reassignment assertion. It used a cached image with Docker networking disabled. [Attempt 1 log](../../.tmp/push-provenance-authority/attempt-1/healthy/suite.log) · [Attempt 2 log](../../.tmp/push-provenance-authority/attempt-2/healthy/suite.log)

All 18 frozen migration hashes, 54 release inputs and 859 retained evidence files matched. Migration 19 SHA-256 is `9a96b021b12cd5881bd32ef38e27425829633531accdce50224533e47d4aef61`. [Integrity receipt](../../.tmp/push-provenance-authority/final-integrity.json)

## Release order and compatibility

**Staging proposal.** First preserve the maintenance hold and close the outstanding backup, operator, artifact and identity gates. Verify inherited push prerequisites `20261006150000` and staging identity correction `20261006170000`. Apply the approved, hash-pinned 18-migration sequence in order and then migration 19. Migration 19 replaces the v2 RPC transactionally in the database and needs no separate RPC or client deployment at that step. Read back RLS, client grants, the unchanged v2 ABI and restricted legacy EXECUTE. Qualify renewed registration for the approved stage cohort before any delivery. Existing planned Edge wave is guarded send → attachment finalizer → atomic consume, all JWT On. Changes to worker artifacts still require compatible, immutable bundles or a verified hold. Keep recovery disabled and attachment retention unscheduled. [Separate staging authorization package](betweener-1-2-0-chat-staging-deployment-authorization.md)

**Production and 1.1.1.** Keep current production enforcement and its installed legacy contract in place. Migration 19 requires the hardened v2 baseline and refuses to install while app roles can execute legacy v1. The inherited provenance migration adds v2, quarantines legacy rows and revokes v1 together. The v2-only 1.2.0 client requires a v2 backend for push. A separately qualified coexistence design must preserve legacy delivery without granting authority over verified v2 rows. The other supported choice is a coordinated minimum-client cutover when upgraded coverage and routing are proven. Both require separate approval. [Legacy compatibility decisions](betweener-1-2-0-chat-release-blocker-closure.md#c-installed-client-compatibility-and-cutover)

**Opaque Expo token issuer remains unverified.** The database can enforce the signed-in project session and configured app tuple and refuse known conflicting bindings. The existing RPC receives an opaque Expo token and has no trusted issuing-project proof. A correctly formatted token accompanied by a matching tuple cannot be attributed independently at registration. Production must stay held until an independently trusted token-to-project binding is qualified. Provider delivery results cannot establish acceptance-time registration authority. [Expo project-attributed tokens](https://docs.expo.dev/push-notifications/push-notifications-setup/) · [Expo delivery model](https://docs.expo.dev/push-notifications/sending-notifications/)

No hosted access, migration application, Edge deployment, signed build, push, restore or recovery activation occurred. Client, Live and Connect implementation files were preserved.
