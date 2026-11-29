# BMRE 2.0 staging execution packet — 28 November 2026

**Status: STAGING CUTOVER AUTHORIZED IN CURRENT OWNER SESSION; IN PROGRESS.** This packet binds the exact local source, dependencies, database order, Edge source graphs, scheduled-worker controls, verification queries and rollback boundaries for existing staging project `xsgzxadwuxuziubglvps`. The owner authorized the no-enquiry staging sequence at `2026-11-28T10:12:20.221Z`. Restores, add-on purchases, phones, builds/OTA, production and broad `supabase db push` remain forbidden.

**28 November pre-test Edge correction:** The Edge source-graph table below is historical and must not be deployed. The current [staging apply manifest](bmre-2-0-staging-apply-manifest-20261127.json) now pins all 14 current source graphs, current `supabase/config.toml`, the held artifact and candidate-set SHA-256 `a880d193ab4a75e56719fb1012fbf694913baf2494c9f8bb9494bd6aed65cf39`. In particular, `chat-attachment-retention` is now pinned with gateway JWT verification **Off** because the database scheduler cannot mint an end-user JWT and the handler authenticates `x-cron-secret`. The strengthened verifier fails on source, config or JWT drift. Deployment remains blocked until the post-drain hosted readback; no hosted change follows from this correction.

## Frozen local candidate

| Item | Exact identity |
| --- | --- |
| Source directory | `.tmp/bmre-scoped-1bscJw/source` |
| Candidate status | `LOCAL_ONLY_NOT_RELEASE_QUALIFIED` |
| Source files | 3,146; post-test comparison found zero mismatches |
| Source tree SHA-256 | `23134260169ca1672f0a4fcbca265950776ad9a95a4d60dc8ad6d0ddddcf63bb` |
| Candidate manifest SHA-256 | `29f11c9599efb4cf362469ff0fcff27375b45bce5db3fc5bb80e92557d0190d5` |
| Physical execution copy | `.tmp/bmre-MlHNKd-cutover-execution/source` |
| Dependency inventory | 89,384 files; four confined workspace links |
| Dependency SHA-256 | `cf1558ec589a17342c2809bdcc31a7fa426d528919bbf4d5fbc37c6347c7b671` |
| Apply manifest SHA-256 | `9ce87de32704f05f194990bb8512009821ca2fc3e36255647a40c21e3ff86391` |

The source graph includes shared Auth, notification, offline-queue and startup changes required by the candidate. Dirty Connect and Live implementation files remain excluded; their staging startup gates are selected and must remain literal `false`. Production Connect and Live release work remains independent.

## Local qualification receipt

| Check | Result |
| --- | --- |
| Chat logic | **238/238 passed** |
| Message integrity | **95/95 passed** |
| Maintenance, manifest, executor and writer batch | **40/40 passed** |
| Worker containment | **11/11 passed** |
| Photo/view-once compatibility | **22 passed, 1 explicit historical-source skip** |
| Full TypeScript check | Passed |
| Targeted lint | Passed |
| Android Metro | HTTP 200; 40,483,268 JavaScript bytes; SHA-256 `e1d1ab56163f6aae0fb8af6c7c978f1e554d06a1d6aa61518e6324724ba8d014`; 22.074 s |
| iOS Metro | HTTP 200; 40,086,730 JavaScript bytes; SHA-256 `abe9f4d771fc4a549629c5d947985fb1a52193cedf2cdfcc1dd6c467dadf093f`; 12.671 s |

Metro driver `.tmp/bmre-metro-1bscJw-progress.cjs` is 777 bytes, SHA-256 `c98033fdc2c8aecb00ddd51d6d914a3f84bc7460bbc82125addfe30426c2c3a1`. Progress hook `.tmp/bmre-metro-progress-hook.cjs` is 1,199 bytes, SHA-256 `2c472b1c4e26140eec58d2f1c2969540ded4e01e1fb4d0042ea0edb46d110c9f`. The owned Metro child exited by `SIGTERM` and port `60406` was released. These are host JavaScript bundles under synthetic staging configuration, not native artifacts or phone-loaded output.

The physical-copy disposable cutover receipt is `.tmp/bmre-MlHNKd-cutover-execution/source/.tmp/bmre-synthetic-history-EBGpoc/receipt.json`, SHA-256 `ddbcce8aa2c1c84335264c40eac7944e058c402ec31c706cb380d6a296c6d259`, with `outcome=pass`, network mode `none`, unchanged inputs and container removal. It replayed 294 history migrations, both receipt repairs and all 24 Chat migrations; installed the bootstrap; exercised ingress hold and ledger blockers; rolled back the first candidate migration and modeled Edge replacement; applied all 12 migrations with the attachment postcondition; read back all 14 source graphs; and reopened only when the synthetic drain reported ready. The 24-hour clock was advanced synthetically and external key holders were not modeled.

