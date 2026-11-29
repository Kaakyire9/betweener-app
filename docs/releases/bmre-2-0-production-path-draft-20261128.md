# BMRE 2.0 production path draft — 28 November 2026

**Status: blocked; not authorized for production.** This is a production-specific dependency and deployment draft. It excludes staging data, users, secrets, the drill bucket, the staging maintenance bootstrap, account deletion, Circle policy work, profile-media routes, Connect and Live implementation.

**28 November immediate-steps checkpoint:** The exact package remains the hard-off [production qualification manifest](bmre-2-0-production-apply-manifest-20261128.json), SHA-256 `094ab6f169207ed66ce6726787b4aad69dc786bdfa71ec6afc87fea2c62fd352`, on committed app base `43095ef48692d91aff5cd35bf5d097d58d977ef5`; the existing dirty BMRE overlay remains separately visible and was not committed or deployed. Full TypeScript and uncached ESLint passed, Chat logic passed **238/238**, message integrity passed **95/95**, mixed-version/finalizer/sender-encrypted view-once checks passed **35/35** plus **3/3** envelope checks, and the manifest verifier passed. The relationship prerequisite passed **95/95** database assertions, **7/7** separate-connection races and **4/4** isolated PostgREST denial cases; one earlier host-contended attempt stopped without a result when its expected advisory lock was not observed, and the isolated rerun supersedes it. A fresh network-disabled production-schema reconstruction passed 193 mapped history migrations, 13 prerequisites, 23 Chat migrations and recovery promotion/hold with receipt `.tmp/bmre-synthetic-history-vCxzJU/receipt.json`, SHA-256 `c319a98f141463bbe57f0641f668e8b80be5fe4433f6280f35b43d8e540c8841`; the disposable database was removed. Sequential synthetic-config Metro from the current committed source returned Android HTTP 200, 40,480,473 JavaScript bytes, SHA-256 `58079430ccbb7638b37e24eecb71b1a845e1c8412f049d4fdbf777e7d0cb24e4`, and iOS HTTP 200, 40,083,935 bytes, SHA-256 `4308265be472b5413947e551261a23e8e78d14c8cfc9f57a82f92954151eada1`; the owned process and listener exited. These are local source and synthetic-platform results, not installed-client, provider-built Edge or device evidence.

The fresh production preflight was read-only. Production remained healthy on PostgreSQL 17.6 with 201 ledger rows through `20261128192959`; none of the 36 proposed SQL units or candidate maintenance/relationship objects was present. Current client traffic still exercises the legacy relationship surface, including aggregate calls to Signal RPCs and direct `matches` writes, so two-device old/new compatibility remains mandatory. Aggregate moderation evidence exists and the four relevant private Storage buckets are unversioned; the selected buckets contained 1,472 catalog objects totaling 2,062,261,328 bytes. No row, verification value, user content or object path was opened. The current six relevant Edge deployments are older incumbent artifacts and contain no candidate maintenance, operation-ledger, recovery-generation or relationship-proof markers. Security advisors still report legacy broad `SECURITY DEFINER` execution and other project-wide findings; those findings are leads, not proof of successful misuse, and no additional containment change was included in this package.

The current staging readback at `2026-11-28 22:08:11.689503+00` remained correctly held at revision 1 with zero active operations, zero uncertain operations, zero unexpired grants, zero candidate migrations and `ready=false`; jobs 12, 13, 15 and 17 remained inactive. This is a pre-boundary check only. The credential-retirement checkpoint keeps the conservative no-reopen boundary at `2026-11-29 11:01:57.102263+00`; a fresh post-boundary drain, deployment, JWT/config, trigger, migration-baseline and worker readback is still required. No hold was released and no hosted mutation occurred.

## Target baseline

Production project: `jbyblhithbqwojhwlenv`.

The hosted ledger read at `2026-11-28 19:47:57.515563+00` contained 201 rows through `20261128192959`: 193 mapped post-baseline migrations plus the seven completed production-containment changes. The checked-in July baseline plus the 193 mapped migrations reconstructs the earlier production shape with synthetic data. The Chat summary-writer containment is replayed because it intersects this package; the other six containment migrations are ledger-pinned and verified from the hosted catalog but are not replayed because their fail-closed guards require exact hosted function definitions. The local Live gate source is mapped to a differently numbered hosted migration, so this remains an effective-schema model rather than proof of byte-identical hosted history. A fresh catalog fingerprint is required immediately before any package approval.

## Forward-only SQL package under qualification

The production reconstruction discovered 13 prerequisites before the remaining 23-file Chat chain:

1. `20260915125000_moderation_evidence_retention_worker.sql`
2. `20260915133000_child_safety_evidence_hold.sql`
3. `20260915134000_child_safety_retention_exclusion.sql`
4. `20261128150528_chat_staging_storage_boundary_production.sql`
5. `20260921120000_chat_image_moderation_receipts.sql`
6. `20260921121000_content_safety_weighted_enforcement.sql`
7. `20260921123000_chat_media_publication_provenance.sql`
8. `20260923220000_chat_expression_media_presentation.sql`
9. `20260924100000_chat_expression_semantic_previews.sql`
10. `20260924230000_giphy_provider_reference_messages.sql`
11. `20260925090000_provider_expression_fast_path.sql`
12. `20260926110000_user_scoped_chat_broadcast.sql`
13. `20261028064220_relationship_acceptance_authority.sql`

