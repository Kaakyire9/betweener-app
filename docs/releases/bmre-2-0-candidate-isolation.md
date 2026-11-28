# BMRE scoped candidate preparation

This is a local source-isolation procedure, not a release or deployment manifest. Do not freeze a candidate while implementation is still changing or treat the output as approval to deploy. The shared worktree and its unrelated changes remain in place.

The older `prepare-120-isolated-candidate.cjs` includes all dirty and untracked files except a short denylist. Do not use it as the BMRE release selector. `prepare-bmre-scoped-candidate.cjs` instead takes an explicit, reviewed plan: Git HEAD plus exactly the selected working-tree changes. All other dirty tracked paths revert to their HEAD content **inside the new snapshot only**; all other untracked files are omitted. The manifest lists unselected changes so they can be reviewed for missing dependencies. A missing dependency or a desired earlier change that was not selected is a candidate defect, even if the materializer succeeds.

## Plan format

Create a UTF-8 JSON file in the workspace temporary directory after reviewing every intended changed file and dependency. Use the exact `git status --short` status and SHA-256 of each selected file. A deletion has a null hash. The following is a format illustration, not a working plan or an approved scope:

```json
{
  "schema": "bmre-scoped-overlay-v1",
  "reviewStatus": "reviewed-for-local-rehearsal",
  "baseHead": "0000000000000000000000000000000000000000",
  "overlay": [
    { "path": "lib/chat/example.ts", "status": " M", "sha256": "replace-with-64-lowercase-hex-characters" },
    { "path": "lib/chat/new-example.ts", "status": "??", "sha256": "replace-with-64-lowercase-hex-characters" },
    { "path": "lib/chat/old-example.ts", "status": " D", "sha256": null }
  ]
}
```

Use `Get-FileHash -Algorithm SHA256 -LiteralPath <path>` for selected files; normalize its result to lowercase. Paths are repository-relative, forward-slash and case-sensitive in the plan. The current implementation refuses staged, renamed or conflicted changes anywhere in the workspace. It fails if a selected status or hash changes, a path escapes the repository, a selected path contains a symlink, or the baseline contains symlinks/submodules. Only regular files are copied. It excludes common credential/configuration filenames from both baseline and overlay. A narrow content scan rejects private-key headers and service-account JSON signatures without printing their contents. **This scan does not establish that other files are free of secrets.** Review source and final artifacts separately.

`scripts/draft-bmre-scoped-plan.cjs` can prepare a provisional review inventory based on a pinned, path/hash-only projection of the retained 13:46 candidate and likely BMRE paths. The fixture no longer requires that old manifest under `.tmp`; it preserves the manifest's SHA-256 for provenance. It marks the output `draft-unreviewed`, which the materializer refuses. The prior candidate itself was based on an exclusion list, and the path heuristic does not establish complete dependencies. Review every proposed inclusion and exclusion, then create a separate reviewed plan; never change the review marker without that review.

`node scripts/audit-bmre-draft-imports.cjs <draft>` checks literal local imports from selected changed app, library, feature, Edge, test and script sources against the proposed overlay and HEAD, flagging excluded dirty alternatives and unresolved paths. It also follows reachable test and script helpers and verifies the selected source hashes first. This is a review aid only: it does not inspect dynamic or all baseline-source imports, native dependencies, SQL, generated configuration or runtime behavior, and its resolver is not Metro or Deno. Resolve or explicitly review every finding; zero findings does not approve or freeze the plan.

```powershell
node scripts/prepare-bmre-scoped-candidate.cjs .tmp/bmre-reviewed-plan.json
```

The command writes a new `.tmp/bmre-scoped-*` directory, prints source-tree and manifest SHA-256 values, and never edits the repository files. Record the printed manifest hash independently. A failed attempt may leave a partial temporary directory; it is not a candidate. A source snapshot can become stale as soon as the workspace changes, so run tests and rehearsal using the snapshot itself.

## Check before any staging launcher

Set these values in the launcher process, together with the staging Supabase URL and public key. Do not print or record the key:

```powershell
$env:APP_VARIANT = 'staging'
$env:EXPO_PUBLIC_ENVIRONMENT = 'development'
$env:EXPO_PUBLIC_CONNECT_PRODUCT_ENABLED = 'false'
$env:EXPO_PUBLIC_LIVE_PRODUCT_ENABLED = 'false'
$env:EXPO_PUBLIC_CONNECT_NATIVE_INCOMING = 'false'
$env:EXPO_PUBLIC_ENABLE_INTERNAL_TOOLS = 'false'
$env:EXPO_PUBLIC_STAGING_TEXT_PREFLIGHT_SKIP = 'false'
node scripts/verify-bmre-scoped-candidate.cjs <candidate-directory> <printed-manifest-sha256>
```

Verification rejects a different manifest, changed, missing or added source files, symlinks, invalid candidate location, missing switches, and a backend URL other than `https://xsgzxadwuxuziubglvps.supabase.co`. The text preflight bypass must be explicitly disabled; it does not establish that the staging maintenance contract or worker drain is present. The verifier does not start Metro or validate an installed binary. Runtime entry points must inherit the checked process environment without overriding it; the check alone does not demonstrate that screens, background services, native SDKs or providers are inaccessible. Verify effective Connect/Live closure and provider egress separately on staging.

The snapshot excludes `node_modules`, native/generated artifacts and credentials. Shared installed dependencies, Expo configuration resolved with injected environment, linked workspace packages, native build identity, JavaScript bundle hash and Edge artifacts each need separate provenance. Do not add unrecorded dependency symlinks inside the source after verification. The source-only verifier intentionally fails when any files, including test-support files, are added.

For a separate physical execution copy, `node scripts/bmre-dependency-inventory.cjs <execution-source>` hashes every regular file in the root and listed workspace dependency trees, records which workspace trees exist, and requires the four workspace junctions to resolve to that copy. It reports a file count every 5,000 files and checks its 15-minute limit between entries. Run it again with the printed SHA-256 as the second argument before and after checks to detect changed dependency bytes or links. This is a local drift check, not proof of dependency closure, package provenance, lifecycle execution, isolation from concurrent writers, native compatibility or the source manifest. Node can still resolve a missing module from parent directories outside the copy. The check deliberately rejects unexpected links and does not replace separate source and resolution verification.

## Staging and rollback boundaries

The 26 November read-only staging preflight identified project `xsgzxadwuxuziubglvps` as healthy, with the first twelve Chat migrations through `20261120235124` and the two receipt fixes `20261125183007`/`20261125185553`. The proposed DR1/DR2 and BMRE migrations were absent. Active function metadata reported attachment finalizer v63, guarded send v43, push v30, deletion v41 and consume v39. The inspected v41 deletion source did not contain the local worker-fence or cleanup preparation contract. Recheck the target ledger, actual deployed source, JWT/configuration, privileges, storage behavior and recovery generation before constructing an ordered scoped staging proposal. Version numbers are project-local, and these observations are not a deployment authorization or proof of future state.

Recovering baseline file contents in a new local snapshot is **not** a supported rollback of an installed app or backend. The old client has not been shown safe with newer local reservation records; database migrations and independent Auth/Storage effects also need an explicitly tested forward repair and rollback plan. Keep unqualified reservation, public-read and unread-overlay gates closed until the report's acceptance criteria pass.
