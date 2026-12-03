# BMRE 2.0 staging device-test packet — 29 November 2026

**3 December Secure View Once Phase 1 update:** Staging now includes only the exact Secure View Once migration and the exact `chat-attachment-finalize` v86 and `chat-attachment-consume` v58 graphs pinned in the [staging-only package](secure-view-once-phase1-staging-package-20261203.json); both routes retain gateway JWT verification. The byte-equivalent `development120` Android and iOS archives contain `expo-screen-capture` 57.0.4 and are pinned at tree SHA-256 `ebcaa97cc1f46256671f6aa3024b6d52532614c6a45e5f751caf2f0d53444b98`. Android build `d7d024e5-b13a-432a-80a5-0629e3753489` and iOS build `05119d79-d16b-4988-918c-c0ea0cc8c11d` both finished successfully. Install only these matching native builds before running the Secure View Once device matrix; the prior 29 November binaries do not contain the required capture-protection module.

**1 December public-read pilot update:** The Gold public-read path is now armed only when the JavaScript runtime has both `EXPO_PUBLIC_ENVIRONMENT=development` and `EXPO_PUBLIC_CHAT_PUBLIC_READ_REPLAY_ENABLED=true`. The `development120` EAS profile and its dedicated Metro launcher supply both values; production and all other profiles remain off by default. This update postdates the EAS source archives recorded below, so the installed development clients must load the current verified Metro bundle before the public-read test. Each disposable staging account must still explicitly choose **Confirm turn on** in Chat privacy. No account is opted in automatically, and a submitted request is not Gold evidence until the sender receives the canonical server projection.

**Verdict after the hosted reopen and EAS build: READY FOR CONTROLLED INSTALLATION AND STAGING DEVICE TESTS, NOT YET A DEVICE PASS OR PRODUCTION RELEASE.** The real drain, exact staging SQL application, forward ACL repair and revision-2 reopen completed on `xsgzxadwuxuziubglvps`. The exact Android and iOS `development120` builds finished successfully from the frozen commit. This packet does not authorize an OTA, production change, account deletion, moderation-retention activation, provider change or use of real user data. Device execution begins only after each installed identity is recorded below.

## What is qualified locally

- The staging manifest pins 12 SQL migrations, 14 current Edge source graphs, the held artifact and the current Edge configuration. Its verifier fails on SQL, source-graph, configuration or JWT-mode drift.
- The privileged Storage-writer inventory is closed for the checked-in repository.
- Maintenance/cutover and hard-off gate tests pass.
- Queue ordering, account-switch containment, canonical receipt/private-unread logic and sender-encrypted view-once tests pass locally.
- Public-read replay is enabled only for the explicit `development120` staging pilot and still requires per-account opt-in. The versioned private-unread list and media reservation remain disabled. Connect, Live and native Connect incoming remain disabled in `development120`.

This is source and synthetic evidence. It is not a provider-built Edge artifact, native build, installed-client or two-phone result.

## Completed hosted gate and mandatory pre-build readback

The hosted checkpoint completed as follows:

- Pre-reopen readback at `2026-11-29 12:11:44.919124+00`: revision 1 held, real drain `ready=true`, active 0, uncertain 0 and unexpired grants 0.
- Reopen change ID `66b0a979-89e9-4f9d-a6be-0d8859b659f6`: revision 1 to revision 2.
- Post-reopen readback at `2026-11-29 12:12:50.066092+00`: `held=false`, revision 2, zero operation-ledger blockers, all 12 base migrations plus repair `20261129114706`, 44/44 maintenance triggers `ENABLE ALWAYS`, and the private receipt function denied to `anon`, `authenticated` and `service_role`.
- Jobs 12, 13 and 17 active with their reviewed command digests; moderation job 15 inactive; no `chat-attachment-retention` Cron job.
- All 14 expected Edge routes active at their reviewed versions and JWT modes. `chat-attachment-retention` remains gateway-JWT-off and handler-authenticated.
- Health advisors returned zero findings. The `12:12:00`–`12:15:30 UTC` aggregate-log window contained zero error-text and zero HTTP 5xx entries; jobs 12 and 17 completed successful post-reopen runs.