The remaining Chat chain runs from `20261119120000_chat_conversation_authority.sql` through `20261126095449_chat_legacy_canonical_delivery_bridge.sql`. It omits `20261126080022_chat_summary_writer_execution.sql`: applied production containment `20261128181533` already provides that client-role revocation with stronger definition and ACL guards. Reapplying the weaker unit is unnecessary. The exact paths, hashes, byte counts, Edge graphs and hard-off authorization state are pinned in [the production qualification manifest](bmre-2-0-production-apply-manifest-20261128.json).

Dependency rationale:

- The production-only Storage migration creates only the private staged-attachment bucket and owner-scoped immutable policies. It deliberately excludes the profile-media trigger bundled with the older staging migration.
- Moderation receipts, publication provenance and recovery are required for exact-byte media finalization and retry.
- The expression migrations provide the existing production-app GIPHY/provider and v4 finalizer contracts that DR2 fences explicitly.
- User-scoped broadcast is the Chat Realtime emission boundary expected by DR2.
- Relationship acceptance authority is required before Chat publication hardening can revoke direct `matches` writes and rely on durable consent proof.
- Child-safety and moderation-retention migrations are required by DR2A's Chat evidence and interrupted-worker containment.

The last two groups affect shared relationship and moderation surfaces. They require independent caller, existing-row, admin and worker qualification before this package can be called Chat-only in operational impact.

The source-level mixed-version blocker has been narrowed and locally bridged without restoring broad `matches` writes. Both EAS-recorded 1.1.1 sources call the authoritative Intent decision RPC before their follow-up match lookup, so a successful modern server decision makes the direct-write branch a no-op. Their Signal path instead changes a sender-owned row from `sent` or `seen` to `responded` and then looks up or creates a match. The revised relationship prerequisite recognizes only that exact authenticated receiver transition for a post-migration Signal whose sender decision was captured independently, creates the same two-party proof as `rpc_accept_profile_signal`, and leaves direct `matches` writes revoked. Historical Signal rows without trustworthy sender evidence remain denied. If an authoritative pair operation already holds the pair lock, the bridge raises retryable SQLSTATE `40001` rather than waiting with the Signal row locked.

A production aggregate/catalog readback at `2026-11-28 20:44:25.897777+00` found 34 Signal rows, three responded and zero active unexpired `sent`/`seen` rows. It opened no individual Signal or relationship row. This removes a current historical-pending-data migration requirement at that checkpoint, but exact installed binaries, OTA state and two-device behavior still must qualify the bridge before production use.

A production metadata readback at `2026-11-28 20:36:55.990916+00` confirmed the legacy state is still live: `authenticated` has select/insert/update/delete on `public.matches`, participant insert/update policies remain, and the relationship decision, proof, revocation and guard objects are absent. Moderation events exist, while the candidate retention-claim and Chat terminal-decision tables are absent. No relationship or moderation row was opened or counted. This confirms drift and compatibility risk; it does not establish misuse.

## Exact Edge source graphs

Only these nine routes are in the proposed production path. Profile routes from the staging cutover are excluded.

| Route | Source-graph SHA-256 | Verify JWT |
| --- | --- | --- |
| `private-message-guard-send` | `e825fc67f96a611ab4f13344de59dffd11f73e7d01862a9814b777166f5c9d9a` | On |
| `chat-attachment-finalize` | `1b6891ae47300f4e6bbde0c27040ab8e60a7d1502188055012ae00e8ad9107d7` | On |
| `chat-attachment-consume` | `3846ae106e81c8bdbeda108399742bae30aaab31851912e4bc5c4efab09039e6` | On |
| `push-notifications` | `1862ebc892b2ee2d37ce4b24c551cbf57c8b6ae87b3a8c99fda85953c4514d00` | Off |
| `chat-attachment-retention` | `accb20ed8b83f856c3c36f30a3656ac228f9ad814085c61f6135cfbfc99c9b2d` | Off |
| `mark_viewonce_viewed` | `a76813aa61622637cc3b781cba1b55228636784aee9eaa532af8698b14c3d1fa` | On |
| `get_signed_viewonce_url` | `778d82dfa613144ba38cea6155b25a0a7d25c0d265f453a80e2718547ec278ba` | On |
| `moderation-evidence-retention` | `a9688126d40caafbb90bd193a6b2ed1ead7bfd4999bfbae452677ee124e68f3b` | Off |
| `content-moderation-evidence` | `6cbae3369dd0391be2d95afff84df80aad3720d579fbf308c382647be8cd361a` | On |

