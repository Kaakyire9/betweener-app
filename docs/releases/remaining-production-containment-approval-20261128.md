# Remaining production containment — approval packet

## Current verdict

The two authorized phone-verification corrections, the Chat summary-writer containment, the internal privileged-mutator containment, the profile-visibility trigger-function containment, the legacy-compatible superlike decrement containment and the Circle image Storage-policy containment are applied and verified on production project `jbyblhithbqwojhwlenv`.

The production containment package set recorded here is complete. These corrections are independent of BMRE, staging, Storage recovery, account deletion, Connect and Live.

## Applied production outcome — Chat summary writers

The owner authorized applying only:

- project: `jbyblhithbqwojhwlenv` (`betweener-app` production)
- migration: `20261128171725_chat_summary_writer_production_containment.sql`
- size: 4,763 bytes
- SHA-256: `20e4109ed23fa4f151b71a977388f68b1334cb05c5aacb33cf71827f3c18d5ca`

The exact file identity was rechecked immediately before application. A read-only production preflight at `2026-11-28 18:15:04.366541+00` found the project healthy and matched all six guarded function bodies, owners, security modes, search paths and ACLs; all three trigger bindings matched; all four supported authenticated client RPCs remained executable; and the containment migration was absent from hosted history.

The migration then committed successfully and is recorded in the hosted migration ledger as version `20261128181533`, name `chat_summary_writer_production_containment`. No other migration in this packet was applied.

The migration removes direct `PUBLIC`, `anon` and `authenticated` execution from the three internal Chat summary writers and their three trigger functions. It preserves `service_role`, all three installed trigger bindings, and the authenticated summary/read APIs:

- `rpc_get_chat_conversation_summaries(integer,integer)`
- `rpc_mark_chat_thread_read(uuid)`
- `rpc_mark_message_read(uuid)`
- `rpc_mark_messages_read(uuid[])`

The transaction refuses to run unless the six current function bodies, owners, security modes, search paths, ACLs and trigger bindings match the reviewed production catalog. The final network-disabled PostgreSQL rehearsal passed catalog-drift refusal and rollback, all six direct client denials, service execution, normal message/read/hide/reaction trigger flows, retained client reads and receipts, and the catalog-only verifier. Targeted ESLint and `git diff --check` passed.

The production catalog-only verifier returned `chat_summary_writer_production_containment: PASS`. An independent readback at `2026-11-28 18:15:52.22097+00` found `anon=false`, `authenticated=false` and `service_role=true` for all six contained functions. The verifier also confirmed all three trigger bindings remained enabled and the four supported authenticated Chat summary/read RPCs remained executable.

The post-apply security advisor removed the six target functions from both client-executable SECURITY DEFINER groups: anonymous notices changed from 288 to 282 and authenticated notices changed from 493 to 487. The health advisor remained empty. Other advisor groups were unchanged and remain separately scoped.

Aggregate logs from `2026-11-28 18:15:20+00` through `18:16:17+00` contained one PostgreSQL event naming the summary surface, zero summary-associated error events and zero apparent 5xx events across returned sources. Two PostgreSQL permission-denied events did not name the contained summary functions. The check used counts only and did not inspect application rows, messages, identifiers or content. This short window is an immediate post-apply signal, not proof of every live client path.

Expected live impact: normal Chat summary and receipt behavior should remain unchanged. An unknown client directly invoking an internal writer or trigger function will be denied; that is the intended containment. Recovery is a forward correction for an exact legitimate caller through an existing public API or minimum role grant. Do not restore broad client execution.

## Applied production outcome — internal privileged mutators

The owner authorized applying only:

- project: `jbyblhithbqwojhwlenv` (`betweener-app` production)
- migration: `20261128174125_internal_privileged_mutators_production_containment.sql`
- size: 5,983 bytes
- SHA-256: `a9af3a7dd79f9ce0b3ce942a7b7e8ebca403dedcc6bf1dc26040fe6b1021891f`

The exact file identity was rechecked immediately before application. A read-only production preflight at `2026-11-28 18:25:17.10926+00` found the project healthy and matched all 12 guarded function bodies, owners, security modes, search paths and ACLs. Both authenticated Circle wrapper RPCs and the service-only profile-guard wrapper remained executable, and the containment migration was absent from hosted history. An initial read-only preflight query had a PostgreSQL array-type mismatch and returned no catalog result; the corrected read-only query passed before the migration was submitted. No state changed in that failed query.

The migration then committed successfully and is recorded in the hosted migration ledger as version `20261128182549`, name `internal_privileged_mutators_production_containment`. No other migration was applied under this authorization.

The production catalog-only verifier returned `internal_privileged_mutators_production_containment: PASS`. An independent readback at `2026-11-28 18:26:19.719763+00` found `anon=false`, `authenticated=false` and `service_role=true` for all 12 contained functions. The verifier also confirmed the two authenticated Circle wrapper RPCs and the service-only profile-guard wrapper remained executable.