The mandatory pre-build readback was repeated at `2026-11-29 14:45:51.263972+00`. The project was `ACTIVE_HEALTHY` on PostgreSQL 17.6.1; maintenance remained open at revision 2; active, uncertain and unexpired-grant counts remained zero; all 13 expected migrations and all 44 `ENABLE ALWAYS` triggers were present; jobs 12, 13 and 17 were active; job 15 was inactive; no `chat-attachment-retention` Cron job existed; and the private receipt function remained executable only by `postgres`. All 14 exact Edge routes were active with their reviewed JWT modes. Health advisors remained empty. From `14:45:00 UTC` through the readback, aggregate Edge, Function and PostgreSQL logs contained zero HTTP 5xx, zero function error-text and zero PostgreSQL `ERROR`/`FATAL`/`PANIC` entries. Existing broad security and performance advisor backlogs remain separate work and are not represented as cleared by this packet.

## Final local build-source gates

The exact working source and refreshed dependency tree passed the following before source freeze:

- React Native/Jest: **101/101 suites, 574/574 tests**.
- Node regression runner: **375 suites, 3,668/3,668 tests**, with external networking denied and required disposable Docker fixtures removed.
- The full `test:logic` chain passed, including Chat, Vibes, Intent, liveness, Circle readiness, Live, push and admin-operation groups.
- Root TypeScript, Studio TypeScript/build, Program Audio check/test, and Program Compositor check/test/build passed.
- ESLint passed with `--max-warnings 0`; Expo Doctor passed **21/21**; `expo install --check` reported the Expo SDK 57 dependencies compatible.
- All eight maintained `patch-package` patches applied cleanly.

Compatible dependency updates were applied within the current Expo SDK 57 and package-version ranges. Major upgrades, Expo SDK 58, React Native 0.88 and intentionally exact-pinned provider/native packages remain deferred because they require a separate native migration and device qualification; they are not silently included in this build.

EAS environment `preview` was read back without recording values. `EXPO_PUBLIC_SUPABASE_URL` resolved to the exact staging origin, the client key used the `sb_publishable_` class, and the Android/iOS Firebase file variables were present. No legacy service-role key or Stream client key was accepted as staging client configuration.

The exact Android and iOS EAS input archives are pinned by [the source manifest](bmre-2-0-eas-source-manifest-20261129.json). Both archives contain 1,872 files and 109,963,694 bytes and have the same canonical tree SHA-256, `fe6fdd9ae28d19f68532cd4eea72f8695355ac26e58501316a2a1398607485c1`. The archive-content baseline is commit `36c289ec569204cbdd63249315241264cc55c58d`; the submitted EAS source commit is `ebff5c95a8408cad41f2d6bf1f51e3e3951868c1`.

EAS accepted both builds from exact source commit `ebff5c95a8408cad41f2d6bf1f51e3e3951868c1`. Android build `08e03fd6-ee4d-4895-b31f-38fe095b927a` finished at `2026-11-29 16:01:41.654 UTC` with fingerprint `ad9d75d0e4fc1c66f4f672b79c384c93e8446e8d`. iOS build `a459fde0-b7c4-4b72-ad9c-531bb0d4b83d` finished at `2026-11-29 15:34:11.615 UTC` with fingerprint `47467ed74f97e9fbf7ce3e96560d1759686a5869`. Both report app version `1.2.0`, native build version `1`, runtime `1.2.0`, SDK 57, internal distribution, profile `development120`, channel `development-120-no-connect-live` and app identifier `com.aduboffour.betweener.staging`. The Android Gradle build completed successfully; its emitted warnings were dependency/compiler deprecations and did not fail the build.

Before submitting either EAS build, stop unless all of these still pass:

1. The exact target is staging project `xsgzxadwuxuziubglvps`; production `jbyblhithbqwojhwlenv` is out of scope.
2. Maintenance is open at revision 2, with zero active or uncertain operations and zero unexpired grants. `ready=false` is expected while the system is open and must not be treated as a drain failure.
3. All 12 base migrations and forward repair `20261129114706` are present; all 44 maintenance triggers remain `ENABLE ALWAYS`.
4. Jobs 12, 13 and 17 are active with unchanged names, schedules and command digests; job 15 remains inactive; no `chat-attachment-retention` Cron job exists.
5. The private receipt function remains unavailable to `anon`, `authenticated` and `service_role`.
6. All 14 expected Edge routes and JWT modes match the current staging manifest.
7. EAS preview variables resolve to the staging URL and a publishable client key without revealing its value. Required Firebase file variables are present for both platforms.
8. The exact source archive, dependency lockfile, app configuration and build profile are frozen and hashed after the final tests and commits.

Any mismatch stops build submission and device testing. Re-entering maintenance or changing a hosted worker requires separate authorization.

## Exact test build

Use only EAS profile `development120`:

- app ID `com.aduboffour.betweener.staging`
- channel `development-120-no-connect-live`
- runtime/app version `1.2.0`
- staging Supabase project `xsgzxadwuxuziubglvps`
- Connect Off
- Live Off
- native Connect incoming Off
- public-read replay staging pilot On; per-account sharing remains Off until explicitly confirmed
- staging text-maintenance bypass absent
- iOS EAS builder image `sdk-57`

Record the build ID, source commit/manifest, runtime version, update ID if present, device OS versions and installed app version before testing. A Metro bundle or source hash alone is not installed-client provenance.

### Build and installation receipt

The following fields are mandatory and must be completed from the EAS readback and the installed applications before device execution:

