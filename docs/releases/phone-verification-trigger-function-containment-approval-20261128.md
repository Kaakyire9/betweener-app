# Phone-verification trigger-function containment approval — 28 November 2026

## Applied outcome

The exact migration below was specifically authorized and applied only to production project `jbyblhithbqwojhwlenv`. Supabase recorded migration version `20261128164659`, name `phone_verification_trigger_function_containment`. The applied local source was 4,177 bytes with SHA-256 `52c6b886e1eb024882262ccdb9629c241cbad619d025889dbcc6ff7122d04b15`.

The catalog-only verifier returned `passed=true` for all eight checks. Both function bodies, security modes and installed trigger definitions remained unchanged; both search paths are now `pg_catalog`; `PUBLIC`, `anon` and `authenticated` execution are removed; and explicit `service_role` execution remains. The security advisor no longer reports either function, and the health advisor returned no findings. Unrelated pre-existing security-advisor groups remain outside this change.

The immediate aggregate-log window from migration version time `2026-11-28 16:46:59+00` through the database readback at `2026-11-28 16:47:59.66708+00` contained 18 Edge, 12 function-Edge, three PostgreSQL and seven PostgREST records. None matched the verification routes, phone-verification surface or either trigger function, and none matched a related error. This establishes no immediate error signal but does not prove that a live verification completed after the change. No verification row, code, phone number, token or request contents were read.

## Authorized scope

The authorization covered only `20261128163356_phone_verification_trigger_function_containment.sql` on production project `jbyblhithbqwojhwlenv` (`betweener-app`), followed immediately by the catalog-only verifier, security and health advisors, and aggregate-log checks. It did not include any Circle, Chat/BMRE, Storage-recovery, account-deletion, Connect or Live change.

Exact migration identity: 4,177 bytes; SHA-256 `52c6b886e1eb024882262ccdb9629c241cbad619d025889dbcc6ff7122d04b15`.

No other production change was applied.

## Confirmed production condition

The two zero-argument trigger functions `public.bump_phone_verifications_updated_at()` and `public.phone_verifications_set_verified_flag()` remain executable by `PUBLIC`, `anon` and `authenticated`. The verified-flag function is `SECURITY DEFINER` with `search_path=public`; the timestamp function is `SECURITY INVOKER` without a configured search path.

Both functions return `trigger` and are attached only to the expected `public.phone_verifications` triggers. Current checked-in application and Edge source, plus the available `ac672bd` and `b78b980` installed-client source references, contain no direct caller. Seven separate 24-hour aggregate-log slices from 21–28 November contained no direct RPC path for either function. This does not prove that no older or unobserved caller exists.

## Exact change

The transactional migration fails closed unless both function bodies, owners, languages, security modes, volatility, current search paths, broad pre-change execution grants and installed trigger definitions match the audited production catalog. It then:

1. preserves both function bodies, OIDs and `SECURITY DEFINER`/`SECURITY INVOKER` modes;
2. sets both function search paths to trusted `pg_catalog`;
3. removes direct execution from `PUBLIC`, `anon` and `authenticated`;
4. retains explicit `service_role` execution;
5. leaves the two table triggers installed and enabled.

It changes no application row and does not change the table policy, column grants or supported compatibility RPCs established by the preceding production containment.

## Verification

The network-disabled PostgreSQL 17 rehearsal passed 10 behavioral assertions and eight catalog post-checks. It covered trigger-wiring drift refusal, unchanged function OIDs/bodies/security modes, verified-flag behavior on a service insert, timestamp behavior through the authenticated compatibility RPC, direct anonymous/authenticated execution denial, trusted search paths, retained service execution and unchanged trigger wiring. The fixture was removed.

The preceding table/RPC containment was rerun independently and still passed 27 assertions plus nine catalog post-checks. Targeted ESLint and `git diff --check` passed.

The post-apply verifier is `supabase/verification/phone_verification_trigger_function_containment.sql`. It reads no verification rows. All eight rows must return `passed=true`.

## Expected client impact

Supported send-verification, verify-phone, service and authenticated compatibility-RPC flows should remain unchanged because they write the table or call supported RPCs; they do not invoke trigger functions directly. Any unknown client attempting to invoke either trigger function as an RPC will be denied. That is the intended containment boundary.

## Post-apply checks

1. Run the catalog-only verifier and require eight passing rows.
2. Re-read both function ACLs, search paths, security modes and trigger definitions.
3. Run production security and health advisors.
4. Check aggregate API, Edge and PostgreSQL logs for verification-path errors without opening rows or capturing codes, phone numbers, tokens or request contents.
5. When an approved disposable account is available, request and complete one synthetic production verification and confirm the owner status projection.

## Recovery

The migration is transactional and makes no row changes. Any guard or DDL failure rolls back the whole change. If a supported caller is unexpectedly denied after apply, preserve containment and add a forward correction granting only the minimum required execution to that exact trusted role or routing the caller through an existing supported RPC. Do not restore `PUBLIC`, `anon` or broad authenticated execution.