The post-apply security advisor reduced both client-executable SECURITY DEFINER groups by exactly 12: anonymous notices changed from 282 to 270 and authenticated notices changed from 487 to 475. None of the 12 exact targets remains in those findings. Three separately named profile-visibility trigger functions still match the shared text fragment and remain outside this authorized migration. The health advisor remained empty; other advisor groups were unchanged.

Aggregate logs from `2026-11-28 18:25:35+00` through `18:26:31+00` contained one PostgreSQL event naming the reviewed surface, zero target-associated error events, zero permission-denied events and zero apparent 5xx events across returned sources. The check used counts only and did not inspect application rows, identifiers or content. This immediate window is a post-apply signal, not proof of every scheduled or live path.

Expected live impact: direct client calls to the 12 internal helpers are now denied. Normal callers should continue through the preserved authenticated wrappers, database triggers or `service_role`. If a legitimate caller was omitted, use a forward correction scoped to that exact caller rather than restoring broad client execution.

## Applied production outcome — profile-visibility trigger functions

- migration: `20261128183724_profile_visibility_trigger_function_production_containment.sql`
- size: 4,098 bytes
- SHA-256: `b48b962c61054160bcc3cfd5aecbe022d9b0462bc9f380118bef723b705628c4`
- catalog-only verifier SHA-256: `f4fbe2973e14ea11c99b694eaed9153c22518f75affbc7cb0be51ddcce480b82`
- verifier: `supabase/verification/profile_visibility_trigger_function_production_containment.sql`

A fresh read-only production preflight at `2026-11-28 18:50:15.076964+00` found the exact project healthy on PostgreSQL 17.6, the migration absent, and all guarded function bodies, owners, security modes, search paths, ACLs and trigger bindings matching. An initial read-only query had a PostgreSQL array-type mismatch and returned no catalog result; the corrected read-only query passed before application. No state changed in that failed query.

Before application, all three exact functions were PostgreSQL-owned, `SECURITY DEFINER`, fixed-search-path trigger functions with direct execution granted to `anon`, `authenticated`, `postgres` and `service_role`. Each function had exactly one ordinary enabled trigger binding, with no column filter or `WHEN` clause:

- `trg_refresh_profile_visibility_entitlements_from_boosts()` on `profile_boosts`
- `trg_refresh_profile_visibility_entitlements_from_profiles()` on `profiles`
- `trg_refresh_profile_visibility_entitlements_from_subscriptions()` on `subscriptions`

No other database function source references these three names. Current checked-in app, component, library, feature, hook, root-startup and Edge source contains no literal caller. The available iOS and Android EAS source references, plus recorded revisions `ac672bd796c5e42f174e5be5a736af5eee85c66f` and `b78b980`, also contain no literal caller. Dynamic or external callers cannot be excluded by a literal-source scan.

The migration changed grants only. It refused to run unless every reviewed function body, owner, security mode, search path, ACL and exact trigger binding matched production. It removed direct `PUBLIC`, `anon` and `authenticated` execution while retaining `service_role`; it did not replace a function, trigger, table, policy or row. It committed successfully and is recorded in the hosted migration ledger as version `20261128185038`, name `profile_visibility_trigger_function_production_containment`. No other migration was applied under this authorization.

The network-disabled production-schema rehearsal passed fail-closed definition-drift rejection and rollback, the catalog-only verifier, direct anonymous/authenticated denial, service grant preservation, an authenticated owner-profile update through the existing trigger, and service-owned subscription and boost writes through their existing triggers. Targeted ESLint and `git diff --check` passed.

The production catalog-only verifier returned `profile_visibility_trigger_function_production_containment: PASS`. An independent readback at `2026-11-28 18:51:10.142803+00` found `anon=false`, `authenticated=false`, `service_role=true` and the exact enabled trigger binding preserved for all three functions.

The post-apply security advisor removed all six target findings: anonymous client-executable `SECURITY DEFINER` notices changed from 270 to 267 and authenticated notices changed from 475 to 472. None of the three targets remains in either group. The health advisor remained empty.

The immediate aggregate log window from `2026-11-28 18:50:30+00` through `18:52:30+00` returned 48 events across Edge, function and PostgreSQL sources. It contained zero target-name events, zero migration-name events, zero target-associated error events, zero permission-denied events and zero apparent 5xx events. The check used counts only and did not inspect application rows, identifiers, tokens or content. This short window is an immediate post-apply signal, not proof of every live or scheduled path.

Expected live impact: normal profile, subscription and boost writes continue through the preserved triggers. A client directly trying to invoke a trigger-only function is denied. If an unknown legitimate caller appears, use a forward correction scoped to that exact caller; do not restore broad client execution.

