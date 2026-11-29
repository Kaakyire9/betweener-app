# Production containment approval — 28 November 2026

## Applied outcome

The corrected migration was specifically authorized and applied only to production project `jbyblhithbqwojhwlenv`. Supabase recorded it as migration version `20261128162008`, name `phone_verifications_production_containment`. The applied local source was 2,895 bytes with SHA-256 `9d976818b2508b2b9a112417420d17a91f0316d7604807d3fa2eb2cc62f3729a`.

The catalog-only verifier returned `passed=true` for all nine checks: RLS remained enabled; the owner policy was the only remaining policy; anonymous table access and authenticated writes were removed; authenticated sensitive columns were denied; the owner projection, service flow and authenticated compatibility RPCs were preserved; and cleanup became service-only. The health advisor returned no findings. No application row, verification code, phone number, token or request contents were read.

The first post-apply aggregate window, `2026-11-28 16:20:08+00` through `16:22:45+00`, contained no matching verification request and no related PostgreSQL error. It therefore establishes no immediate error signal but does not prove a live verification completed after the change. The preceding one-hour aggregate contained successful owner reads and service writes without an error status.

A post-change advisor independently identified pre-existing direct execution grants on the two trigger functions `phone_verifications_set_verified_flag()` and `bump_phone_verifications_updated_at()`, plus mutable search-path configuration. Catalog and source readback confirmed both return `trigger` and are installed only as table triggers; no direct RPC call appeared across seven reviewed 24-hour slices. This was outside the first authorized migration. The separately authorized forward correction was subsequently applied and verified as recorded in [phone-verification trigger-function containment approval](phone-verification-trigger-function-containment-approval-20261128.md).

## Approval requested

Authorize applying only `20261128143303_phone_verifications_production_containment.sql` to production project `jbyblhithbqwojhwlenv` (`betweener-app`). Do not include the Circle, Chat/BMRE, Storage-recovery, account-deletion, Connect or Live changes.

Corrected migration identity: 2,895 bytes; SHA-256 `9d976818b2508b2b9a112417420d17a91f0316d7604807d3fa2eb2cc62f3729a`.

No production change had been applied while preparing this request.

The first authorized bytes were not applied: the final production preflight found that three current owner-policy names use the plural `verifications`, while the authorized guard pinned singular names. The fail-closed guard would have aborted. The local migration and fixture were corrected to the exact hosted names and the full rehearsal was rerun, so the corrected hash requires renewed specific authorization.

## Confirmed production condition

Catalog inspection on 28 November found RLS enabled on `public.phone_verifications`, but permissive `PUBLIC` policies and table-level `ALL` grants made broad reads and writes effective for both `anon` and `authenticated`. The exposed columns include verification provider, request-network and request-client metadata. No verification row, phone number, code, token or provider identifier was opened during this audit.

The supported flows are narrower:

- Deployed `send-verification` v82, `verify-phone` v76, `finalize-signup` v46 and `auth-bootstrap` v42 use the service role and retain table access.
- Current source and the available `ac672bd` installed-client source reference use the Edge routes and an authenticated owner-only status projection.
- The older available `b78b980` source reference uses `rpc_get_phone_verification_status()` and `rpc_link_phone_verification(text)`; authenticated execution remains available.
- No current runtime caller was found for direct client inserts or updates. The unused helper definitions are not authority to preserve broad writes.

These Git references are source provenance only. They do not attest an exact installed binary or OTA payload.

## Exact change

The migration fails closed unless the current six-policy bundle and three RPC signatures match the audited catalog. In one transaction it:

1. removes the five broad policies and replaces the duplicate owner policies with one authenticated owner-select policy;
2. removes all `anon` table access and all authenticated table writes;
3. grants authenticated clients `SELECT` only on `user_id`, `phone_number`, `status`, `is_verified` and `verified_at`, still constrained by owner RLS;
4. restricts orphan cleanup to `service_role`;
5. preserves authenticated and service execution of the two supported compatibility RPCs.

## Verification

The network-disabled PostgreSQL 17 rehearsal passed 27 assertions plus nine catalog post-checks. It covered policy-drift refusal, service send/verify writes, owner projection, cross-owner denial, sensitive-column denial, all direct client write denials, anonymous denial, both compatibility RPCs and service-only cleanup. The fixture was removed.

The catalog-only post-check is `supabase/verification/phone_verifications_production_containment.sql`. It reads no application rows. After apply, verify all nine rows return `passed=true`, then check aggregate API and Edge status only:

- one synthetic production verification request and completion using an approved disposable account;
- owner status read succeeds;
- cross-owner and sensitive-column reads are denied without opening another user's row;
- deployed send/verify error rate does not regress;
- no direct authenticated writes appear.

## Expected client impact

Supported current and available legacy flows remain intact. Any unknown client directly inserting, updating or deleting `phone_verifications`, or reading another user's verification state, will fail. That failure is the intended containment boundary.

## Log evidence and limits

Seven separate 24-hour production log slices, 21–28 November, showed authenticated owner-style GETs and service/Edge reads and writes. No authenticated direct write was observed. No call to either compatibility RPC was observed in that window. Two successful GET metadata records lacked an API-key role and client identifier; the retained aggregate fields cannot attribute them or establish that user data was returned.

The logs do not establish activity before retention, row contents, caller intent, exact installed-client provenance, or every control-plane/internal access path. The exposure finding therefore remains separate from any claim that rows were actually accessed.

## Recovery

The migration is transactional and makes no row changes. A precondition or DDL failure rolls back the entire change. If a legitimate caller is discovered afterward, keep containment in place and make a forward correction for that exact caller through an owner-scoped RPC or minimum column privilege. Do not restore broad `PUBLIC`, `anon` or authenticated writes.

## Independent follow-ups — not authorized by this request

- The three Chat summary helpers have a separate tested execution-revocation migration; no direct API calls were observed in the same seven-day window.
- `circle-images` has a separate tested policy replacement preserving public-circle, owner, active-member, pending-invite and platform-admin reads while limiting writes to Circle owners/admins.
- The Chat-only production package remains under qualification against the exact production ledger and is not part of this hotfix.
