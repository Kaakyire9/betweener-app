# Betweener Chat 1.2.0 release blocker closure

Nyansapa Ltd · 21 November 2026 UTC · Local correction and release preparation

| Track | Verdict | Boundary |
| --- | --- | --- |
| A. Staging deployment readiness | **BLOCKED** | The 18-file order and six Edge source graphs are verified. Current target-specific operational evidence and change authorization remain open. |
| B. Production v2 push registration | **PASS locally** | Both candidate variants speak v2 and the lifecycle has offline coverage. Production notification cutover remains **BLOCKED** until the server transition and signed-client coverage are qualified. |

[Original release plan](betweener-1-2-0-chat-release-plan.md) · [Frozen candidate](betweener-1-2-0-chat-candidate-manifest.json) · [Push candidate delta](betweener-1-2-0-chat-push-candidate-delta.json)

## A. Exact staging blockers and deployment order

The retained catalog identified all 27 inherited prerequisites and none of candidate IDs 1–12 when SC05 ran. It did not inspect IDs 13–18. DR-4B confirmed the project identity and PostgreSQL version and did not refresh the ledger. The owner's latest retained screenshot shows a completed physical point on **20 November 2026 at 23:25:00 UTC**. Its current eligible lifetime, same-project restore eligibility, and validated recovery coverage remain open. Storage object bytes remain outside coverage. The six historical SC03 IDs and JWT modes identify catalog observations. Resolved/deployed bundle digests remain open. [Staging authorization package](betweener-1-2-0-chat-staging-deployment-authorization.md) · [DR-4B receipt and eligibility finding](chat-dr4b-staging-recovery-evidence.md)

1. Pin the exact existing staging ref `xsgzxadwuxuziubglvps` and current eligible backup. Owner approves synthetic data-loss, downtime, Storage loss limits and a verified scoped maintenance/forward repair boundary. Hosted restore and recovery activation stay held.
2. Reconcile the applied prefix of all 18 ordered migration IDs, current effective objects and ACLs, lock/operator authority and 27 prerequisites. Specifically confirm whether push metadata is writable outside the registration authority. Verify that legacy routes and autonomous workers cannot bypass the admission boundary during the cut.
3. Establish redacted current Auth issuer/callback/client IDs and matching stage-only worker and provider bindings. Config binds package `com.aduboffour.betweener.staging`, Expo project `7f38a835-2da7-419b-a20b-e1a12e021547`, and Firebase sender `1078432862764`. The exact signed iOS Firebase, APNs topic/team and signed Android Firebase/FCM binding still need qualification. Keep delivery held until separate signed-device and synthetic route approval.
4. Apply the exact approved missing suffix from the package, then verify normal segment 1, target identity, empty recovery-operation head, roles, privileges, Realtime and Storage. Promote `private-message-guard-send`, then `chat-attachment-finalize`, then `chat-attachment-consume`, all with gateway JWT On. Include the compatible `moderation-evidence-retention` and `push-notifications` handlers (historical gateway JWT Off, separate worker authentication) only under their approved contracts. Keep `chat-attachment-retention` unscheduled and gateway JWT On until authenticated invocation is proven. Shared moderation and account erasure routes retain their existing release gates. Legacy sign/mark exposure stays absent or denied.
5. Keep the staging cohort held pending separate synthetic and signed-device scopes. Stop for any target, hash or grant drift, unverified hold, consent/media isolation failure, false receipt, unexpected generation, duplicate send or exceeded lock budget. Retain operation evidence and use the approved compatible forward repair. The package defines monitors for queue, dispatch, recipient, media and cursor integrity and excludes hosted restoration.