These identify checked-in source graphs under `supabase/config.toml` SHA-256 `56940082519d52e9b11e2edfa040f657eb9c1cc5fa96d5d8d74fe49999463213`, not provider-built runtime bytes. The retention route intentionally remains gateway-JWT-off because it authenticates scheduled requests with `x-cron-secret`; switching it on would break database-scheduler calls. Production currently has older send v10, finalizer v35, consume v21, retention v21, push v76 and content-moderation v10 deployments. None contains the BMRE maintenance/recovery markers, and production lacks both view-once routes and moderation-retention. No production Cron job currently schedules either retention route, so deploying source alone must not be represented as activating retention.

Making the retention JWT mode explicit changes the shared config hash and therefore every source-graph identity that includes it. Earlier staging source-graph receipts do not attest this config revision. Staging remains held and must be re-pinned independently; production qualification does not inherit or reopen that cutover.

## Proposed deployment order

1. Re-read production ledger, exact routine definitions/ACLs, Storage policies, Cron and current Edge source/JWT metadata; stop on drift.
2. Capture catalog-only rollback evidence and verify database/Storage recovery appropriate to the migrations that touch Storage and moderation state.
3. Apply each reviewed prerequisite and Chat migration as its own forward transaction with an immediate catalog/compatibility check. Do not use broad `db push`.
4. Deploy the exact nine Edge graphs one at a time with the JWT settings above; read back version, provider digest/source and JWT after each deployment.
5. Exercise supported old-client and exact-candidate text, receipt, private unread, retry, ordinary media, encrypted view-once and interrupted-rollout cases using disposable accounts/data.
6. Enable no client feature gate until the corresponding database, mixed-version and device checks pass. Keep account deletion and unrelated workers unchanged.

## Current verdict and blockers

- The corrected synthetic production reconstruction applies the 193-migration mapped baseline, replays the production Chat-summary containment, applies all 13 dependencies including the revised relationship bridge and the remaining 23 Chat migrations, and passes normal/fenced privacy plus recovery-promotion/hold assertions. Receipt `.tmp/bmre-synthetic-history-b5reJz/receipt.json` has SHA-256 `c319a98f141463bbe57f0641f668e8b80be5fe4433f6280f35b43d8e540c8841`, records 244 unchanged inputs, network isolation and container removal, and has `outcome=pass`. The six non-Chat containment migrations remain hosted-catalog evidence rather than synthetic replays. Other limits remain synthetic provider stand-ins, a mapped rather than byte-identical hosted history and no deployed Edge/device execution.
- The production manifest verifier passed with 13 dependencies, 23 remaining Chat migrations and nine Edge graphs under hard-off hosted and production authorization. The current workspace passed Chat logic **238/238**, message integrity **95/95**, a focused mixed-version receipt, old-client source, finalizer and sender-encrypted view-once group **35/35**, the separate view-once envelope suite **3/3**, uncached ESLint and the full TypeScript check. These are local source/synthetic-platform results, not installed-client, provider-built or device evidence.
- Available installed-client provenance currently stops at the EAS-recorded iOS source commit `c1d9c79d68eb25db2870bbc52e8b76d13619d577` and Android source commit `b2955749a444628752198417051b6bd2cfae6d73`, exercised by the old-client source tests above. Exact downloaded store binaries, OTA bundle identity, provider-built Edge readback and two-phone qualification remain open.
- The two recorded 1.1.1 sources passed **12/12** source-contract checks, including the exact Intent-before-match and Signal-response-before-match ordering. The revised relationship migration passed **95/95** disposable database assertions, **7/7** separate-connection races including a contended legacy transition that failed closed and then passed on retry, and **4/4** isolated loopback PostgREST denial cases. The disposable database and REST container were removed, and the shared app database was unchanged. Exact installed binaries, OTA state and devices remain unqualified.
- The retained archived compatibility harness is time-sensitive and now fails its pre-chain authority check because a historical terminal decision has aged from `TERMINALLY_REJECTED` to `MISSING`. Its disposable fixture stopped and the archive remained intact. A fresh current-timestamp, network-disabled authorization rehearsal passed API preservation **22/22**, canonical receipts **47/47**, media publication **57/57**, mutation feed **35/35**, integrated foundation **49/49**, terminal outcomes **15/15**, terminal-decision retention **33/33** and the four concurrency groups. This rules out a current SQL-contract regression in those cases, but does not repair the archive harness or provide installed-client approval.
- Relationship-authority and existing moderation-row effects need bounded production-catalog assessment before package approval.
- Storage migrations need an operation-specific recovery decision; database PITR does not restore Storage object bytes.
- A fresh staging readback at `2026-11-28 20:23:58.091913+00` found maintenance held at revision 1, zero active operations, zero uncertain operations, zero unexpired grants and `ready=false`; jobs 12, 13, 15 and 17 remained inactive and all 12 staging candidate migrations remained absent. The database legacy-ingress time is not permission to reopen: the later credential-retirement checkpoint keeps the conservative no-reopen boundary at `2026-11-29 11:01:57.102263+00`, followed by the required fresh drain and deployment checks.

**Release verdict: NO-GO for the Chat production package.** Continue local and disposable qualification; request a separate production authorization only after these blockers are closed.
