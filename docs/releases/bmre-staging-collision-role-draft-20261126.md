# Synthetic Storage collision role — review draft

**Draft only; do not apply.** This is a proposed temporary identity for a synthetic Storage API collision test in staging project `xsgzxadwuxuziubglvps`. It has not been deployed or tested against the Storage gateway. No working custom-role token issuer has been established. It does not authorize a production backup or real-media access. The role and two paths are fixed specifically for this single rehearsal.

On 26 November, read-only catalog checks found the occupied path, did not find the control path, and did not find this role or these policy names. Those observations are time-sensitive; repeat preflight immediately before any future application. The source object's bytes must be independently read and checked against the already pinned fingerprint before and after the attempted collision. Never treat a metadata row as proof of the bytes.

Existing permissive `PUBLIC` policies apply to every role. The restrictive fence below narrows those policies for this particular role on `storage.objects`; it does **not** constrain public-bucket downloads, already-issued signed URLs, other schemas, RPCs, role switching, or a token issuer. Review effective grants and callable `PUBLIC` functions across all exposed schemas, the role membership graph and connection behavior before using any token. The Storage service's actual SQL privileges and role switching need real-API qualification. The absence of `anon` membership is deliberate; whether Storage accepts this arrangement is unverified.

The [Supabase custom-role guide](https://supabase.com/docs/guides/storage/schema/custom-roles) describes signing a role JWT using a project signing secret, which can grant much broader authority than this role. Do not expose that signer in scripts, logs, chat, or a worker. Do not install a new project-wide signing key or alter an Auth hook just for this drill without separate review. No signer or bearer token has been created for this draft.

## Proposed setup SQL

The guard deliberately aborts the transaction. A reviewer must first resolve the token and effective-privilege gates and replace the guard with current checks; copying this block as-is makes no changes.

```sql
BEGIN;
DO $$ BEGIN
  RAISE EXCEPTION 'DRAFT: credential issuance and complete privilege review not qualified';
END $$;

CREATE ROLE bmre_collision_drill_20261126
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT bmre_collision_drill_20261126 TO authenticator;
GRANT USAGE ON SCHEMA storage TO bmre_collision_drill_20261126;
GRANT SELECT, INSERT ON storage.objects TO bmre_collision_drill_20261126;

CREATE POLICY bmre_collision_drill_20261126_select
  ON storage.objects FOR SELECT TO bmre_collision_drill_20261126
  USING (bucket_id = 'bmre-storage-drill-d0bc73f8' AND name IN (
    'bmre-test-occupied-9e7a.txt',
    'bmre-collision-control-aacb46a57883eeb87afd67899f0a01b2.txt'
  ));
CREATE POLICY bmre_collision_drill_20261126_insert
  ON storage.objects FOR INSERT TO bmre_collision_drill_20261126
  WITH CHECK (bucket_id = 'bmre-storage-drill-d0bc73f8' AND name IN (
    'bmre-test-occupied-9e7a.txt',
    'bmre-collision-control-aacb46a57883eeb87afd67899f0a01b2.txt'
  ));
CREATE POLICY bmre_collision_drill_20261126_fence
  ON storage.objects AS RESTRICTIVE FOR ALL TO bmre_collision_drill_20261126
  USING (bucket_id = 'bmre-storage-drill-d0bc73f8' AND name IN (
    'bmre-test-occupied-9e7a.txt',
    'bmre-collision-control-aacb46a57883eeb87afd67899f0a01b2.txt'
  ))
  WITH CHECK (bucket_id = 'bmre-storage-drill-d0bc73f8' AND name IN (
    'bmre-test-occupied-9e7a.txt',
    'bmre-collision-control-aacb46a57883eeb87afd67899f0a01b2.txt'
  ));
COMMIT;
```

Before considering execution: verify target project and private bucket, exact occupied object identity and fingerprint, absence of the control object and role/policy names, grants to the applying operator, SQL role memberships including possible `SET ROLE`, RLS and table ownership, `PUBLIC` ACLs and exposed SECURITY DEFINER routines. Review actual JWT issuance, claims, TTL, custody and revocation. Obtain live positive and negative API evidence using only this synthetic namespace. If the control's creation result is ambiguous, inspect it; do not retry or overwrite blindly. The role intentionally has no UPDATE or DELETE grant.

## Proposed teardown

First stop the test and, after review, revoke the role from `authenticator` so future switches are denied; check outstanding requests and token expiry. Then separately remove only the known synthetic control object through an authorized Storage API, after verifying its identity; do not write or delete Storage metadata directly and do not delete the occupied target. Confirm that the intended control object is absent and the original target's bytes remain unchanged. A preexisting control object or ambiguous ownership requires review rather than deletion.

```sql
BEGIN;
DO $$ BEGIN
  RAISE EXCEPTION 'DRAFT: verify target project and role membership before revocation';
END $$;
REVOKE bmre_collision_drill_20261126 FROM authenticator;
COMMIT;
```

After the test, inspect dependent grants and policies, remove only the three policies and the dedicated role's grants and role, and confirm those exact objects are gone. This draft deliberately aborts until a reviewer supplies the preconditions. Running the statements separately changes atomicity and requires review.

```sql
BEGIN;
DO $$ BEGIN
  RAISE EXCEPTION 'DRAFT: resolve in-flight requests, synthetic control cleanup and dependencies first';
END $$;
DROP POLICY bmre_collision_drill_20261126_select ON storage.objects;
DROP POLICY bmre_collision_drill_20261126_insert ON storage.objects;
DROP POLICY bmre_collision_drill_20261126_fence ON storage.objects;
REVOKE SELECT, INSERT ON storage.objects FROM bmre_collision_drill_20261126;
REVOKE USAGE ON SCHEMA storage FROM bmre_collision_drill_20261126;
DROP ROLE bmre_collision_drill_20261126;
COMMIT;
```

If a short-lived bearer token was issued, membership revocation is not itself proof that already-running requests stopped or that all caches refreshed. Verify subsequent denial at the supported gateway and wait for token expiry; do not rotate shared JWT or Storage signing keys to end this synthetic drill.

## Local evidence

`node scripts/test-bmre-synthetic-reader-rls.cjs` passed 12 existing PostgreSQL model checks and six further checks with a restrictive fence in a network-isolated disposable database. The new checks cover the synthetic allowed target/control, a broad `PUBLIC` policy, denial outside the fence, a duplicate insert, and absence of an unrelated role membership. They do not exercise this exact hosted SQL, Storage gateway, JWT, caches, public HTTP URLs or effective permissions in other schemas.