[Ordered SQL and six function manifests](betweener-1-2-0-chat-staging-deployment-authorization.md#verified-sql-order) · [Resolved and signed artifact gates](betweener-1-2-0-chat-release-plan.md#3-exact-database-and-edge-order)

## B. Production-capable client correction

`upsert_push_token_v2` now receives the canonical environment, native application ID, Expo project, authenticated user, exact app version/platform and the same per-application SecureStore UUID for installation and device identity in both variants. The bundled identity, installed application ID, embedded Expo identifiers and exact HTTPS Supabase origin must agree before token acquisition. The call uses the existing session-bound Supabase transport and local verified owner generation. A delayed result cannot announce success for a retired account. Malformed tokens, missing v2, provenance refusal and installation conflict have no legacy fallback. No raw bearer, Expo token or error body is added to telemetry. [Native registration](../../lib/notifications/push.ts) · [Session-bound transport](../../lib/supabase.ts#L693)

| Lifecycle | Evidence and limit |
| --- | --- |
| Initial session and refresh | Auth starts registration independently of E2EE initialization. Foreground and owner recovery retry within the current session. A same-session token refresh supplies the current bearer at send time. The native token listener passes the rotated native token to Expo's token exchange for the same verified project. One serialized mutation queue orders local registration/deletion calls. |
| Explicit logout and account switch | Retires the old local attempt immediately. Uses only the retiring owner's authenticated bearer to attempt an exact user/environment/app/Expo/installation delete when a stored ID exists. Logout proceeds after the at-most-three-second attempt regardless of result. Signing out other sessions keeps the current installation. Direct account switches also attempt cleanup before replacing the local owner. New registration uses only the new owner, and v2 rebinds a matching installation. |
| Permission revocation | When observed during registration or foreground reconciliation, attempts the same scoped deletion for an existing installation. No token mint, installation allocation or broad deletion occurs. |
| Reinstall and provider invalidation | A valid retained per-app ID is reused. A vacant store creates a new UUID only when registering. Valid newly issued Expo tokens can register. Reused Expo token already bound to another installation can be refused by v2. Keep that refusal fail-closed and qualify authorized stale-install handling. Rotation refreshes the row for the proven installation. No worker invalidation policy changed. |

Offline or expired-session logout, a timed-out request already at the server, and provider-accepted or displayed notifications cannot be confirmed revoked by the client. The local fence continues to protect callbacks and writes. Require signed/provider evidence of ownership transition and a managed orphan/failed-revocation policy before production. An old unbound registration is outside the exact v2 cleanup scope. [Auth lifecycle and direct switch](../../lib/auth-context.tsx) · [Sign-out service](../../lib/auth/sign-out-session.ts) · [v2 authorization, rotation and quarantine](../../supabase/migrations/20261006150000_push_environment_provenance_hardening.sql)

## C. Installed-client compatibility and cutover

| Contract | Retained 1.1.1 | Corrected 1.2.0 | Gate |
| --- | --- | --- | --- |
| Legacy production push ABI | Existing five-argument registration and routing. Keep installed behavior until safe transition. | Requires authoritative v2. Missing v2 fails closed, so the old backend cannot qualify candidate push. | Preserve current production configuration. Obtain exact, approved catalog and signed-client evidence before any shared switch. |
| Strict v2 and delivery | Legacy EXECUTE is revoked and legacy destinations are quarantined by the current provenance migration. An unchanged installed 1.1.1 cannot re-register. | Exact env/app/Expo/installation tuple and owner binding, foreground/native rotation and exact cleanup. | Qualify both platforms against the actual production v2 tuple, effective RPC/table authority, worker selection and invalidation. Stage v2 alone does not qualify production credentials or transport. |
| Profile-signal mutual acceptance | Direct legacy profile acceptance is incompatible with hardened rules. | Server mutual acceptance and blocks govern publication. | Qualify secure reconfirmation/upgrade boundary or tested compatible consent path. Preserve authenticated relationship authority. |
| Photo/album and historical media | Legacy finalizer v35 and request shapes. Some historical recipients lack sufficient binding. | Requires compatible preflight, canonical Storage/publication and outcome lookup. | Qualify mixed media contracts before exposure. Repair proven historical bindings only. Deny reads on ambiguous records. |
| Pending legacy view-once | Existing in-flight records can lack verified provenance. | Supports atomic consume for authorized canonical attachment. | Drain only verified old operations or approve controlled retirement/reselection. No reactivation of consumed, unverified or recovered view-once. |
| Delivery, Read and badges | Old client and push worker can expose inferred ticks or legacy counters. | Recipient ACK establishes Delivered; privacy controls Read and private seen. | Qualify exact mixed-version semantics, opt-out and counts. Do not infer delivery from push handoff. |
| Native cache on upgrade | Older native caches may persist. | App-owned cache fences passed offline tests. | Physical old-to-new synthetic tests on iOS and Samsung, including view-once, logout and account-switch cleanup. |

The inherited provenance migration introduces v2, quarantines legacy rows and removes v1 EXECUTE together. Applying it as-is before compatible coverage would interrupt 1.1.1. The retained v1 writer also updates matching token ownership without independently protecting v2 provenance fields. Simply retaining v1 alongside v2 is unsafe. Production needs either a separately reviewed, tested transition that enables v2 while independently protecting verified rows and legacy delivery, or an explicit coordinated minimum-client cutover once replacements and safe routing are ready. Define the eligible installed population, measure signed-client and valid-registration coverage and obtain owner sign-off before strict enforcement. Include rollback to an authorized compatible artifact or a traffic hold and forward repair. Never fall back to an unverified destination.

The baseline repository grants client writes on owned `push_tokens` rows. The strict migration shown here does not independently revoke all such writes. Verify current effective grants and provenance-column authority on each deployment target. If a direct client write can modify authoritative provenance, require a separately reviewed server correction before release. This source finding is separate from hosted exploit testing. [Retained v1 and table grants](../../supabase/migrations/20260713034644_remote_production_baseline.sql#L29397) · [v2 rollout coupling](../../supabase/migrations/20261006150000_push_environment_provenance_hardening.sql#L288) · [Release compatibility decisions](betweener-1-2-0-chat-release-plan.md#4-release-blocker-register)

## D. Verification and candidate inventory

Baseline `feature/betweener-live` at `efc49b4d058de10e49955975fb8dfa9b871858a3`. Apply the five reviewable file changes in the delta to the approved Chat-only package input. The verification receipt checks the original manifest, all 18 SQL files and the inherited relationship prerequisite, unrelated inputs from the 2,960-path snapshot, current Edge inputs and 859 DR-3 evidence hashes. Existing unrelated changes and reports remain preserved.

| File | Release delta |
| --- | --- |
| [push.ts](../../lib/notifications/push.ts) | Both v2 tuples, native token and lifecycle integration, owner fencing and scoped revocation. |
| [auth-context.tsx](../../lib/auth-context.tsx) | Auth-qualified lifecycle, prior-owner revocation on account switch and logout sequencing. |
| [sign-out-session.ts](../../lib/auth/sign-out-session.ts) | Bounded push cleanup before the common Supabase logout path. |
| [push-environment-provenance.regression.test.ts](../../__tests__/push-environment-provenance.regression.test.ts) | Correct stage tuple and no-legacy-fallback contract assertion. |
| [push-registration-lifecycle.regression.test.cjs](../../__tests__/push-registration-lifecycle.regression.test.cjs) | Deterministic fixtures for actual client requests, owner refresh/retirement, direct failure, token rotation and exact invalidation. |

[Staging authorization package](betweener-1-2-0-chat-staging-deployment-authorization.md) · [Candidate delta hashes](betweener-1-2-0-chat-push-candidate-delta.json) · [Preservation receipt](../../.tmp/chat-120-blockers/verification.json)

| Offline verification | Result |
| --- | --- |
| Registration and notification suites | **109/109 passed**, including 17 registration/lifecycle cases and the existing security, compatibility, expiry, receipt separation, preview and shared Connect contract checks. No providers contacted. [Acceptance log](../../.tmp/chat-120-blockers/notifications-acceptance.log) |
| Focused Auth and Chat React Native | **19/19 passed** in three suites covering auth recovery, session transport and Chat admission. [React Native log](../../.tmp/chat-120-blockers/rn-auth-final.log) |
| Final TypeScript and scoped ESLint | **PASS**, both exit 0 on the final source and test files. [Commands and exit codes](../../.tmp/chat-120-blockers/acceptance-receipt.json) |
| Extra Connect interaction suite | One late-bound ended-call test reached its existing 5,000 ms timeout in the aggregate and isolated suite. The same test timed out with the three edited product modules guarded against import. The guard did not fire. No Connect code or timeout changed. [Aggregate attempt](../../.tmp/chat-120-blockers/rn-auth-notifications.log) · [Isolated attempt](../../.tmp/chat-120-blockers/rn-connect-isolated.log) · [Import-guard rerun](../../.tmp/chat-120-blockers/rn-connect-import-guard.log) |

The initial TypeScript run exposed missing permission fields in the installed Expo declaration. The corrected client uses a narrow compatibility type with the SDK's existing `status` fallback. [Initial compiler output](../../.tmp/chat-120-blockers/typecheck.log)

## E. Next authorization

**Next action.** Owner supplies the current eligible staging backup record, accepts the ordinary-stage risk limits and supplies the missing scoped ledger, isolation, worker and bundle attestations. If owner evidence cannot answer a field, obtain only a fresh approval for that missing metadata read. Once those gates close, complete the single conditional staging deployment authorization in the companion package. It pins the exact stage ref, operator, verifier, time, backup, approved maintenance control, migration suffix, bundle digests and stop conditions, leaving staging traffic held for separate qualification.

Production needs its own separately authorized compatibility decision and preflight. This work performed no hosted request or write against either project, provider notification send, migration application, Edge deployment, worker change, build, or recovery activation.
