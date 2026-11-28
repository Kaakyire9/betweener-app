# Connect encrypted call teardown and terminal packet origin

20 November 2026 UTC · Betweener Staging · Exact paired iPhone and Samsung voice call

**Verdict — The failure is downstream of the measured iPhone transmit boundary. The producer remains unidentified.** The receiver correctly rejects the eight unframed audio packets. Keep strict framing and the active-call warning. A cause-specific repair is blocked on packet provenance.

## Paired evidence

One physical V4/V4 call used source `e92e0f149205450b3ad580048dbe898fd0348c3d`. Both devices reported SFU E2EE active. The owner pressed End on the iPhone after confirming intelligible speech both ways. The trace’s 17 evidence fingerprints matched. The current local source audit is on `feature/betweener-live` at `efc49b4d058de10e49955975fb8dfa9b871858a3`. These are separate revisions. [Paired physical report](C:/Users/HP/Documents/Codex/2026-11-03/context-from-my-ide-setup-active/v1-validation-20261111/sender-origin-20261118/ios-app-integration/final-tx-bounded-20261120/one-call-report.txt) · [Paired analysis](C:/Users/HP/Documents/Codex/2026-11-03/context-from-my-ide-setup-active/v1-validation-20261111/sender-origin-20261118/ios-app-integration/final-tx-bounded-20261120/one-call-analysis.json)

| Boundary | Framed | Unframed | Where measured |
| --- | ---: | ---: | --- |
| iPhone final successful SRTP sends | 5,776 | 0 | Payload inspected immediately before SRTP protection, counted only when the lower transport send succeeded |
| Samsung SRTP-authenticated receive | 5,571 | 8 | After successful SRTP unprotection and before demux/E2EE processing |
| Samsung strict rejection | — | 8 | Every unframed receive case matched a strict `missing_magic` rejection by receiver RTP coordinates |

Closing counters were complete and unsaturated. The eight packets matched the same 80-byte diagnostic fixture on Samsung. Observed codec was Opus, PT 111, 48 kHz. The receive trace establishes that these bytes were unframed before the E2EE parser. Hop-level SRTP authenticity establishes the transport peer for that hop. Directional frame counts do not establish cross-SFU packet identities, and this evidence establishes no disclosure of conversation audio. [Paired report](C:/Users/HP/Documents/Codex/2026-11-03/context-from-my-ide-setup-active/v1-validation-20261111/sender-origin-20261118/ios-app-integration/final-tx-bounded-20261120/one-call-report.txt) · [Native boundary qualification](C:/Users/HP/Documents/Codex/2026-11-03/context-from-my-ide-setup-active/v1-validation-20261111/sender-origin-20261118/ios-app-integration/srtp-host-validation-20261120/srtp-validation-report.txt)

| Receiver PT | Sequence | RTP timestamp |
| --- | ---: | ---: |
| 111 | 7492 | 2535999870 |
| 111 | 7493 | 2536014708 |
| 111 | 7494 | 2536015699 |
| 111 | 7495 | 2536016660 |
| 111 | 7496 | 2536017621 |
| 111 | 7497 | 2536018582 |
| 111 | 7498 | 2536019543 |
| 111 | 7499 | 2536020504 |

Samsung post-unprotect observations span `07:25:36.080–07:25:36.207 UTC` on its clock. The strict rejections span `07:25:36.088–07:25:36.208 UTC`. Its retained application timeline records the fatal audio event while canonical state was still `ACTIVE` at version 5. Samsung first observed `ENDING` version 6 342 ms later. This is receiver-local order. Device clocks were unsynchronized, and the passive observer did not capture an SDK remote-End callback. [Samsung End-ordering review](C:/Users/HP/Documents/Codex/2026-11-03/context-from-my-ide-setup-active/v1-validation-20261111/sender-origin-20261118/ios-app-integration/remote-end-candidate-review-20261120/review-report.txt)

## Server corroboration

Exact Stream CID `betweener_connect:ebe9a738-36d6-4d1e-8b6a-b021ba35d10c`, provider session `fbf5bc86-2fb8-485c-863f-3f37ff1482c1`. After checking the project, I read only that exact call and its operation/status counts from Supabase Staging `xsgzxadwuxuziubglvps` in a read-only transaction. At `08:37:25.727486 UTC`, the database returned:

| Server evidence | Value |
| --- | --- |
| Created | `07:23:09.871612 UTC` |
| Accepted | `07:23:36.830219 UTC` |
| Connected | `07:23:43.593111 UTC` |
| Ended | `07:25:39.064418 UTC` |
| Canonical state | `ENDED`, version 7, `encryption_required=true`, reason category `provider_cleanup` |
| Provider jobs | `create` done, 1 attempt. `end` done, 1 attempt. `sync` done, 11 attempts. |

These timestamps anchor the provider request. `ended_at` and an End acknowledgement describe the control plane. They do not encode SFU last-forwarded time, RTP origin, or which event caused the receiver’s earlier state transition. The readback returned no actor IDs, media, credentials or provider error payloads. [Read-only staging receipt](../../.tmp/connect-terminal-packet-audit-20261120/staging-readback.json)