## Exact database order

Bootstrap first, while open: `supabase/operations/chat-maintenance-supported-bootstrap.sql`, 21,886 bytes, SHA-256 `009455315732a73c049da21ccf90ed05094feed2b47c789d0a0f0dac108a3b22`. The two service-ledger RPCs rely on explicit `service_role`-only execution ACLs and contain no deprecated `auth.role()` checks.

| Order | Migration | Bytes | SHA-256 |
| ---: | --- | ---: | --- |
| 1 | `20261121090000_chat_dr1_recovered_projection.sql` | 20,833 | `cdc3f3525b8bbf691bbf1f19d9a94ada7744a2e0cd140e021a647a2749897760` |
| 2 | `20261121091000_chat_dr1_recovered_media_authority.sql` | 3,830 | `fc06574da9be64d48200fec33637ab09a4113aaed316f8346f0feb53a3acbeeb` |
| 3 | `20261121100000_chat_dr2_controlled_activation.sql` | 31,989 | `be4771125d4684ff1c8474658f287ae9ade3578f7494f30eda8c386a606fecb8` |
| 4 | `20261121101000_chat_dr2_permit_renewal.sql` | 4,405 | `277ef0afe12239092535d6a12788be2563b0b4ed9898c934e76ede59b3d49e16` |
| 5 | `20261121102000_chat_dr2_transport_enforcement.sql` | 24,509 | `fa3fe4f02ee27a9c76f921bec8986bd0ece08a47425577f39593669d279643cc` |
| 6 | `20261121103000_chat_dr2a_privileged_containment.sql` | 21,957 | `9faea7d73961912f30b7106627f84d453d3e25870bfbea5c062c85b82a03805b` |
| 7 | `20261125234928_chat_read_preference_revision.sql` | 28,661 | `ebd1324acdbc946b68451879a25760365aeaf436af2c708730d9d4caa1bb6caa` |
| 8 | `20261126072200_chat_private_unread_revision.sql` | 7,624 | `60387835e2f61d8aed706fa48a9d0e456e5f57971c8b4cb56ceedcd958ae6963` |
| 9 | `20261126080022_chat_summary_writer_execution.sql` | 512 | `045a2b91d4b7dbcb844b584944668f0ed79e132b60c8073bd7e21b9ee6a3a8dd` |
| 10 | `20261126084908_chat_legacy_read_privacy_containment.sql` | 16,204 | `de21ad23c248a8f84d45d93e8aba96470e12fbe2f1dd390d48f5147c05c9d73c` |
| 11 | `20261126094724_chat_legacy_summary_private_unread.sql` | 2,631 | `c2d874e2e161166404c23c83e0b623dbe769f68e480f232eba79985e5140eac0` |
| 12 | `20261126095449_chat_legacy_canonical_delivery_bridge.sql` | 1,038 | `7ec6d49a758b71f6c7608e4613d0ca12906760fceef02f55556e047e49385413` |

Apply each file in its own caller-owned transaction. Before commit, while revision 1 remains held, execute:

```sql
select private.chat_maintenance_attach_candidate_tables(1);
```

Then verify every present candidate table retains both `ENABLE ALWAYS` triggers `a_chat_maintenance_v2_fence_write` and `a_chat_maintenance_v2_fence_truncate`. Any hash, ledger, attachment or trigger mismatch rolls back that transaction and stops execution.

## Exact Edge source graphs

The combined 14-route source-graph set SHA-256 is `c2bb701ab5bdcfec23bc11cf68ba5c110ef9c59d0021fc2b51a75e446ada5071`. `supabase/config.toml` is SHA-256 `e113e1f673951f2d9786a263bfcd4822a92e05f6b615925fad3b077b20246e5d`. These identify source graphs, not provider-built runtime bytes.