## Applied production outcome — legacy-compatible superlike decrement

- migration source: `20261128174925_decrement_superlike_production_containment.sql`
- hosted ledger version: `20261128191409`
- hosted ledger name: `decrement_superlike_production_containment`
- size: 3,429 bytes
- SHA-256: `de6a96b6326ba985260a2426af323915c9173da585d27f1d72aaa8c6a71fab15`
- verifier: `supabase/verification/decrement_superlike_production_containment.sql`

Available installed-client source provenance at `b78b980` calls `decrement_superlike(uuid)` directly with the current profile ID, so authenticated execution could not simply be revoked. The correction keeps authenticated and service execution, removes anonymous/PUBLIC execution, binds authenticated calls to a profile owned by `auth.uid()`, and preserves the existing service override and `NO_SUPERLIKES` result.

The exact file identity was rechecked immediately before application. A final read-only production preflight at `2026-11-28 19:13:58.138431+00` found the project healthy on PostgreSQL 17.6, the migration absent and every exact body, owner, security mode, search path, ACL, profile-ownership column and migration guard matching. The migration then committed successfully. No other migration was applied under this authorization.

The production catalog-only verifier returned `decrement_superlike_production_containment: PASS`. An independent readback at `2026-11-28 19:14:33.435104+00` found the reviewed body SHA-256 `266657718a3f2a7e068c68948902eeee9f7e56ded5e25234bb21deb53a2746d2`, owner `postgres`, `SECURITY DEFINER`, fixed search path `public, pg_catalog`, `anon=false`, `authenticated=true` and `service_role=true`.

The post-apply security advisor reduced anonymous client-executable `SECURITY DEFINER` notices from 267 to 266 and removed the target from that group. Authenticated notices remain 472 and still include this RPC because authenticated execution is intentionally preserved for the supported installed client; the function now enforces profile ownership internally. The health advisor remained empty.

The aggregate-only log window from `2026-11-28 19:13:50+00` through `19:14:49.875+00` returned 57 events across Edge, function, PostgreSQL and PostgREST sources. It contained zero target-name events, zero migration-name events, zero target-associated error events, zero permission-denied events and zero apparent 5xx events. No application row, profile, identifier, token or content was inspected. This short window is an immediate post-apply signal, not proof of every live client path.

Expected live impact: supported signed-in clients continue calling the same RPC and can decrement only their own profile. Anonymous calls and authenticated cross-profile calls are denied. If a legitimate caller needs adjustment, use a forward correction scoped to that caller rather than restoring broad execution.

## Applied production outcome — Circle image Storage policies

- migration: `20261128173114_circle_images_production_containment.sql`
- hosted ledger version: `20261128192959`
- hosted ledger name: `circle_images_production_containment`
- size: 8,297 bytes
- SHA-256: `c6f5ff3b086d021db01c78a1e84be174f1e0649ce5fac76747950e600473b4b7`
- verifier: `supabase/verification/circle_images_production_containment.sql`
- verifier SHA-256: `5fb03968160043924c96e3199269cb87e6651ef108bf52cea4dc1717a5f78522`

The current four Storage policies authorize any authenticated user using only `bucket_id = 'circle-images'`. The replacement derives the actor from `auth.uid()` and preserves reads for owners, platform admins, active members, pending unexpired invitees and approved unarchived public Circles. Writes are limited to the Circle owner or platform admin, matching the current `rpc_update_circle_image` authority. It does not accept a caller-supplied actor identity.

The final read-only production preflight at `2026-11-28 19:23:42.244534+00` found the project healthy on PostgreSQL 17.6, the migration absent, the bucket private, both helper names unused and all 18 authority columns present. The exact `is_admin_user(uuid)` and `rpc_update_circle_image(uuid,uuid,text)` owners, bodies, security modes, search paths and grants matched. All four current policy definitions matched bundle SHA-256 `a2309240f437cadcdcc206ed06ae5339ea8b73afd294fdb60e025e5e7be9b43a`. Every migration fail-closed catalog guard passed. An earlier read-only query had one missing parenthesis and returned no catalog result; the corrected query passed and neither query changed state.

Current source and the available revision `ac672bd796c5e42f174e5be5a736af5eee85c66f` create signed URLs, upload under `<circle-id>/...` with `upsert=true`, and call the ownership-checking image RPC. The older installed-client source reference `b78b980` creates the same signed URLs and owner-scoped uploads, then updates the creator's Circle row directly. The replacement preserves the required `SELECT`, `INSERT` and `UPDATE` access for an eligible owner, while retaining owner/admin delete authority. The only Edge source literal is the held account-deletion bucket inventory; service-role behavior is not changed by these authenticated policies.

