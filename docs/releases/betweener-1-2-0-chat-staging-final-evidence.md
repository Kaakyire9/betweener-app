# Betweener Chat 1.2.0 staging final evidence check

**Nyansapa Ltd · 21 November 2026 UTC · Metadata-only receipt · Deployment BLOCKED**

The one-time approval covered **22:03:31–22:33:31 UTC** for existing `betweener-staging`, project `xsgzxadwuxuziubglvps`, `eu-north-1`. The final hosted request ended at 22:10:00 UTC. Provider spend was US$0. Every dependent request followed an exact-ref identity check. No hosted writes, application or worker invocations, restores, production access or deployment occurred. [Machine-readable redacted receipt](../../.tmp/chat-120-final-evidence/hosted-receipt.json)

## Evidence and decisions

| Gate | Verdict | Current evidence and smallest remaining action |
| --- | --- | --- |
| **1. Backup and window suitability** | **BLOCKED** | At **22:08:38–22:08:40 UTC**, the guarded read-only CLI listing exited 1 with a local credential or CLI access error. An upstream backup response was not established. Browser access was unavailable. The last retained owner record shows a completed physical backup at **20 November, 23:25 UTC**, under **Restore to new project**. It reaches the proposed 24-hour cutoff at **21 November, 23:25 UTC**. Obtain a current redacted record for the exact staging ref showing completion, expiry or retention, and eligibility for restoration into the existing project through the proposed window. No change window or acceptable loss limits were approved here. |
| **2. Ledger, permissions and RLS** | **BLOCKED** | At **22:10:00 UTC**, the read-only catalog confirmed all 27 prerequisites and **0/18 candidate migrations applied**. The applied candidate prefix is empty. The exact missing suffix is the full frozen 18-file sequence. Sampled Chat, Storage and push tables have RLS enabled. Staging still grants authenticated direct INSERT and UPDATE on push provenance columns under own-row policies. The frozen chain has no privilege change closing that path. Review a separately scoped server correction that protects those columns while preserving v2 registration and exact-owner installation cleanup. Verify the named deployment operator separately. |
| **3. Edge identities, JWT and worker artifacts** | **BLOCKED** | At **22:04:20 UTC**, six active deployment identities, versions and JWT flags matched the retained inventory. No immutable bundle digest was returned for any of them. Supply resolved dependency and upload digests, verified deployment-to-bundle mapping and compatible fallback artifacts. The active moderation worker's current claim omits the terminal helper expected after migration 9. Prove compatibility with 9 and 18 or establish the approved worker hold before applying SQL. |
| **4. Hosted Auth and push isolation** | **NOT VERIFIED** | At **22:10:00 UTC**, the private routing config matched the exact staging webhook and staging v2 app/Expo tuple. The connector has no redacted hosted Auth projection, and the browser was unavailable. Raw Auth settings were excluded. Obtain owner-redacted issuer, allowlisted callbacks and Apple/Google binding attestations. Keep notification delivery held pending separately approved signed-device routing evidence. |
| **5. Recovery and attachment scheduling holds** | **PASS for inspected database controls** | At **22:10:00 UTC**, no candidate recovery state, generation, operation head or selected recovery routines existed. The attachment-retention configuration had no singleton row. No named job or matching wrapper/direct caller appeared in `cron.job`. The Edge function is deployed with JWT **On**. Its SQL scheduler wrapper has a cron-secret header and no bearer. Keep recovery disabled and retention unscheduled and uninvoked. External scheduler inventory remains **NOT VERIFIED**. |