| Route | Source-graph SHA-256 | Verify JWT |
| --- | --- | --- |
| `private-message-guard-send` | `f6157fb86516f509771c45e5fbbdc290717921b33267951b77ef26a608be4dee` | On |
| `chat-attachment-finalize` | `32d3c994785ffe913c861f14e81d3cee102741cbffa09f7e704a47e05917bafc` | On |
| `chat-attachment-consume` | `5f32b52d43eec4db0d9d5a11def8c14a1216da5ff51f0294a4a71d6e489f6c0f` | On |
| `push-notifications` | `1dd5dd224058a710b0150359bf636942ad5702299cdf7808fa2b54d6341c23b0` | Off |
| `chat-attachment-retention` | `50bba28b0d8dfbe5ae7631f8a733b363620a6db1f0342c9cdac1c7eb58ed57ba` | On |
| `mark_viewonce_viewed` | `c45b163b7d36418938336bcb02833dd56fe5bdf613daee811f3efd89e97be290` | On |
| `get_signed_viewonce_url` | `e4232485dd4ff6ff8626780eaf36a6d6edd51fc204372d28fa76a2b9595c306b` | On |
| `moderation-evidence-retention` | `512637be75a655c2ad7137844f0b5b3c03ae188803bd1bc2754839e2adb48329` | Off |
| `content-moderation-evidence` | `71d6b300468c541f2b218fc00f7356255e7c5982581a29f9f3da690f455b77a7` | On |
| `profile-media-guard-v1-2` | `265308a78f29253070fa62fefc04fcfad05eaa7ab4cf18eb4a3796a593b4dc2e` | On |
| `profile-media-remediation-v1-2` | `4ef15944b91eaeacfd1cb9ef9b395681526681cdc911d3ba5be3976f56513ea6` | Off |
| `profile-guard-update` | `3bd7e8201994fc76cf934b58fc9437ebea18479ba48d5f520ebec7f0694f81a3` | On |
| `profile-onboarding-submit` | `ac6a72a0bbecfc9f5029803faa12701ad14653539b66147724d57c12479dbec1` | On |
| `profile-onboarding-submit-v2` | `ae694c8277447a9161359c802dee3a6cbce2775d9558d850befc57b3d6d756a9` | On |

The temporary held source is `supabase/operations/chat-maintenance-edge-hold/index.ts`, 1,633 bytes, SHA-256 `53d909afc5bcbab1f3e7dd9c7ebb3f9fbe698c10bf96854ed59e6495aa3eb19c`. Deploy it only to `private-message-guard-send`, `chat-attachment-finalize` and `chat-attachment-consume`, preserving JWT On, before entering maintenance. A future hosted run must capture the exact outgoing runtime artifact, returned deployment ID/version, provider digest if exposed, complete returned source and JWT readback for every deployment. Source-graph equality alone is insufficient.

## Scheduled-worker changes

Capture `jobid`, `jobname`, `schedule`, `active` and a digest of `command` immediately before mutation. The current preflight observed push dispatch and retention active, moderation retention inactive, profile remediation active on its five-minute schedule, and no active attachment-retention schedule.

| Job | Entry action | Exit action |
| --- | --- | --- |
| `push-notification-event-dispatch` | Set inactive if present and active | Restore captured `active=true` only after verified reopen and existing sender policy permits it |
| `push-notification-event-retention` | Set inactive if present and active | Restore captured `active=true` |
| `moderation-evidence-retention` | Preserve inactive | Preserve captured inactive state |
| `profile-media-remediation-v1-2` | Set inactive if present and active | Restore captured `active=true` |
| `chat-attachment-retention` | Keep absent/inactive | Do not create or activate |

Use `cron.alter_job(job_id := <captured_jobid>, active := false)` and read back the exact row. Never infer an inverse: restore only the captured pre-state, and stop on a changed command digest, duplicate name or unknown scheduler.

## Hosted execution sequence — requires separate signature

1. Re-run read-only target, migration-ledger, backup, Edge, JWT, Cron and aggregate-operation preflight. Stop on drift.
2. Install and read back the bootstrap while revision 0 remains open.
3. Deploy and read back the held source on the three ingress routes.
4. Enter maintenance with `select private.chat_maintenance_transition(0, true, '<approved-change-uuid>');`; verify revision 1 and audit row.
5. Disable the captured active jobs and independently confirm no incumbent or external operations remain admitted.
6. Deploy and read back all 14 wrapped candidate routes. Preserve each required JWT mode.
7. Observe a real 24-hour legacy-capability drain. Reconcile every uncertain operation directly; do not age it out by assumption.
8. Require `private.chat_maintenance_storage_drain_state()` to show zero active, zero uncertain, zero unexpired signed grants and `ready=true`.
9. Apply the 12 files in order, one caller-owned transaction each, with `private.chat_maintenance_attach_candidate_tables(1)` before every commit.
10. Verify migration ledger, triggers, RLS policies, grants, function bodies/security, route readbacks, JWT modes and held worker states.
11. Reopen only with `select private.chat_maintenance_transition(1, false, '<approved-change-uuid>');` after `ready=true`; verify revision 2.
12. Restore only captured Cron pre-states, keeping independently disabled product gates disabled.
13. Build the exact staging app and run the two-phone diagnostic. Public read, versioned unread, reservation and diagnostic dispatch remain off; enable only after their separate evidence passes, with public-read sharing last.

Minimum readbacks:

```sql
select public.rpc_chat_maintenance_state();
select private.chat_maintenance_storage_drain_state();

select n.nspname, c.relname, t.tgname, t.tgenabled
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where not t.tgisinternal
  and t.tgname in ('a_chat_maintenance_v2_fence_write', 'a_chat_maintenance_v2_fence_truncate')
order by 1, 2, 3;

select jobid, jobname, schedule, active, md5(command) as command_digest
from cron.job
where jobname in (
  'push-notification-event-dispatch',
  'push-notification-event-retention',
  'moderation-evidence-retention',
  'profile-media-remediation-v1-2',
  'chat-attachment-retention'
)
order by jobname;
```

## Rollback and recovery boundary

- Before a migration transaction commits: issue `ROLLBACK`; verify the migration ID remains absent, the held revision remains 1 and the trigger catalog is unchanged.
- Before database activation: redeploy/read back the held source to the three ingress routes and retain maintenance. Restore an incumbent route only when its exact compatible artifact and JWT mode were captured and attested; no guessed rebuild is an acceptable rollback.
- Cron rollback: apply only the recorded `active` pre-state by captured `jobid`, then read back name, schedule, active flag and command digest.
- Unknown Edge deployment or Storage operation outcome: leave held, reconcile through provider/control-plane evidence and do not retry blindly.
- After a SQL commit: this packet contains no exact down-migration bundle. The safe options are continued hold plus reviewed forward repair, or an authorized database restore. Storage object bytes are outside database restore coverage.

Staging currently has daily physical database backups and no PITR recovery window. Storage bytes are excluded. **Do not enable the paid PITR add-on merely to execute this cutover.** The recommended posture is to wait for/read back the next completed daily backup, complete a logical restore rehearsal or explicitly accept the limited database rollback posture, and keep all Storage-mutating deletion paths held. PITR would improve database recovery granularity but would not solve Storage-byte recovery or external-writer attestation.

## Self-service credential closure — no Supabase enquiry

Do not contact Supabase for this cutover. Execute the following staging-only sequence and fail closed on any incomplete source or metadata readback:

1. Enumerate and retrieve every deployed staging Edge function, not only the fourteen candidate routes. Scan each complete source graph for direct or indirect access to the five protected Storage buckets. Disable or replace every unknown protected-Storage writer before continuing.
2. Create the named staging secret key `bmre_staging_cutover_20261128`. Supabase key names accept lowercase letters, digits and underscores. Never record or print its value.
3. Deploy the wrapped routes and intended workers with `BETWEENER_SUPABASE_SECRET_KEY_NAME=bmre_staging_cutover_20261128`; read back the deployment identities and JWT modes.
4. Read back that the staging app configuration uses an `sb_publishable_` key. Do not expose the key value.
5. Deactivate the legacy key pair and delete every secret key whose creation predates this cutover key.
6. Read back only key IDs, names, classes and status plus every deployed function identity. Values and hashes derived from values are forbidden in the receipt.
7. Enter/retain the maintenance hold, record the credential-revocation time and start the 24-hour legacy-capability drain from the later of hold entry and credential revocation.
8. Reopen only after `private.chat_maintenance_storage_drain_status()` reports `ready=true`, with zero active, uncertain or unexpired signed-grant operations.

Logs remain supporting evidence for operational review; credential revocation is the authority boundary for unknown or dormant pre-cutover holders.

## Staging-only authorization

- [ ] Product Owner accepts the daily-backup/no-PITR database recovery posture, or attaches a completed restore rehearsal.
- [ ] Product Owner confirms Storage bytes are excluded and Storage deletion/account-erasure paths remain held.
- [ ] Every deployed staging Edge function was completely retrieved and scanned; protected-Storage writers are wrapped, disabled or replaced.
- [ ] Named cutover key, publishable app key, legacy-key deactivation and deletion of all pre-cutover secret keys were read back without exposing values.
- [ ] Exact source, dependency, migration, Edge, Cron and rollback identities above are unchanged.
- [x] Hosted execution and Edge deployment are authorized only for `xsgzxadwuxuziubglvps` by the owner's current-session instruction at `2026-11-28T10:12:20.221Z`.
- [ ] Production `jbyblhithbqwojhwlenv`, add-on purchases, restores, phones, builds/OTA and unrelated gates remain unauthorized.

Authorization reference: ____________________  
Product Owner: ____________________  
Operator: ____________________  
Independent verifier: ____________________  
Approved UTC window: ____________________  
Signed UTC: ____________________

The manifest now records `hostedExecutionAuthorized=true` and `edgeDeploymentAuthorized=true` only for this staging sequence. Any scope expansion or production action requires separate authorization.