## End-to-end code review

| Layer | Finding |
| --- | --- |
| Admission and authority | The native owner fences the joined call against account and session changes. The matched stage call independently records E2EE required. Both paired endpoints acknowledged activation. [Native owner](../../features/connect/media/connect-native-owner.ts#L74) |
| Local retirement | Existing source fences SDK leave, requests subscriber closure, then starts publisher disposal before independently stopping capture and releasing tracks. SDK closure and provider End status do not prove final packets on a physical device. [Retirement order](../../features/connect/media/connect-native-owner.ts#L165) · [Publisher helper](../../features/connect/media/native-publisher-retirement.ts) |
| Provider control plane | The adapter validates scoped End with a matching call result or scoped absence, and explicitly reports media enforcement unverified. The webhook wakes reconciliation and does not prove RTP delivery or origin. [Stream adapter](../../supabase/functions/_shared/connect-stream-adapter.ts#L135) · [End acknowledgement](../../supabase/functions/_shared/connect-provider-end.ts#L23) · [Webhook](../../supabase/functions/_shared/connect-webhook.ts#L19) |
| Native receive and app warning | The strict patch drops and clears nonempty unframed data before key lookup. An active owner retires on the fatal encryption event. Suppressing this warning would hide a correctly handled fault. [Strict native patch](../../native-patches/stream-webrtc-145.17.0/strict-framing.patch) · [SDK failure path](../../features/connect/media/native-stream-sdk.ts#L73) |
| Separate controller race | The isolated closure-order candidate passed 137 scoped tests. It atomically presents closure when the canonical close is already known. The physical failure happened while the recipient still observed `ACTIVE`, so that candidate correctly keeps the interruption warning and cannot fix these packets. It was not applied to this workspace. [Candidate review](C:/Users/HP/Documents/Codex/2026-11-03/context-from-my-ide-setup-active/v1-validation-20261111/sender-origin-20261118/ios-app-integration/remote-end-candidate-review-20261120/review-report.txt) |

Current workspace validation passed 77 of 77 offline tests for encrypted hang-up, peer ending, provider boundary and termination, and webhook identity. These are host checks. No new physical call, build, deployment or product-code change was made. [Test command and counts](../../.tmp/connect-terminal-packet-audit-20261120/scoped-regressions.json) · [Full output](../../.tmp/connect-terminal-packet-audit-20261120/scoped-regressions.log)

## Missing server-side evidence and repair decision

The earlier ten exact-call Stream GETs returned call, session and participant analytics for the **19 November** call without packet mappings. Stream’s documented attendance and participant metrics help locate sessions and measure track quality. They supply no documented ingress-to-egress mapping for these eight tuples. A new read of those metrics would not produce the needed attribution. [Retained provider evidence](C:/Users/HP/Documents/Codex/2026-11-03/context-from-my-ide-setup-active/v1-validation-20261111/sender-origin-20261118/ios-app-integration/packet-mapping-20261119/provider-packet-evidence.json) · [Stream attendance API](https://getstream.io/video/docs/api/analytics/call-attendance/) · [Stream participant metrics](https://getstream.io/video/docs/api/analytics/participant-metrics/)

The narrow next request is for Stream’s SFU/WebRTC team to map each of the eight receiver tuples to its subscriber egress and original publisher ingress, or explicitly classify it as internally generated with no ingress counterpart. Ask for track/transport IDs and header rewrites, framing classification, relevant E2EE policy, and SFU-clock End, unpublish, drain and last-forwarded events. If no record exists, distinguish unavailable telemetry from expired retention. Exclude payloads, recordings, participant identifiers, IPs, keys and credentials. The retained hold applies to contacting Stream. The request has been prepared locally and has not been sent. [Unsent metadata-only request](../../.tmp/connect-terminal-packet-audit-20261120/stream-sfu-request-unsent.txt) · [Retained support hold](C:/Users/HP/Documents/Codex/2026-11-03/context-from-my-ide-setup-active/v1-validation-20261111/sender-origin-20261118/ios-app-integration/packet-mapping-20261119/friend-review-and-email-hold-20261119.json)

| Trace evidence obtained | Cause-specific correction |
| --- | --- |
| No ingress counterpart, or framed ingress with unframed SFU egress | Correct the exact provider generation or rewriting path and enforce its E2EE policy before media is sent. |
| A matching unframed ingress from an identified upstream track or transport | Repair that track’s sender encryption/packetization or its proven routing error. Preserve the receiver’s strict rejection. |
| Framed SFU egress with a matched unframed post-unprotect receiver observation | Compare the transport and receive boundaries for that packet and correct the evidenced mutation before E2EE processing. |
| No retained mapping | Seek an approved, jointly instrumented staging capture with SFU provenance enabled. Keep the current state blocked until there is evidence. |

After a cause-specific repair, qualify both physical End directions on exact signed artifacts. Require no unframed terminal media on normal End, clean teardown, and unchanged fatal drop and warning behavior for a separately exercised active-call framing failure. Keep the controller-race correction independently qualified.