[Retained backup and restore limits](chat-dr4b-staging-recovery-evidence.md) · [Frozen migration order and expected identity](betweener-1-2-0-chat-staging-deployment-authorization.md#verified-sql-order) · [Push cutover rules](betweener-1-2-0-chat-release-blocker-closure.md#c-installed-client-compatibility-and-cutover)

The push finding is catalog evidence. Both the INSERT and UPDATE policy fingerprints match `(auth.uid() = user_id)`, and the inspected trigger list shows only the Connect capability reset for `push_tokens`. The granted columns include `provenance_status`, app environment and identity, Expo project and installation IDs, and verification/quarantine fields. Stage v2 RPC execution is available to the authenticated role and the five-argument legacy grant is revoked. The direct table privileges remain in place. No write or exploit test was attempted. Three legacy receipt RPCs also still expose anonymous EXECUTE on the pre-candidate baseline. Verify the frozen hardening in postflight before admission. The catalog reader was `postgres`. Verify the named deployment operator’s permissions separately. [Scoped catalog SQL](../../.tmp/chat-120-final-evidence/catalog.sql) · [Catalog result F10](../../.tmp/chat-120-final-evidence/hosted-receipt.json)

## Edge and schedule readback

| Deployment | Version | Gateway JWT | Immutable bundle digest |
| --- | --- | --- | --- |
| `private-message-guard-send` | 42 | On | Unavailable |
| `chat-attachment-finalize` | 62 | On | Unavailable |
| `chat-attachment-consume` | 38 | On | Unavailable |
| `chat-attachment-retention` | 38 | On | Unavailable |
| `moderation-evidence-retention` | 38 | Off | Unavailable |
| `push-notifications` | 29 | Off | Unavailable |

The two legacy view-once routes remain absent from the inventory. Named database jobs are active for moderation retention and push retention at **03:17 UTC** daily, and push dispatch every minute. Having an active schedule does not establish end-to-end provider delivery or compatibility with the proposed SQL. No schedule was altered. [Function IDs and scheduler result](../../.tmp/chat-120-final-evidence/hosted-receipt.json)

## Redacted execution receipt

| Read | Timestamp range UTC | Result |
| --- | --- | --- |
| F01–F02 | 22:04:19.072–22:04:20.470 | Exact project and allowlisted Edge catalog. Project status `ACTIVE_HEALTHY`, PostgreSQL `17.6.1.166`. |
| F03–F04 | 22:07:36.423–22:07:37.783 | Identity guard and scoped catalog attempt. Local decoder did not extract the tagged result. |
| F05–F06 | 22:08:30.969–22:08:40.285 | Identity and local link guards, then one physical backup listing. No usable metadata. |
| F07–F08 | 22:09:11.185–22:09:12.316 | Identity guard and identical catalog retry. The local decoder again did not extract the result. |
| F09–F10 | 22:09:58.959–22:10:00.191 | Identity guard and identical catalog read with corrected decoding. PostgreSQL confirmed `transaction_read_only=on` and `repeatable read`. Query ended with `ROLLBACK`. |

All catalog attempts used the same query and scope. The local verification at **22:10:37 UTC** matched all 54 inputs, including all 18 migrations, six Edge source graphs and five v2 push overlay files, as well as 859 retained DR-3 evidence files. No product file or frozen input changed. [Hash and operation receipt](../../.tmp/chat-120-final-evidence/hosted-receipt.json)

## Draft maintenance and deployment decision

The existing approval sheet remains unsigned. Keep the UTC change window, DB/Edge operator, independent verifier and stop owner open until Gates 1–4 close. Record the eligible backup ID and expiry, approved lock/outage/error budgets, acceptable database and Storage loss, exact maintenance controls, artifact digests and compatible fallback. The proposed **26-hour synthetic database loss limit** and **four-hour recovery target** still require an owner decision. A physical database backup excludes private Storage object bytes. Hosted restoration and first-boot containment remain unqualified.

If approved later, prove the scoped Chat and worker hold, apply the verified migration sequence and any separately qualified authority prerequisite under its own approval, and read back normal generation and security controls before **guarded send → finalizer → atomic consume**. Use compatible worker artifacts or leave those paths held. Keep recovery disabled and attachment retention unscheduled. Stop on any scope or hash drift, unauthorized route, failed readback, loss of containment or exceeded budget. Preserve queued work and operation evidence, and use only an approved compatible bundle replacement or forward repair. Leave admission held for separately approved smoke tests. [Unsigned maintenance and deployment sheet](betweener-1-2-0-chat-staging-deployment-authorization.md#change-window-risk-and-emergency-stop)

The metadata window was closed after this pass. No deployment authority was requested or exercised.
