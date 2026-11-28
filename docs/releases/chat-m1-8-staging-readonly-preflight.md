# Betweener Chat M1.8 staging read-only preflight

Nyansapa Ltd · 19 November 2026 · One-time metadata inspection

**Staging preflight verdict — CONDITIONAL PASS.** The target and inherited Chat baseline are coherent. All eight candidate migrations are absent. The catalog confirms that the candidate receipt, mutation and terminal publication authorities are also absent. Active worker routing and bucket metadata were inspected. Backup and recovery evidence, hosted Auth isolation, native push credentials and candidate Edge bundle parity still need verification.

**Deployment planning may proceed for the scoped candidate. Staging deployment remains blocked.** Use current ledger and catalog evidence to prepare the exact migration and artifact set. Clear the remaining gates and obtain separate authorization for any hosted write.

## A. Authorized scope and project identity

- The Product Owner explicitly approved one metadata-only, read-only inspection of `xsgzxadwuxuziubglvps` within the M1.8 scope. The report and evidence are local. Hosted scope was limited to project and API URL identity, Edge listing metadata, the migration ledger and the allowlisted catalog and configuration projections recorded below.
- Local `supabase/.temp/project-ref` was `xsgzxadwuxuziubglvps`. No CLI login, remote CLI invocation or relink was used. The active connection was the explicit project-pinned Supabase connector. It returned ID and ref `xsgzxadwuxuziubglvps`, name `betweener-staging`, region `eu-north-1`, status `ACTIVE_HEALTHY` and API URL `https://xsgzxadwuxuziubglvps.supabase.co` before catalog access. Every hosted request used the same explicit target. No request targeted production `jbyblhithbqwojhwlenv`.
- The SQL probe returned database `postgres`, catalog role `postgres`, PostgreSQL `17.6`, transaction read-only `on`, inspection isolation `repeatable read`, and default isolation `read committed`. Each SQL inspection opened `REPEATABLE READ READ ONLY`, used transaction-local limits of 10 s for statements and 2 s for locks, and ended in `ROLLBACK`. The catalog role has broad metadata visibility. Effective application privileges were observed through catalog predicates. No application identity was impersonated.
- Local staging app identity is `com.aduboffour.betweener.staging`, scheme `betweenerstaging`, site `https://staging.getbetweener.com`, Expo project `7f38a835-2da7-419b-a20b-e1a12e021547`, EAS profile and channel `staging`, and environment `preview`. This is the expected source configuration. Exact installed staging artifacts and hosted Auth provider settings remain **NOT VERIFIED**. [Local app identity](../../app.config.js#L48) · [Stage build profile](../../eas.json#L54) · [Hosted execution evidence](../../.tmp/chat-m1-8-staging-readonly-preflight/hosted-execution-receipt.json)

## B. Frozen candidate reference

Branch `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`. Before creating this report, Git recorded 146 modified or untracked status entries and zero staged entries. All 2,887 M1.7 candidate paths, 238 earlier protected artifacts, and the M1.7 report matched their frozen hashes. No unexpected candidate path was found. M1.7 manifest SHA-256 is `4ac9553e7704d493dc828bfddf94bb9ab8c7312fc34dc0f4f5858761e01f14b2`. The manifest includes source entrypoint and candidate migration hashes. HEAD alone cannot reproduce the accepted working tree. [M1.7 acceptance](chat-m1-7-foundation-acceptance.md) · [Frozen candidate manifest](../../.tmp/chat-m1-7-foundation-acceptance/candidate-baseline.json) · [Current local comparison](../../.tmp/chat-m1-8-staging-readonly-preflight/local-comparison.json)

## C. Staging migration ledger and dependencies

The successful identifier-only read returned 291 entries, all numeric. The earlier ledger attempt did not produce a usable guard/result proof. It is retained in the receipt and was not used for comparison. Ledger identifiers establish application history and do not establish byte parity of the previously applied SQL.

| Dependency group | Current status |
| --- | --- |
| 13 inherited Chat trust, attachment publication, moderation, view-once, message-edit, provenance, rate-limit and provider migrations | **13/13 present.** The ordered IDs in the readback are `20260719213000`, `20260731160000`, `20260803120000`, `20260804120000`, `20260904113000`, `20260904130000`, `20260906103000`, `20260915131000`, `20260919120000`, `20260921120000`, `20260921123000`, `20260922100000` and `20260924230000`. |
| Relationship acceptance authority | **Present** at `20261028064220`. Catalog proof is in section D. |
| Push event and staging provenance | **7/7 present.** `20260914123000`, `20260914124000`, `20260914125000`, `20260914126000`, `20260914127000`, `20261006150000`, `20261006170000`. |
| Moderation evidence retention and Realtime | **4/4 present.** `20260906105000`, `20260915125000`, `20260915130000`, `20260926110000`. Active settings are separate readbacks. |
| M1.7 release migrations | **0/8 present.** All eight are outstanding in the precise order below. |

| Apply order for a separately authorized change | Missing staging migration | Required result |
| --- | --- | --- |
| 1 | `20261119120000_chat_conversation_authority.sql` | Scoped conversation summary and legacy receipt privileges |
| 2 | `20261119121000_chat_attachment_authority.sql` | Participant-scoped Storage, exact attachments and qualified consume |
| 3 | `20261119122000_chat_relationship_authority.sql` | Publication-time mutual consent and block checks |
| 4 | `20261119123000_chat_message_write_authority.sql` | Structural client write limits and trusted mutation paths |
| 5 | `20261119124000_chat_canonical_receipts.sql` | Recipient receipt columns, dedicated writer and acknowledgement RPC |
| 6 | `20261119125000_chat_media_publication_recovery.sql` | Immutable approved bytes, replay and guarded cleanup |
| 7 | `20261119126000_chat_mutation_feed.sql` | Private feed, exact cursor/commit semantics and private seen/unread |
| 8 | `20261119130000_chat_media_terminal_outcome_authority.sql` | Shared sender/client publication lock and paired denial/publication guards |

**Ledger drift outside this release set.** Stage-only ID `20261027103846` remains. The five other source-only IDs are `20261023164001`, `20261023170552`, `20261023192724`, `20261027102730` and `20261105002952`. They belong to Adaptive Stage, Live or Connect source files. The stage-only ID and the Live local-only ID were noted in the older parity review. No candidate-ID collision was observed. Keep those six IDs outside the Chat change set. A blanket linked database push or a history repair is unsuitable for this rollout. [Ledger evidence and group comparison](../../.tmp/chat-m1-8-staging-readonly-preflight/hosted-execution-receipt.json) · [Exact ID diff](../../.tmp/chat-m1-8-staging-readonly-preflight/local-comparison.json) · [Retained drift evidence](../betweener-connect/45-connect-v1-staging-read-only-parity-results.md)

## D. Roles, grants, RLS and current authority

| Boundary | Hosted metadata observed | Candidate difference or remaining proof |
| --- | --- | --- |
| Roles and migration capabilities | `anon`, `authenticated`, `authenticator`, `service_role`, `postgres` and `supabase_admin` exist. `chat_receipt_writer` is absent. `postgres` has role creation and public schema CREATE privileges. The scoped role settings showed no isolation override. | Confirm the separately approved migration operator's effective grants and transfer ability before migration 5. Inspect the dedicated receipt writer and verify post-migration application behavior with separately authorized synthetic actors. The connector role is not a production rollout grant. |
| Relationship acceptance and blocks | `private.relationship_acceptance_proofs` exists with RLS. `relationship_acceptance_guard` is enabled, and `authenticated` has neither table-level nor column-level `matches` INSERT/UPDATE. Authenticated profile-signal and intent decision RPCs exist. `public.blocks` has RLS and four observed policies for own block data and the blocked participant. | This establishes catalog prerequisites, not an executed authorization test. Current `can_users_chat` exists, and the candidate Chat publication gates are still absent. Qualify changed consent, revocation and bilateral blocking only in the synthetic write phase. |
| Messages and legacy receipts | RLS is enabled on `messages`, summaries, hides, reactions and edits. `authenticated` currently has table-level INSERT and UPDATE on `messages`, and observed UPDATE includes `sender_id`, `receiver_id`, `client_message_id`, `message_type`, `storage_path` and legacy receipt columns at the grant level. Three legacy read RPCs still report effective `anon` EXECUTE. | These are pre-candidate privilege shapes. RLS and function checks affect runtime access. No row visibility or anonymous execution was tested. Apply the scoped conversation and message-write migrations before the canonical receipt rollout. |
| Canonical receipts | `recipient_delivered_at`, `recipient_read_at`, `rpc_ack_chat_receipts`, the receipt preference table and `chat_receipt_writer` were absent from their metadata checks. | Migration 5 and the matching client/receipt-safe worker are required. Existing legacy values and push delivery cannot stand in for recipient proof. |
| Moderated write and attachments | Service-only grants were observed for guarded send/edit, moderation evidence writing, provider expression, image provenance registration, rate limiting, v3/v4 photo publication, finalization claim and cancellation. Attachment tables and receipt tables had RLS and no direct `anon`/`authenticated` SELECT in the checked grant matrix. The two retained canonical attachment/state triggers were enabled. | New consent, Storage, cleanup and publication ordering guards are outstanding. Exact stage SQL/body and service routing acceptance still requires synthetic verification after an authorized change. |
| Mutations and terminal outcomes | No private mutation feed or private seen relation, candidate mutation RPCs, or paired terminal denial/publication triggers were found. Moderation events, finalization keys and view-once receipts already have the selected owner, recipient, stable identity, decision and publication columns. | Apply migrations 7 and 8, and deploy the compatible status-only Edge route after the DB guards. Existing tables are prerequisites and cannot establish authoritative restart recovery or lock ordering on stage. |

The inspection returned 27 scoped policy names, modes, role scopes and expression digests, plus the selected `public.blocks` policies. Digests preserve inspection provenance without exposing policy or function bodies. The broad table ACLs and legacy EXECUTE metadata are migration deltas. They do not assert a tested data leak. [Catalog, grants, policies and trigger readbacks](../../.tmp/chat-m1-8-staging-readonly-preflight/hosted-execution-receipt.json)

## E. Storage, media and Realtime

| Stage bucket | Privacy | Limit and metadata |
| --- | --- | --- |
| `chat-media` | Private | 104,857,600 bytes. No MIME array in the returned bucket metadata. |
| `voice-messages` | Private | 26,214,400 bytes. No MIME array in the returned bucket metadata. |
| `view-once-moderation` | Private | 15,728,624 bytes. JPEG, JPG, PNG, WebP and GIF. |
| `chat-attachment-staging-v1-2` | Private | 94,371,840 bytes. No MIME array in the returned bucket metadata. |

Storage RLS is enabled. Ten in-scope policies were observed, including authenticated Chat participant read/upload, update of unfinalized media, sender staging controls and own view-once moderation operations. Older `can_access_chat_storage_object` exists. Candidate `can_stage_chat_storage_object` was absent. The M1.4 and M1.6D base storage, exact media IDs and provenance dependencies exist. Hardened publication policy, cleanup guard, view-once claims and terminal behavior remain candidate deployment gates. A private bucket flag and grant metadata do not verify signed URL, TUS, actual consent enforcement or content handling. No media object keys or bytes were read.

`supabase_realtime` publishes `public.messages` and `public.message_reactions` with full replica identity. `realtime.messages` has a scoped authenticated policy named `members receive own chat broadcasts`. The candidate private feed is absent. Actual client subscriptions, private topic routing, lifecycle reconnect and mutation visibility remain **NOT VERIFIED**. [Storage and Realtime evidence](../../.tmp/chat-m1-8-staging-readonly-preflight/hosted-execution-receipt.json)

## F. Edge Function compatibility matrix

All six returned deployment entries are `ACTIVE`. The listing supplied metadata, with no comparable candidate bundle checksum. The current stage deployments predate the frozen candidate. Their exact bundle equivalence and effective runtime flags remain **NOT VERIFIED**. Prior archived production v35 incompatibility is not evidence about the contents of staging v62.

| Function | Current staging version, gateway JWT and last update UTC | Qualification decision |
| --- | --- | --- |
| `private-message-guard-send` | v42, on, 30 Sep 2026 19:38:50 | Expected service RPCs exist. Require verified bundle provenance and qualify terminal consent and approved write paths after DB changes. |
| `chat-attachment-finalize` | v62, on, 30 Sep 2026 19:36:44 | **BLOCKED for full candidate use.** Exact `1.2.0` photo preflight and `get_publication_outcome` parity are unverified. Terminal SQL authority is absent. Approve the compatible artifact only after the eight-migration chain and media gates. |
| `chat-attachment-consume` | v38, on, 30 Sep 2026 19:36:39 | Existing view-once claim signature present. Qualify the candidate consume wrapper and exact participant binding after attachment authority. |
| `push-notifications` | v29, off, 1 Nov 2026 11:11:38 | Matches historical use of custom event signing at the gateway boundary. Exact HMAC verification, stage transport, runtime mode and receipt-safe code require proven artifact metadata or later qualification. JWT off alone establishes neither authorization nor readiness. |
| `chat-attachment-retention` | v38, on, 30 Sep 2026 18:18:04 | Worker exists. Exact code parity unverified. No configuration row or matching cron wrapper schedule was observed. Keep activation a separate decision after approved cleanup and terminal retention checks. |
| `moderation-evidence-retention` | v38, off, 30 Sep 2026 18:19:33 | A stage-bound configuration and active schedule exist. Candidate code digest and effective evidence retention still need qualification. |

The checkout's exact proposed artifacts are recorded in the M1.7 manifest. Approval should name the compatible bundle digest or artifact provenance for each in-scope deployment. No hosted source bundle, logs, secret settings or private media were fetched. [Observed deployment metadata](../../.tmp/chat-m1-8-staging-readonly-preflight/hosted-execution-receipt.json) · [Candidate versions and hashes](chat-m1-7-foundation-acceptance.md#frozen-candidate-and-version-inventory)

## G. Push and worker isolation

- **VERIFIED in configuration metadata.** `private.push_application_config` returned the exact stage tuple `staging`, `com.aduboffour.betweener.staging`, `7f38a835-2da7-419b-a20b-e1a12e021547`. `upsert_push_token_v2` exists with authenticated EXECUTE, and `rpc_service_resolve_push_destinations_v1` is service-only. The older five-argument `upsert_push_token` signature remains present with no effective EXECUTE for the three checked API roles. This supports the stage v2 contract and keeps the old-client compatibility gate separate.
- **VERIFIED in configuration metadata.** The private push webhook setting exactly equals the expected staging function endpoint. Current signing-key ID and reference are present. A previous key ID was absent in the selected row. Neither key values, the Vault nor device token rows were read. Both push cron jobs use in-database wrappers. Their returned metadata had no literal production target and is paired with the exact stage webhook setting. This establishes configured routing, with actual transport and delivery **NOT VERIFIED**.
- **NOT VERIFIED.** Current hosted Auth callback/provider settings, EAS build binding, real APNs/FCM/Expo credential provenance, effective `PUSH_DELIVERY_MODE`, delivery and badge convergence. Obtain owner-redacted attestations and check exact signed artifacts before any separately authorized synthetic push. [Expected stage Auth settings](../STAGING_RELEASE_SETUP.md) · [Push and worker readbacks](../../.tmp/chat-m1-8-staging-readonly-preflight/hosted-execution-receipt.json)

| Worker schedule | Current observation |
| --- | --- |
| `push-notification-event-dispatch` | Active `* * * * *`, database dispatch wrapper |
| `push-notification-event-retention` | Active `17 3 * * *`, database prune wrapper |
| `moderation-evidence-retention` | Active `17 3 * * *`, matching enabled config at the exact staging endpoint |
| `chat-attachment-retention` | No row under the expected name or matching the scoped invocation wrapper. Configuration table exists with no singleton row returned. No claim about manual invocation. |

M1.6D terminal lookup expects qualifying server decision evidence for seven days from creation. The local moderation worker uses a 30-day evidence redaction window. The deployed worker's exact behavior and sustained stage decision retention remain **NOT VERIFIED** from version and schedule metadata. Confirm them before depending on authoritative restart recovery. Expired or missing evidence remains a status-only unknown operation in the locally verified client. [M1.7 retention contract](chat-m1-7-foundation-acceptance.md#terminal-authority-concurrency-and-recovery-window)

## H. Backup, recovery and monitoring readiness

| Capability | Result and prerequisite |
| --- | --- |
| Backup availability, PITR, recovery point and retention | **NOT VERIFIED.** Project health is available. No permitted metadata interface established backup coverage, age, restoration authority or retention. Obtain owner-redacted stage backup/PITR evidence and explicit RPO, RTO, window and recovery owner before requesting apply approval. |
| Restore readiness | **NOT VERIFIED.** Require a stage-only restore plan and approved synthetic drill or separately reviewed privacy scope for backup material. Verify separate treatment for object storage and current worker queues. |
| Pause controls | **PARTIALLY VERIFIED.** `disable_moderation_evidence_retention_worker()` exists with service-only execution, and the staged job and enabled config are known. Local candidate supports the media publication gate and a push delivery mode. Operational control effectiveness, target approvals and exact bundle settings remain **NOT VERIFIED**. No control was invoked. |
| Forward recovery and rollback | **PLAN PREPARED.** Freeze candidate traffic and pause affected stage-only jobs through approved controls if a gate fails. Maintain participant, write and terminal publication guards. Prefer scoped forward repair or a separately verified compatible artifact. Historical accepted messages, view-once consumption and deleted bytes cannot be restored by an Edge rollback. Preserve authorized pending operations and evidence. |
| Monitoring and alerts | **NOT VERIFIED.** No authorized non-sensitive readback established active alert routes, owners or stop criteria. Confirm alerts for duplicate publication, terminal replay, unauthorized routing, cursor lag, false receipts, signing/provenance and retention failures. Observe only redacted counters or synthetic data after separate approval. |

## I and J. Exact blockers and next proposed actions

1. Reconcile the eight missing candidate IDs in the confirmed order against the verified stage baseline. Preserve the six unrelated ledger differences. Confirm exact database operator privileges and owner-transfer procedure. Separate approval is required for application or any change.
2. Before seeking any staging write, obtain redacted backup/PITR and restore evidence, Auth/redirect and push credential provenance, stage monitoring and stop ownership, effective worker controls, and the frozen or replacement Edge deployment artifacts. Verify the selected decision record retention of at least seven days. App installation and runtime binding remain unverified.
3. Prepare a backend-first scoped change proposal. Apply the eight migrations as approved, read back each bounded group, then deploy compatible guarded send, finalizer and consume artifacts. Keep push and retention activation separate. Qualify outcome lookup, lock and replay behavior, authorization, Storage and receipts with separately approved synthetic accounts and signed devices. No v35 or legacy push compatibility is inferred from this preflight.

The next proposed action is a **local, target-specific deployment plan and Product Owner review of the redacted missing readiness evidence**. Deployment, backup creation or restoration, worker changes, build, smoke and device qualification require separate approvals. No stage data, schedules, grants, deployments or settings changed during M1.8.

## K. Read-only execution receipt

Each row refers to one hosted operation against `xsgzxadwuxuziubglvps`. Times are UTC on 19 November 2026. The attached receipt contains the exact SQL and sanitized response metadata for every operation.

| ID | UTC | Hosted operation | Result |
| --- | --- | --- | --- |
| H01 | 23:19:36.937 | Project identity lookup | Stage ref, name, region and health match |
| H02 | 23:20:04.000 | Project API URL lookup | Exact stage URL matches |
| H03 | 23:20:40.994 | Non-mutating session/catalog role probe | Read-only proof returned |
| H04 | 23:21:44.355 | Migration identifiers and names in read-only transaction | Return proof unavailable. No result relied on. |
| H05 | 23:21:44.356 | Edge function metadata listing, projected to six approved functions | Six active version records |
| H06 | 23:22:12.548 | Compact migration identifier retry in read-only transaction | 291/291 numeric identifiers with read-only proof |
| H07 | 23:23:38.293 | Scoped roles, tables, RLS and column grant metadata | Read back |
| H08 | 23:23:38.294 | Scoped function signatures, owners, definer mode and EXECUTE grants | Read back |
| H09 | 23:23:38.294 | Bucket metadata, Realtime publication and replica identity | Read back |
| H10 | 23:25:09.680 | RLS policy/digest and trigger metadata, scoped supporting relations | Read back |
| H11 | 23:25:09.680 | Stage push config booleans and allowlisted cron schedule metadata | Read back |
| H12 | 23:27:08.447 | Retention configuration booleans and wrapper schedule metadata | Read back |
| H13 | 23:27:08.447 | Block table/policies, role capabilities and isolation metadata | Read back |
| H14 | 23:28:18.287 | Supplemental outcome dependency, retention and provider RPC metadata | Read back |

The receipt retains the unsuccessful H04 result without guessing why its return proof was unavailable. H06 completed the ledger comparison within the same approved session. All authoritative catalog results showed read-only `on`. No private conversation rows, media objects, credential values, token rows, raw cron commands or Vault records were inspected. No hosted catalog calls followed H14. [Full execution receipt](../../.tmp/chat-m1-8-staging-readonly-preflight/hosted-execution-receipt.json)
