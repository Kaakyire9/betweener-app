# Betweener 1.2.0 — mixed-version rehearsal

**25 November 2026 — full non-Connect/Live scope remains the target. Release blocked.**

This pass exercised synthetic data and reference source, not the installed store apps or hosted services. It identified concrete compatibility failures that must be solved without bypassing relationship security, image moderation or the user's chosen privacy model.

## PostgreSQL 17 Chat chain

A fresh local container with no network, host mounts or published ports applied the exact hash-matched relationship prerequisite and all 18 Chat migrations in order. Its schema was a retained **staging-derived synthetic fixture**, not a production schema. The local Supabase image reported PostgreSQL 17.6; it was not the identical hosted engine build. After all 18 migrations, the media suite passed **57/57** and the integrated suite **49/49**. These tests emitted 38 and 20 Realtime broadcast-partition warnings, respectively, so they do not prove Realtime delivery. [Final-state assessment and logs](../../.tmp/chat-120-final-state-pg17-20261125/assessment.md) · [Receipt and exact hashes](../../.tmp/chat-120-final-state-pg17-20261125/receipt.json).

The separate actual 1.1.1-shaped `UPDATE public.matches ... status = 'ACCEPTED'` failed with `permission denied for table matches` against a synthetic pending match after the chain. The recorded old client uses that direct operation; the new security boundary intentionally denies it. This is a **mixed-version release blocker**, not a reason to restore untrusted direct writes. The tested historical read-receipt replay returned zero on an already-read message; it does not establish a new receipt. No installed client, Auth service, real push, Edge deployment or device was exercised.

The earlier fresh run also applied the 18 migrations and passed the same two suites after migration 9; the final-state run above supersedes that limited placement. Both exact containers were stopped. [Earlier receipt](../../.tmp/chat-120-mixed-pg17-20261125/receipt.json).

## Old and new media and receipts

| Scenario | Local evidence | Meaning |
| --- | --- | --- |
| Existing photo/album shapes | **30/30** mocked candidate-finalizer and upload-transport tests passed, including legacy-shaped single/batch/album requests. | Wire-level compatibility only; mocked Storage and authority are not a full old-app or hosted integration test. |
| Candidate message/view-once modules | **85/85** tests passed with local SQLite and mocked transports. | Supports candidate behavior locally; does not establish installed 1.1.1 behavior. |
| Legacy encrypted view-once image | An exact-source-derived, unversioned 1.1.1-shaped fresh encrypted-image request returned **503 `encrypted_image_moderation_unavailable`**, with no message published. The 1/1 regression passes by confirming that denial. | New finalizer and unchanged old flow are incompatible under this test. Do not bypass image moderation or weaken encryption to make it pass. |
| Legacy delivery acknowledgement | An exact-source mock passed **3/3** checks: broad catch-up sends null IDs, exact Realtime acknowledgement sends message and peer IDs, and wrong-user/expired sessions are rejected client-side. | Corrects the broad simplification that the old client never acknowledges delivery. Its broad legacy signal and provider-derived legacy fields cannot automatically be treated as canonical recipient proof; a narrowly validated bridge remains unproven. |

[Commands, synthetic fixtures, file hashes and limitations](../../.tmp/chat-mixed-compatibility-receipt-20261125.md). Five key test/handler files match the isolated candidate; all transitive imports were not reverified. No conclusion about the installed store/OTA source follows.

## View-once privacy decision

The recorded 1.1.1 code encrypts the view-once media on the sender's device and sends ciphertext. The 1.2.0 candidate's new image flow instead uploads the photo to a server moderation bucket as plaintext; the server inspects it and then encrypts it. This is a material difference in who can access the image before encryption. Do not describe the latter as end-to-end encrypted from the sender's device. [Candidate client](../../lib/chat/attachments/view-once-pre-encryption-service.ts) · [Candidate finalizer](../../supabase/functions/chat-attachment-finalize/index.ts).

The owner chose encryption on the sender's phone. The local Chat screen now uses the existing ciphertext-only durable path for view-once images. The server still rejects that path: a new local test using real encrypted bytes and the recorded 1.1.1 encryption source confirmed the denial on the first attempt and retry, with no publication or mocked provider calls. The mock records moderation-event calls but does not model their actual database side effects. Do not fabricate a moderation approval or deploy this incomplete combination. A possible 1.1.1-runtime JavaScript bridge remains only a hypothesis: the exact store/OTA source, channel and available native modules are unverified; users who do not receive an update remain on the old flow. Existing queued ciphertext needs a separately safe disposition or reselection. A compatible uninspected-media policy and cross-version consumption still need design and device tests.

## Notification handoff

The current candidate takes a token snapshot before reserving delivery. An [offline JavaScript prototype](../../.tmp/push-handoff-prototype-20261125/README.md) uses a hypothetical one-time authority to return the current destination just before transport; **16/16** mocked tests cover retirement, rotation, account/session changes, duplicate takes and failures. A separate [PostgreSQL 16 synthetic authority](../../.tmp/push-handoff-db-prototype-20261125/README.md) observed real lock waits: rotation/session retirement before take suppressed stale bindings and two simultaneous takes produced only one winner.

These are test-only designs, not a deployed worker or actual production database contract. The SQL model places all relevant authority in one synthetic row; real token, session, user, event and Chat authorities span multiple resources. Both models demonstrate that retirement **after** the final take can occur before the provider call. Once an external send has begun, it cannot be assumed recallable. At-most-once take can also lose a notification if the response or send is uncertain. The design therefore does not establish zero post-logout delivery, 1.1.1 delivery, Expo issuer proof, all routes or a release-ready fix. Both local test servers were stopped; no real notifications were sent.

## Prerequisite reconciliation

A fresh metadata-only ledger comparison of the 27 **staging-plan** prerequisite IDs found 27/27 recorded in staging and 13/27 in production. The 14 absent production ledger IDs were `20260915125000`, `20260915130000`, `20260915131000`, `20260915133000`, `20260915134000`, `20260919120000`, `20260921120000`, `20260921123000`, `20260922100000`, `20260924230000`, `20260926110000`, `20261006150000`, `20261006170000`, and `20261028064220`. `20261006170000` corrects the **staging** push identity and is not automatically a production prerequisite. A ledger is not proof of effective objects or absence of manual application; none of these is an instruction to apply files wholesale. The inherited push provenance migration still revokes legacy registration and quarantines rows, so it cannot be blindly applied while promising unchanged 1.1.1 push.

## Next step

1. Design and locally test a trusted old-client match-acceptance compatibility path that preserves bilateral consent, and investigate whether the exact-message legacy acknowledgement can be safely distinguished from broad catch-up without inventing delivery proof.
2. Implement and locally verify the chosen on-device view-once encryption contract for old/new clients and queued ciphertext. Preserve authorization and immutable publication, inspect actual moderation-event and replay behavior, and represent images honestly as uninspected. Do not publish a 1.1.1 OTA or change provider settings as part of this investigation.
3. Move the notification handoff concept into a reviewed PostgreSQL 17 model using actual session/token/event authorities and real concurrent transactions; retain explicit uncertainty after handoff and the risk of lost notification. Separately resolve old-client push registration and delivery without promoting unverified tokens to verified.
4. Reconcile the production-specific schema and migration/Edge artifacts independently of this staging-derived fixture, then prepare a scoped staging-only proposal. Signed iOS/Android mixed-version testing, Realtime, real notification delivery, production store/OTA provenance and provider-boundary checks remain open.

No app product files, hosted database, deployed functions, OTA or provider sends were changed in this pass. Connect and Live remain outside release scope.