| Evidence | Android | iOS |
|---|---|---|
| EAS build ID | `08e03fd6-ee4d-4895-b31f-38fe095b927a` | `a459fde0-b7c4-4b72-ad9c-531bb0d4b83d` |
| EAS status/artifact | [FINISHED / APK](https://expo.dev/artifacts/eas/FJrkrKEb0Hx6NCYB0n4wnV3s2bbtm3obqTeWjyh1uY4.apk) | [FINISHED / IPA](https://expo.dev/artifacts/eas/17LsAYWn32vb7C5W5BSxi1msDywDptqWPOUayucv8Yg.ipa) |
| Source commit | `ebff5c95a8408cad41f2d6bf1f51e3e3951868c1` | `ebff5c95a8408cad41f2d6bf1f51e3e3951868c1` |
| EAS archive manifest SHA-256 | `fe6fdd9ae28d19f68532cd4eea72f8695355ac26e58501316a2a1398607485c1` | `fe6fdd9ae28d19f68532cd4eea72f8695355ac26e58501316a2a1398607485c1` |
| App/build/runtime version | `1.2.0` / `1` / `1.2.0` | `1.2.0` / `1` / `1.2.0` |
| Build profile/channel | `development120` / `development-120-no-connect-live` | `development120` / `development-120-no-connect-live` |
| Native app ID | `com.aduboffour.betweener.staging` | `com.aduboffour.betweener.staging` |
| Builder image | EAS profile default for SDK 57 | `sdk-57` |
| Installed version/build/device OS | Not installed | Not installed |

Do not convert a successful cloud build into device approval. Installed version/build identities and device OS versions are recorded only after each artifact is installed on the intended test phone.

## Two-phone test matrix

Use disposable staging accounts and disposable content only.

### 1. Admission and ordinary text

1. Send one text Android to iPhone and one iPhone to Android while both are online.
2. Verify one canonical message per stable ID, correct ordering and no duplicate after refresh/restart.
3. Put the sender offline, enqueue two texts in one conversation and one in another, reconnect, and verify per-conversation order plus cross-conversation progress.
4. Interrupt the app after submission but before the response, restart, and verify same-ID reconciliation rather than a duplicate send.

Expected: text sends converge once, retries preserve stable identity, and maintenance errors remain retryable without deleting queued work.

### 2. Receipts and unread privacy

1. Verify canonical delivery only after server evidence.
2. Open the conversation on the recipient and verify private-seen/unread behavior across restart and reconnect.
3. On both disposable staging accounts, open Chat privacy and explicitly choose **Confirm turn on** from a freshly loaded server preference revision.
4. Send a new text in each direction. Keep each message visibly open on the recipient long enough to qualify, then verify the sender changes to Gold/Read only after canonical server evidence arrives.
5. Turn sharing off on one recipient, send and open another new text, and verify that sender never receives a new public Read/Gold state while private seen/unread behavior still works.
6. Repeat one enabled read while the recipient is offline, then reconnect without changing the preference. Verify replay publishes only after the current preference revision and generation are revalidated.
7. Change the preference on the recipient before reconnecting and verify the older offline observation is withheld rather than promoted.

Expected: private seen and legacy-compatible private unread continue to work. Gold appears only from canonical public evidence when sharing was enabled both at read time and synchronization time. Unknown, stale, changed or disabled preference evidence remains non-public. The versioned unread overlay remains Off.

### 3. Account retirement boundary

1. With no pending native permission prompt, enqueue disposable account A work, switch to B before a delayed result settles, and verify A data never appears under B.
2. Exercise A to B to A only as an observation test. Stop immediately on cross-account publication, queue replacement or stale UI state.

Expected: the tested A to B interleaving is contained. A to B to A, cross-runtime locking and already-submitted native/network side effects are not release-qualified by this packet.

### 4. Ordinary media and recovery

1. Send one photo, one small album and one voice note in each direction.
2. Interrupt one upload/finalizer response and verify retry/reconciliation does not publish twice.
3. Verify staged sources are retained on an uncertain result and that no unrelated local file is removed.

Expected: canonical media publication or a clear retryable/uncertain state; never silent loss or duplicate publication.

### 5. Sender-encrypted view-once

1. Confirm prepared/uploaded bytes are ciphertext and plaintext is not placed in Storage.
2. Exercise identity-checked retry of an already committed disposable item.
3. If new encrypted publication returns `encrypted_image_moderation_unavailable`, treat that as the expected safe block, not a failure to bypass.
4. For an already published encrypted fixture, verify exact-recipient open, one-time consumption and denial to an unrelated account.

Expected: encryption and replay safety pass; do not claim general new view-once publication unless moderation and deployed policy are separately qualified.

### 6. Post-reopen containment

1. Confirm the three ingress routes accept the bounded disposable Chat operations while revision 2 is open.
2. Confirm a retryable client-side failure retains queued work and reconciles by stable identity after reconnect.
3. On an unknown deployment, database or Storage outcome, stop the test and reconcile; do not retry blindly or re-enter maintenance without authorization.

## Abort conditions

- Maintenance is held, its revision is not 2, or any active, uncertain or unexpired-grant count is nonzero.
- Any of the 12 base migrations or repair `20261129114706` is absent, or any maintenance trigger is weaker than `ENABLE ALWAYS`.
- Any Edge source/JWT mode differs from the manifest.
- Job 12, 13 or 17 is inactive, job 15 is active, or any reviewed command digest changes.
- Any protected Storage writer is unclassified, unwrapped or uses a retired credential.
- A queue item changes owner, duplicates, disappears after an uncertain outcome, or publishes after retirement.
- Plaintext view-once bytes are observed at the upload boundary.
- Connect or Live initializes, or the build uses the wrong project/app/channel.
- A test requires account deletion, real user content, production data or restoring a disabled worker.

## Release interpretation

Passing this packet qualifies a bounded staging test of the enabled BMRE core: durable send/retry, canonical delivery, explicit-opt-in public Read/Gold, private seen/unread compatibility, ordinary media recovery, sender-encrypted view-once safety and held-cutover behavior. It does not enable public-read replay in production, the versioned unread overlay, media reservation, account deletion, Connect or Live, and it does not authorize production.
