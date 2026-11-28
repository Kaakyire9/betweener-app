# Betweener Chat DR-4B staging recovery evidence

**21 November 2026 UTC** · Nyansapa Ltd · Existing Betweener Staging `xsgzxadwuxuziubglvps`, `eu-north-1` · One-time metadata inspection · US$0 incremental provider spend

| Decision | Verdict | Basis |
| --- | --- | --- |
| Backup evidence | **CONDITIONAL** | The owner’s retained dashboard evidence confirms a completed physical backup on 20 November. Current point eligibility, expiry and restore coverage remain open. |
| First-boot containment | **BLOCKED** | No supported procedure was established that fences both ingress and egress before an existing-project restore can execute work and keeps those fences in force through the rewind. |
| Storage recovery | **NOT VERIFIED** | Physical database backups include object metadata. A paired, recoverable backup of the private object bytes has not been demonstrated. |
| Overall hosted recovery readiness | **BLOCKED** | Current backup eligibility, database lineage, first-boot containment and paired object recovery all remain open. General reopening remains blocked. |

DR-3’s application-owned offline certification remains **LOCAL PASS**. Baseline verification on `feature/betweener-live` at `efc49b4d058de10e49955975fb8dfa9b871858a3` matched all 2,959 baseline paths, the 18 ordered Chat migration hashes, the inherited prerequisite, all 859 retained evidence files and both DR-3 archives. The working tree already had 232 status entries. DR-4B did not rerun the architecture audits or synthetic recovery tests and made no product changes. [Baseline hash receipt](../../.tmp/chat-dr4b/baseline.json) · [DR-3 certification](chat-dr3-integrated-recovery-certification.md) · [DR-4A allowlist](chat-dr4a-operational-recovery-readiness.md#g-exact-dr-4b-authorization-package)

## A. Current backup eligibility

| Evidence item | Finding |
| --- | --- |
| Latest retained completed point | **20 November 2026, 23:25:00 UTC.** The Product Owner’s screenshot showed a physical backup marked **COMPLETED** under **Restore to new project**, with earlier completed points still listed. The backup ID was absent from the retained evidence. |
| Backup retention and expiry | **NOT VERIFIED.** Package B recorded seven visible daily points for 13–19 November. That window and the later screenshot do not establish point-specific expiry, current retention policy, or whether the point remains usable at an approved recovery cutoff. |
| Current restore eligibility | **NOT FULLY VERIFIED.** The backup list attempt returned no valid metadata and browser access was unavailable. The earlier new-project affordance is evidence for the historical dashboard state. An existing-project restore of this exact point still needs current eligibility evidence. |
| PITR | The retained owner evidence reports PITR disabled. The current flag was not independently read. No paid feature is required or recommended to resolve this evidence gap. |
| Hosted restoration | **NOT VERIFIED.** No restore was initiated. DR-3 exercised logical restoration into a fresh local PostgreSQL cluster, which establishes separate application-owned evidence. |

[M1.13A owner evidence](chat-m1-13a-evidence-reconciliation.md#backup-eligibility-and-recovery-coverage) · [Package B backup evidence](chat-package-b-recovery-evidence-addendum.md#recovery-evidence-matrix) · [Supabase backup listing](https://supabase.com/docs/reference/api/v1-list-all-backups) · [Supabase database backups](https://supabase.com/docs/guides/platform/backups)

The retained point reaches 24 hours of age at **21 November 2026, 23:25:00 UTC**. DR-4A proposes a completed, eligible point at most 24 hours old at the change cutoff, a 26-hour incident database-loss threshold for synthetic staging, and a four-hour RTO. Those thresholds still require owner approval. One observed backup interval was 24 hours and four seconds. Validate the actual available point against the intended cutoff and measure recovery before relying on the RTO. [DR-4A recovery objectives](chat-dr4a-operational-recovery-readiness.md#a-backup-and-rporto-decision-package) · [Observed cadence](chat-package-b-recovery-evidence-addendum.md#recovery-point-objective-and-storage)

## B. Database lineage

The control plane returned the exact project ID and ref, name `betweener-staging`, region `eu-north-1`, status `ACTIVE_HEALTHY`, project creation time `2026-09-15T10:46:21.70369Z` and PostgreSQL version `17.6.1.166`. A separate branch read returned zero development branches and no main row. The prior owner dashboard shows the `main` label. The branch response covers the view available at inspection time and carries no branch history. [DR4B-01 and DR4B-02](../../.tmp/chat-dr4b/hosted-execution-receipt.json) · [Supabase branch metadata](https://supabase.com/docs/reference/api/v1-get-a-branch)

**Uninterrupted database lineage is NOT VERIFIED.** The retained M1.13 ledger matches its capture point. Neither ledger equality nor project creation time attests whether the database was restored, rewound, replaced, imported or reseeded. A same-project physical rewind can leave project identity intact. No 24-hour log-history request was repeated. The minimum useful lineage evidence is a dated, redacted owner or provider record covering restore/PITR/rewind, branch or database replacement and logical import/reseed for this target over the relevant period, with any gaps stated. [M1.13 receipt](chat-m1-13-staging-continuity-preflight.md#i-read-only-execution-receipt-and-proposed-allowlist) · [M1.13A lineage reconciliation](chat-m1-13a-evidence-reconciliation.md#database-lineage) · [Supabase platform audit logs](https://supabase.com/docs/guides/security/platform-audit-logs)

## C. First-boot containment

Supabase documents database downtime for same-project restoration. This evidence does not establish that Supabase can hold restored cron, `pg_net`, triggers, webhooks or other restored callers before their first opportunity to execute. Supabase separately documents copied cron jobs starting during setup of a restored project or branch, before post-copy disabling can take effect. That warning establishes a risk for copied environments. Same-project first-boot ordering remains unverified. A database allowlist also leaves other service surfaces to be controlled separately. [Database restore behavior](https://supabase.com/docs/guides/platform/backups) · [Supabase cron guidance](https://supabase.com/kb/troubleshooting/how-to-stop-pg_cron-jobs-from-running-on-a-restored-project-or-branch) · [Network restriction scope](https://supabase.com/docs/guides/platform/network-restrictions#limitations)

| Required before the first restored activity | Evidence and decision |
| --- | --- |
| Ingress held independently of the restored database | Provider-supported controls must restrict Auth and callbacks, REST/GraphQL, Edge, Storage/S3/origin/CDN, Realtime and privileged identities to operator-only access. The existing-stage controls and their ordering across rewind are unverified. |
| Egress blocked or independently isolated | Require controls outside restored state for cron, `pg_net`, webhooks, push, moderation, retention, external callers and queued or in-flight work. Retained evidence identifies job names and earlier enabled states, which establish candidates for containment. The job state in the selected backup and survival of any pause across rewind are unknown. |
| Controlled release of each boundary | Require dated before-and-after evidence, queue dispositions, stale identity and socket handling, and a stop owner. Keep Chat held whenever a boundary or recovery validation is missing. A pre-restore pause in a database table alone may itself be rewound. |

[DR-4A first-boot runbook](chat-dr4a-operational-recovery-readiness.md#c-first-boot-isolation-runbook) · [Retained staging worker metadata](chat-m1-13-staging-continuity-preflight.md#d-edge-artifacts-and-workers)

Hosted restore remains blocked. Reuse the completed DR-3 offline rehearsal for application evidence. If separately authorized, a narrowly scoped, synthetic exercise against the existing staging environment can qualify individual managed boundaries without a restore. Such an exercise cannot establish first-boot ordering during a rewind. [DR-3 integrated restore evidence](chat-dr3-integrated-recovery-certification.md)

## D. Storage recovery coverage

Retained M1.8 metadata identifies private `chat-media` and `voice-messages` buckets. The owner's backup evidence and Supabase documentation confirm that a database restore can recover database metadata while object bytes written through the Storage API remain outside the backup. DR-3 exercised synthetic attachment metadata and application-owned media authorization. There is no verified paired object archive, integrity manifest, object-byte restore or documented stage-specific recovery cutoff for private media. No objects were enumerated or fetched. [M1.8 bucket metadata](chat-m1-8-staging-readonly-preflight.md#e-storage-media-and-realtime) · [Supabase backup coverage](https://supabase.com/docs/guides/platform/backups)

For later qualification, require a database consistency point and a separately protected object manifest and backup at a compatible cutoff. Verify versions or checksums, canonical binding, permissions, unmatched metadata and object handling, and deletion/retention obligations with synthetic data first. Supabase's S3 compatibility documentation lists bucket versioning as unsupported. Recovered media with uncertain binding remains unavailable. Recovered view-once content stays held where consumption cannot be proven. [DR-4A private Storage plan](chat-dr4a-operational-recovery-readiness.md#b-private-storage-recovery-plan) · [Supabase S3 compatibility](https://supabase.com/docs/guides/storage/s3/compatibility)

## E. Remaining managed-service requirements

| Gate | Required evidence | Status |
| --- | --- | --- |
| Previously issued URLs and CDN | Bound the last possible mint, provider-enforced expiry and cached response lifetime. Verify representative old signed GET, upload and resume capabilities against synthetic objects. Application issuance checks do not revoke a capability already issued by the provider. | **NOT VERIFIED** |
| Realtime, Auth and recovery permits | Prove stale sockets cannot continue receiving, subscriptions are reauthorized, ordinary routes remain held as intended, and renewed sessions and permits require current visibility and generation. | **NOT VERIFIED** |
| Workers and third-party callbacks | Document external barriers, in-flight and queue dispositions, old callbacks and scheduler authentication. Preserve attachment retention unscheduled pending its JWT-compatible invocation contract. | **BLOCKED** |
| Deployment and environment provenance | Attest immutable deployed Edge artifacts, JWT settings, staging Auth/callback identity, service scopes and native push routing. DR-4B did not repeat those inventories or run their qualification. | **NOT VERIFIED** |
| Signed-device behavior | Separately verify iOS and Android recovery, account/session transitions, native cache, view-once hold and notification isolation using signed staging devices. | **NOT VERIFIED** |

[DR-4A managed containment matrix](chat-dr4a-operational-recovery-readiness.md#d-managed-service-containment-matrix) · [DR-4A signed-device plan](chat-dr4a-operational-recovery-readiness.md#e-signed-device-certification-plan)

## F. Read-only execution receipt

All project-scoped operations below used the exact authorized staging ref. DR4B-01 compared it with the retained staging identity and local project guard. Later operations checked it against DR4B-01 before dispatch. The CLI also confirmed the local link and the staging wrapper's guard. Public Supabase documentation was consulted independently of the project.

| UTC on 21 November 2026 | Operation | Result |
| --- | --- | --- |
| 19:49:22.668–19:49:23.093 | **DR4B-01** · Supabase connector `get_project` with exact `id` | Confirmed exact project/ref, identity, region, status and PostgreSQL metadata. |
| 19:49:56.692–19:49:57.141 | **DR4B-02** · Supabase connector `list_branches` with exact `project_id` | Successful response with zero development branches. |
| 19:50:39.563–19:50:42.578 | **DR4B-03** · Pinned CLI 2.122.1 via `scripts/supabase-staging.cmd backups list --project-ref xsgzxadwuxuziubglvps --output-format json` | Read-only listing attempt with telemetry disabled. Exit 1, no valid backup metadata. The redacted command output did not establish whether the provider accepted a backup GET. |
| Same inspection | Local browser tab discovery as an alternative read surface | Browser access was unavailable for this chat. No dashboard request was made. |

An initial local CLI version/help check failed at telemetry initialization. A process-level telemetry opt-out allowed the subsequent local help and scoped listing attempt. The receipt records two confirmed project-scoped responses and one failed read attempt. No production, SQL, logs/history, user records, secrets or media were accessed. No hosted state was changed and no recovery activation or worker operation was issued. [Machine-readable receipt](../../.tmp/chat-dr4b/hosted-execution-receipt.json)

## G. Minimum next action and separate approvals

1. **Owner evidence handoff.** Supply one redacted, timestamped backup record for exact staging project `xsgzxadwuxuziubglvps` showing the latest completed physical point and UTC completion, its backup ID if exposed, expiry or applicable retention, effective PITR status, and confirmation of eligibility for restore into the existing project. Include any existing lineage record and any written provider evidence that pre-start ingress and egress containment survives the rewind. Preserve an explicit unknown if the dashboard cannot show a field. Receiving existing documents requires no hosted access or new spend.
2. **If first-boot capability remains undocumented.** The smallest separate approval is for a single metadata-only capability request to Supabase Support for this exact existing staging ref, at US$0 incremental spend, covering same-project restore ordering and independent controls for restored schedulers, egress and inbound services. Share the project ref and capability question only. Send nothing without explicit permission. No restore, configuration change, or expanded project access is included.
3. **Later execution decisions.** Separately approve RPO/RTO and object-loss limits. Any fresh metadata read, synthetic managed-boundary exercise, storage recovery test, signed-device qualification or eventual restore needs its own bounded scope. A restore decision also needs an exact eligible point, proven first-boot barriers, approved whole-project impact and a forward-recovery plan. General reopening remains held until managed and signed-device evidence passes.

**Decision:** Retain the offline certification and keep hosted recovery blocked. End DR-4B after the evidence report.
