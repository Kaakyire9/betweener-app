# Betweener Chat M1.13 staging continuity preflight

**Status** · One-time Product Owner-approved inspection completed on 21 November 2026 UTC. Staging deployment remains blocked.

**Target** · Existing Betweener Staging, Supabase project `xsgzxadwuxuziubglvps`. Scope covers ordinary Chat on the guarded v1 mutation feed in one intact database generation.

| Verdict | Result | Basis |
| --- | --- | --- |
| Ordinary Chat database compatibility | **CONDITIONAL** | All 27 inherited IDs are present, the 291-ID ledger matches M1.8, and none of the 12 candidate migrations are installed. Retained local verification supports the full chain. Intact staging lineage and the designated deployment operator remain open. |
| Legacy-route containment | **BLOCKED** | Current catalog grants and the absent candidate guards do not meet the intended baseline. Effective runtime enforcement and signed-cohort behavior are **NOT VERIFIED**. |
| Overall staging deployment readiness | **BLOCKED** | The approved metadata delta is complete. Continuity, legacy-route containment, immutable bundle provenance and the remaining operational gates still block deployment. |

## A. Staging identity and frozen candidate

SC01, SC02 and SC04 verified `betweener-staging`, ref `xsgzxadwuxuziubglvps`, region `eu-north-1`, status `ACTIVE_HEALTHY` and database engine build `17.6.1.166` on 21 November 2026 UTC. These checks match the retained PA01 identity. Project health is separate from database continuity and Chat generation state. The expected stage identities are app ID `com.aduboffour.betweener.staging`, site `https://staging.getbetweener.com`, scheme `betweenerstaging`, Expo project `7f38a835-2da7-419b-a20b-e1a12e021547`, EAS profile/channel `staging` and environment `preview`, and Firebase project number `1078432862764`. [M1.11A identity and routing](chat-m1-11a-package-a-inspection.md) · [Frozen staging boundary](chat-recovery-boundary-staging-feasibility.md#operational-staging-gates)

The pre-approval local baseline was branch `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`, with 191 existing Git status entries before this report was added. All 12 migration hashes, 17 frozen-candidate paths, 35 protected evidence paths, and 26 distinct local Edge entrypoint, shared dependency, and packaging paths matched their retained manifests. The Package B archive SHA-256 matched `e7e21bb6f8df3940f27b94924cf3da61bc8565ae1bca7b69a1bf08ff0c1944c3`. [M1.12E preservation receipt and hashes](../../.tmp/chat-m1-12e-safe-recovery-completion/preservation-receipt.json) · [Edge manifest](../../.tmp/chat-m1-11-staging-operational-readiness/edge-artifact-manifest.json)

## B. Database generation and normal operation

**Hosted finding** · SC05 found neither the generation state and generation tables nor the three owner-authority and traversal tables. The guarded v1 mutation page, generation discovery, archival step and mobile live step signatures were absent. Thus no candidate recovery activation or recovery RPC is installed in this observed baseline, and ordinary candidate v1 is also unavailable pending the approved chain. Segment 1 and an uninterrupted transaction history require separate proof after the candidate is installed. An operator or provider lineage attestation was unavailable within this inspection.

- **Before migration 10**, recovery-generation metadata may be absent by design. A verified healthy baseline still needs an independent, redacted operator or platform record establishing uninterrupted transaction history. Installing migration 10 can stamp the current PostgreSQL system identifier onto a database containing previously imported feed rows. A same-lineage physical rewind can also preserve that identifier.
- **With migration 10**, the expected healthy mode is one initialized active segment at ordinal 1, a generation and target identity, and a match to the local PostgreSQL system identifier. The guarded v1 feed authenticates its owner, uses live snapshot checks, and rejects incompatible generation state. Mutation triggers independently check cluster identity for covered writes. These checks do not extend to every legacy transport.
- **With migrations 11 and 12**, authenticated recovery traversal requires an activated post-restore segment and owner authority. Mobile recovery live continuation additionally requires its scoped session and completion evidence. Both are ineligible in healthy segment 1. Ordinary client synchronization uses guarded v1. The staged v2 RPCs are recovery contracts. Full disaster-recovery reopening remains **BLOCKED** on authoritative visibility and media reconciliation, safe promotion, and cross-transport enforcement.
- **Local evidence** · M1.12E verified the exact schema chain on PostgreSQL 17.6 with 261 pgTAP assertions, nine order and retention assertions, three authority suites, six discovery and privilege assertions, and 22/22 selected API signatures. The retained client runs reported 315 foundation, 235 Chat logic, and 56 React Native tests. This milestone ran no additional tests.

[Generation seed and write guard](../../supabase/migrations/20261120215258_chat_recovery_generation.sql#L38) · [Guarded v1 RPC](../../supabase/migrations/20261120215258_chat_recovery_generation.sql#L439) · [Recovery eligibility](../../supabase/migrations/20261120232814_chat_authorized_recovery_contract.sql#L194) · [Mobile recovery continuation](../../supabase/migrations/20261120235124_chat_recovery_mobile_live.sql#L78) · [Ordinary client sync](../../lib/chat/sync/chat-owner-mutation-sync.ts#L45) · [Local verification](chat-m1-12e-safe-recovery-completion.md)

## C. Ordered migration compatibility

SC05 returned 291 ledger IDs, with zero additions or removals relative to H06. All 27 inherited IDs were present, including relationship authority `20261028064220` and the two additional PA08 dependency IDs `20260915133000` and `20260915134000`. All 12 candidate IDs were absent. No newer ledger version or unexpected candidate application surfaced. This comparison covers identifiers and a scoped catalog projection. The retained unrelated Live and Connect migration differences stay outside the Chat release set. [Inherited IDs and exact historical delta](chat-m1-8-staging-readonly-preflight.md#c-staging-migration-ledger-and-dependencies) · [PA08 scope](chat-m1-11a-package-a-inspection.md#migration-9-permissions-and-scheduler)

| Order | Version | Required contract | SC05 staging evidence |
| --- | --- | --- | --- |
| 1 | `20261119120000` | Participant conversation authority and history/summary privileges | Absent |
| 2 | `20261119121000` | Attachment binding, Storage access and atomic consume | Absent |
| 3 | `20261119122000` | Mutual consent and bilateral blocking. Requires inherited relationship authority | Absent |
| 4 | `20261119123000` | Restricted client writes and server-owned metadata | Absent |
| 5 | `20261119124000` | Canonical recipient receipts and dedicated writer role | Absent |
| 6 | `20261119125000` | Ordinary media publication, immutable binding and replay | Absent |
| 7 | `20261119126000` | v1 mutation feed, commit visibility, private seen and unread | Absent |
| 8 | `20261119130000` | Publication/terminal-denial locking and outcome authority | Absent |
| 9 | `20261119131000` | Definitive terminal decision clock and 168-hour retention | Absent |
| 10 | `20261120215258` | Depends on 7. Seeds healthy generation, guards v1 and installs private recovery authority | Absent |
| 11 | `20261120232814` | Depends on 10. Authenticated owner/session-bound archival traversal and completion proof | Absent |
| 12 | `20261120235124` | Depends on 10–11. Scoped recovery live continuation and proof checks | Absent |

**Current hosted result is 0/12 applied.** SC05 found the expected empty candidate prefix, so the proposed scoped rollout is the entire ordered chain. The catalog reader was `postgres`; effective `CREATEROLE`, private-schema access/creation, `pg_control_system()` and crypto EXECUTE, and Auth user/session ID REFERENCES were visible for that reader. The separately designated migration operator's ownership-transfer, replacement, role grants and API schema visibility remain open. `chat_receipt_writer`, `chat_recovery_operator` and `chat_recovery_reader` are absent, as expected before their migrations. Verify remaining operator capabilities and migration 10's key rebuild and lock window before any write authorization. [Chain hashes](../../.tmp/chat-m1-12e-safe-recovery-completion/preservation-receipt.json) · [Operator and locked-schema prerequisites](chat-recovery-boundary-staging-feasibility.md#operational-staging-gates)

## D. Edge artifacts and workers

| Function | Retained version / JWT | Candidate contract |
| --- | --- | --- |
| `private-message-guard-send` | v42 / On | 3–4, relationship consent and canonical submission |
| `chat-attachment-finalize` | v62 / On | 2–3, 6, 8–9, authorized publication and terminal status |
| `chat-attachment-consume` | v38 / On | 2 and inherited claim contract, atomic view-once |
| `chat-attachment-retention` | v38 / On | 2, 6, 8 and inherited cleanup contract |
| `moderation-evidence-retention` | v38 / Off | 8–9 and inherited authenticated worker contract |
| `push-notifications` | v29 / Off | 5, 7 and inherited push provenance and worker verification |

SC03 confirmed all six ACTIVE with unchanged deployment IDs, versions and JWT modes from PA02. Both legacy view-once slugs were absent from the management inventory. The connector supplied no immutable digest. Hosted and candidate bundle identity, resolved external inputs and emergency forward-repair artifacts remain **NOT VERIFIED**. No function source or bundle was downloaded. SC05 found no attachment retention configuration singleton or schedule. Its wrapper has the cron-secret header and lacks an Authorization bearer; its gateway still requires JWT. Keep it unscheduled and leave JWT enforcement enabled. Moderation evidence retention remains enabled, routed to staging and scheduled at `17 3 * * *`. Its current claim definition lacks the candidate terminal helper. Prove the active worker against migration 9's claim and 168-hour contract before authorizing writes. [M1.11A function and scheduler evidence](chat-m1-11a-package-a-inspection.md#six-function-deployment-provenance) · [Frozen dependency graph](../../.tmp/chat-m1-11-staging-operational-readiness/edge-artifact-manifest.json)

## E. Legacy-route containment

SC03 and SC05 provide current route metadata. The present catalog cannot certify the candidate's required baseline. The verdict is **BLOCKED** on the current grants and absent safeguards. Runtime authorization, including whether a broader grant is curtailed by RLS or a guard, remains **NOT VERIFIED**. No route was invoked.

| Route | Historical or local finding | Required delta |
| --- | --- | --- |
| Direct message writes | Current effective table privileges include direct authenticated insert, update and delete; legacy columns remain writable at grant level. RLS and the inherited safety floor are present. Candidate retains guarded owner-authored text, mood sticker and location inserts with type, content and consent checks. | Effective table and column privileges, active constraints, owner/type/publication guard, and denial of client-owned server metadata changes. |
| Match acceptance | SC05 confirmed no direct authenticated match insert, update or delete grant, and found the enabled relationship-acceptance guard and authenticated decision RPCs. | Match grants, mutual acceptance guards, and equivalent checks on every supported publication path. Keep legacy direct-match compatibility outside the cohort. |
| Media publication and retrieval | Current Storage policies and inherited attachment guards are present. The two named legacy Edge slugs were absent; legacy SQL finalization and view-once claim signatures remain. Candidate canonical binding and atomic consume still require the candidate database contract. | Current Storage policies plus effective privileges of service-mediated signing, finalize/consume and legacy slugs. Require containment of old signing/marking routes and preserved denial for ambiguous historical binding or pending v35 uploads. |
| Private history | Current messages and summaries have RLS, and the legacy summary RPC is present. The candidate history, hidden-state and participant restrictions still need the scoped migration and staged verification. | Verify effective authenticated/anon grants, RLS predicates and definer ownership for exposed private reads, including any retained legacy route. |
| Receipt updates | SC05 confirmed `anon` EXECUTE on `rpc_mark_chat_thread_read(uuid)`, `rpc_mark_message_read(uuid)` and `rpc_mark_messages_read(uuid[])`. Candidate recipient receipt columns and acknowledgement RPC were absent. Candidate canonical acknowledgement uses authenticated recipient authority and a dedicated writer. | Verify current effective legacy EXECUTE and write grants, absence of direct canonical receipt writes, and distinct private seen/public Read authority. |
| Realtime | SC05 confirmed messages and reactions in `supabase_realtime`, both with FULL replica identity, and a Chat broadcast receive policy. | Verify current publication membership, replica identity and private-topic policy. Runtime cohort delivery needs separately approved synthetic qualification. |
| Legacy admitted clients | Current 1.1.1 and earlier 1.2.0 clients lack the generation-aware recovery gate. Existing ordinary routes are preserved where guarded. | Pin the signed staging cohort and confirm no unsupported binary or public API path can bypass the applicable authorization or recovery boundary. Escalate any containment gap before mixed-version qualification. |

[M1.8 roles, RLS, media and Realtime evidence](chat-m1-8-staging-readonly-preflight.md) · [Guarded direct insertion](../../supabase/migrations/20261119123000_chat_message_write_authority.sql#L25) · [Legacy signing](../../supabase/functions/get_signed_viewonce_url/index.ts#L67) · [Legacy marking](../../supabase/functions/mark_viewonce_viewed/index.ts#L85)

## F. Remaining operational gates

| Gate | Unresolved requirement |
| --- | --- |
| Backup and risk acceptance | Owner evidence showed seven physical backups, latest 19 November 2026 at 23:25:02 UTC, and PITR off. Physical restore, Storage-object recovery and measured hosted RPO/RTO remain unverified. Package B logical restore matched 14 table digests and returned 0/12 expected archived events. Require the existing recovery gate or an explicit ordinary-only staging risk disposition covering data/object loss, maximum downtime and approved forward repair or stop. |
| Auth and push isolation | SC05 reconfirmed the staging application tuple and stage push webhook, authenticated v2 registration, and scheduled push dispatch and expiry. Current redacted Auth issuer, redirects and Apple/Google bindings, effective signing and native APNs/Firebase/Expo delivery remain open. |
| Edge and cleanup | Attest exact immutable artifacts and worker compatibility. Qualify a stage-bound caller JWT and independent worker authorization before future attachment retention scheduling. |
| Historical media and pending view-once | Approve explicit denial/quarantine treatment for unresolved recipient binding and legacy uploads. Keep existing access controls and qualify canonical paths using synthetic media. |
| Signed native qualification | Separately approve exact iOS and Android stage builds and synthetic-device tests for provenance, ordered reconnect, account switch, terminal denial, attachments and view-once, receipts, and push/badges. |

[Backup evidence](chat-package-b-recovery-evidence-addendum.md) · [Logical rehearsal results](chat-package-b-local-recovery-rehearsal.md) · [Carried operational gates](chat-recovery-boundary-staging-feasibility.md#operational-staging-gates)

## G. Proposed rollout sequence

1. Use the completed M1.13 receipt for project identity, ledger prefix, current grants, installed contracts and Edge metadata. Obtain operator evidence of intact transaction history. Close bundle, deployment-operator and legacy-route gaps before requesting writes.
2. Close operational gates and record the Owner's ordinary-only recovery disposition, test cohort, approved maintenance window, release/security stop owners, and compatible hold or forward-repair steps. Scope approved traffic to synthetic staging identities.
3. Obtain separate write approval for the exact missing ordered suffix and compatible Edge artifacts. For the locked candidate, the required database end state is all twelve migrations. Apply database changes first with unqualified Chat traffic held. Read back expected stage identity, healthy segment 1, no recovery activation, effective privileges, constraints and guarded v1 API contract.
4. Deploy only the approved core bundles in order, guarded send, attachment finalizer, then atomic consume. Reuse an existing artifact only when its immutable identity and compatibility are established. Preserve the approved worker state and keep attachment retention unscheduled. Run a scoped metadata readback.
5. Under separate approval, exercise staged synthetic authorization, v1 continuity, terminal lookup and seven-day retention, receipt authority, view-once and Realtime. Qualify exact signed iOS and Android artifacts against isolated stage Auth and push. Review receipts before broadening the cohort.

## H. Recovery and stop conditions

Stop before further action on a wrong or ambiguous ref, discontinuous or unknown database history, an unexpected ledger gap or object, non-normal generation identity, active recovery evidence, missing operator privileges, a worker/legacy route mismatch, an unresolved isolation or backup gate, or data outside the approved scope. Preserve evidence and hold the candidate Chat cohort. Any forward repair, control change or rollback of an Edge artifact needs its own approved procedure. The SQL chain is forward-only. A restored or rewound cluster is excluded from ordinary qualification and remains held for the separately blocked disaster-recovery workflow.

## I. Read-only execution receipt and proposed allowlist

**Executed for M1.13** · Five requests to `xsgzxadwuxuziubglvps` only. SC01 established identity. SC02 verified it again before SC03, the deployment inventory. SC04 verified it before SC05, the single bounded SQL transaction. SC05 returned `transaction_read_only=on` and `repeatable read` and used `ROLLBACK` as its final statement. The deployment inventory was projected to the eight approved slugs, with no source download. Zero hosted writes, production requests, application or worker invocations, or reads of user content, media, credentials or tokens. No follow-up hosted access is covered by this completed one-time approval. [M1.13 execution receipt](../../.tmp/chat-m1-13-staging-continuity-preflight/hosted-execution-receipt.json) · [Exact SQL](../../.tmp/chat-m1-13-staging-continuity-preflight/catalog-readback.sql) · [M1.11A prior receipt](../../.tmp/chat-m1-11a-package-a-inspection/hosted-execution-receipt.json)

| Receipt | 21 November 2026 UTC | Result |
| --- | --- | --- |
| SC01 | Before 07:57:30.462 | Target identity verified. Exact timestamp was not captured. |
| SC02 | 07:57:30.462–07:57:30.851 | Target identity guard passed. |
| SC03 | 07:57:30.851–07:57:31.353 | Six active deployment records and two absent legacy slugs. |
| SC04 | 07:59:45.287–07:59:45.738 | Target identity guard passed. |
| SC05 | 07:59:45.738–07:59:46.586 | One read-only catalog and ledger snapshot succeeded. |

**Approved inspection allowlist retained below** · Independent lineage attestation, current backup eligibility/expiry, hosted Auth settings, and signed provider evidence were unavailable through the approved interfaces. Those gates remain open. Redacted owner evidence can close the metadata portions without another hosted query.

| Read-only operation | Allowlisted result |
| --- | --- |
| Targeted project identity metadata | Project ref, name, region and status for `xsgzxadwuxuziubglvps` only. Separately obtain redacted operator/platform continuity evidence covering restores, clones, rewinds, reseeds and feed imports. |
| One bounded repeatable-read, read-only SQL transaction, rolled back | Identifier-only delta for required ledger and scoped Chat-affecting changes. Inspect required objects and signatures, roles/effective grants, RLS and trigger digests, Storage policy metadata, Realtime publication membership/replica identity and private topic policy, and worker schedule/enabled/project-match flags. Use explicit projections and a local timeout. |
| Conditional generation metadata in the same transaction | If supported relations exist, return singleton presence, segment ordinal, generation and target presence/match and system-identifier match booleans, and whether activation or traversal evidence exists. Exclude raw session/owner IDs, proofs, cursor keys, user rows, worker arguments, headers and secrets. Report absent when the baseline lacks the schema. |
| Allowlisted deployed-function metadata | Version, deployment ID, JWT mode and available immutable artifact provenance for the six functions above plus deployment reachability metadata for the two named legacy view-once slugs. Report missing provenance without downloading bundles. |
| Redacted operational evidence only where a gap remains | Current backup eligibility/expiry and relevant Auth, push and worker project-match flags from a documented non-sensitive interface or Product Owner evidence. Preserve unverifiable fields as open. |

No application, recovery, feed or worker invocation belongs in this allowlist. Some recovery RPCs can write traversal state. For each approved read record timestamp, target check, operation/projection, read-only guarantee, status and redacted artifact path. Stop on any required write, permission escalation beyond the approved reader, or an interface that cannot safely limit its response.

## J. Final recommendation and remaining approvals

Keep staging deployment **BLOCKED**. Obtain a redacted staging-lineage attestation, confirm the current eligible backup and recovery-risk disposition, and assemble the named migration-operator, immutable artifact and scoped legacy-cohort evidence. The full twelve-migration chain remains the staged candidate. Hosted qualification requires closure of the operational gates in Section F and separate approval of the exact writes and synthetic tests. Full disaster-recovery reopening remains blocked and outside this qualification.

The one-time Product Owner authorization for the metadata-only allowlist is complete. Any further hosted reads, candidate application, Edge deployment, operational changes, builds, device use, provider delivery and restore or recovery activation require separate approval.