A fresh network-disabled PostgreSQL 17 fixture passed all 27 assertions, including public/member/invite/owner/admin reads, outsider denial, member/invite write denial, owner/admin writes, moves and deletes, invalid paths, installed legacy owner updates, exact RPC authority, catalog verification and fail-closed authority drift. It reported `fixtureNetwork: none` and `fixtureStopped: true`. Targeted ESLint passed.

Seven earlier 24-hour aggregate Storage-log slices contained 1,482 `circle-images` signed-read/sign operations (469 successful signed reads, 350 failed signed reads and 647 authenticated sign operations), 16 service-role list operations and no observed write operation. A fresh final 24-hour window ending `2026-11-28 19:22:28.823+00` contained 292 Storage-log and 332 Edge-log events referencing `circle-images`, with zero aggregate error-status or apparent write events. These aggregates contain no object paths or user identifiers. They show active read compatibility risk, not row or object contents.

The owner authorized this exact migration for production project `jbyblhithbqwojhwlenv`. A final read-only preflight at `2026-11-28 19:29:47.171903+00` rechecked the 8,297-byte source at SHA-256 `c6f5ff3b086d021db01c78a1e84be174f1e0649ce5fac76747950e600473b4b7`, found the migration absent and passed every catalog guard. The migration then committed successfully. No other migration was applied under this authorization.

The production catalog-only verifier returned `circle_images_production_containment: PASS`. An independent readback at `2026-11-28 19:30:26.529493+00` found the bucket still private; exactly four authenticated policies for `SELECT`, `INSERT`, `UPDATE` and `DELETE`; the new policy-bundle SHA-256 `7319fb577f5ff913e54786b1a6313695fab74dd8581c6ed96c52bad0523a558e`; and the existing image RPC unchanged at SHA-256 `1a4cc4cf18f5595a89330abbe44ce46e2acf859d41fc644c936a53984f1c25b2`. Both helpers are PostgreSQL-owned, fixed-search-path `SECURITY DEFINER` functions with `anon=false`, `authenticated=true` and `service_role=false`.

The security advisor kept anonymous client-executable `SECURITY DEFINER` notices at 266. Authenticated notices increased from 472 to 474 because the two exact policy helpers must be executable by the authenticated role for Storage RLS evaluation; both helpers enforce `auth.uid()`-derived Circle authority and accept no caller-supplied actor. The health advisor remained empty.

The immediate aggregate-only window from `2026-11-28 19:29:45+00` through `19:30:42.871+00` returned 82 events across Auth, Edge, function, PostgreSQL and PostgREST sources. It contained zero Circle-image, helper-name or migration-name events, zero target-associated errors or 4xx/5xx events, zero permission-denied events and zero apparent 5xx events. No object path, application row, user identifier, token or content was inspected. This short window is an immediate post-apply signal, not proof of every live client path.

Expected live impact: approved public Circles remain readable to signed-in users; creators, platform admins, active members and pending unexpired invitees retain their intended private reads; only creators and platform admins may upload, replace or delete images. An authenticated outsider loses the former unintended ability to read or write every Circle image. A user relying on a stale, removed, expired or otherwise unsupported relationship is denied, which is the intended containment boundary.

Post-apply recovery should be a forward correction for the exact legitimate authority that was omitted, preserving outsider containment. Do not restore the four broad `bucket_id='circle-images'` policies. The migration is transactional and its catalog guards refuse drift before replacing any policy.

## Log coverage and limits

Seven separate production windows from `2026-11-21 18:00:00+00` through `2026-11-28 18:00:00+00` were reviewed using counts only. The available PostgREST log `path` field contained zero `/rpc/` paths even for known API traffic, so it cannot establish whether the reviewed RPCs were called. Zero function-name matches are therefore not evidence of non-use. Storage logs do expose operation categories and support the Circle aggregate above.

No application row, message, phone number, verification code, token, object path or user identifier was opened or retained. The exposure findings remain separate from any conclusion about actual exploitation.

## Advisor state

The production health advisor reports no findings. After the Circle image containment, current security advisor groups include 266 anonymous and 474 authenticated SECURITY DEFINER execution notices; these are deterministic inventory warnings and include supported client APIs, trigger-only functions, extension functions and other independently reviewed surfaces. They are not 740 independently confirmed vulnerabilities. The authenticated group intentionally includes `decrement_superlike(uuid)` and the two new Circle policy helpers because those supported paths retain authenticated execution behind ownership checks. The advisor also reports leaked-password protection disabled; that is an Auth configuration and UX decision, not part of any SQL migration in this packet.

`public.spatial_ref_sys` is the single `rls_disabled_in_public` error and is the PostGIS extension catalog, not an application table. The remaining search-path and performance advisor groups require separate, scoped review and are not authorization to alter unrelated production features.

## Production boundary

No package here authorizes BMRE deployment, staging release, account-deletion changes, Storage capture, Connect, Live, Circle succession, application release or broad migration push. Each hosted change requires its exact migration name and project authorization.
