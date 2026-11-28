# Betweener message delivery and receipt engine audit

Audit date: 25 November 2026. Scope: current working tree, selected staging and production database catalogs and Edge Function metadata/source, and safe local tests. No hosted data or configuration was changed; no messages were sent during this audit. Gold remains the selected read-receipt colour. This is an assessment, not an implementation or deployment plan authorization.

## A. Executive summary

**Verdict: partially reliable; not yet demonstrated to meet the intended mature messaging standard.** The existing design has valuable durable outbox, idempotency, recipient acknowledgement, monotonic merge and ordered reconciliation components. Earlier two-phone staging tests confirmed delivery of a queued GIF and subsequent text after a temporary staging-only unblock; they also reproduced an Android-to-iPhone text that remained neutral after the recipient kept it visible. The exact failed step for that text has not been isolated. A staging diagnostic was prepared before this audit; it was not used during this read-only audit.

The most immediate release concern is compatibility: the current 1.2.0 workspace expects a generation/ordered-mutation admission path and canonical receipt backend that the present production catalog does not provide. A local regression explicitly exercises fail-closed admission for a missing feed. This does **not** establish that installed 1.1.1 apps are broken: their exact shipped JavaScript and OTA provenance were not verified here. Production also has a client-executable privileged conversation-summary writer with no participant check; staging currently revokes that direct access. See R01 and R02.

The displayed gold check is generally a projection of canonical read state for ordinary text. A missing gold tick can therefore result from an acknowledgement never being persisted or an update not being reconciled; this particular device failure remains unproven. Separate verified UI defects concern a neutral-coloured failed text indicator, a view-once-specific gold path, and a memo comparator that omits theme inputs. Do not change gold as a remedy for receipt transport problems.

**Recommended next step:** implement and locally test the smallest fixes for the confirmed admission/compatibility, authorization and read-acknowledgement gaps, then deploy only a reviewed, scoped compatible staging candidate and run a controlled two-phone matrix. That work is outside this audit. Keep production release gated on concrete compatibility, privacy and delivery evidence, not on cosmetic perfection or arbitrary dates.

### Evidence boundaries and provenance

- Working tree: `C:\Projects\betweener-app`, Git HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`, with extensive existing tracked and untracked changes. HEAD alone does not identify the audited tree. Workspace code, the isolated 8085 development snapshot, hosted functions and installed apps are distinct artifacts; no clean release commit or exact installed JavaScript hash was established.
- Hosted catalog checks were read-only against staging `xsgzxadwuxuziubglvps` and production `jbyblhithbqwojhwlenv`; no private conversation rows, content, credentials, storage objects, live sends or exploits were inspected. Selected deployed function code and Edge Function metadata were examined.
- Earlier owner-reported staging results are device observations, not tests performed in this audit. The owner approved the timestamp appearance on Android and selected gold after comparing the designs. A single new Android-to-iPhone text was reportedly fully visible for 15 seconds without a gold update.
- Local fixture results below demonstrate specific code contracts under mocked or local SQLite conditions. They do not demonstrate real device restart, network interruption, provider delivery, deployed RLS exploitation, or complete production readiness.

## B. Existing architecture and actual lifecycle

```mermaid
flowchart LR
  S[Sender composer] --> A[Atomic SQLite message and outbox]
  A --> W[Account-scoped outbox worker]
  W --> G[Guarded send or attachment finalizer]
  G --> DB[(Supabase messages and attachment state)]
  W -. ambiguous response .-> Q[Lookup same sender and client ID]
  Q --> DB
  DB --> RT[Realtime / push wakeups]
  DB --> FEED[Ordered per-owner mutation feed in staging]
  RT --> FEED
  FEED --> L[(Recipient or sender SQLite projection)]
  DB --> D[Recipient sync: acknowledge delivered]
  L --> V[Visible message, focus, foreground and dwell]
  V --> P[Private seen record]
  P --> R[Public read acknowledgement, subject to preference]
  D --> DB
  R --> DB
  DB --> FEED
  FEED --> UI[Message row and conversation badges]
```

`components/chat/ChatScreen.tsx` connects the composer, viewability and message rows. `lib/chat/outbox/chat-outbox-service.ts`, `chat-outbox-dispatch.ts` and `lib/chat/local/chat-repository.ts` implement local enqueue, identity-bound dispatch and retries. Text/expression guarded sends go through `supabase/functions/private-message-guard-send`; attachments use their own preparation, upload and `chat-attachment-finalize` contract. `lib/chat/delivery-receipts.ts` acknowledges received envelopes and visible reads. `lib/chat/sync/chat-owner-mutation-sync.ts`, `components/ChatRealtimeHydrator.tsx` and local SQLite synchronize authoritative changes. `lib/chat/message-state.ts`, `canonical-receipts.ts`, list model and `components/chat/MessageRowItem.tsx` project UI state. The running app also has notification routing and push code; push submission is not delivery acknowledgement.

**Read policy in the audited workspace:** a peer-authored, non-system, non-deleted canonical UUID message without a canonical read timestamp must be viewable, the conversation focused, app foregrounded, network ready and current account/thread scope valid; it must remain eligible for the 700 ms dwell before the private-seen call and public read RPC. The FlashList configuration uses 50% of the viewport for partially visible items; fully visible items count as viewable. This is a product-level visibility signal, not proof of human comprehension. See `ChatScreen.tsx:1681,5252-5298,7688-7713` and `delivery-receipts.ts:23-55`.

**Authority and potential disagreement:** local SQLite owns pending transmission and local presentation; `messages` owns server persistence plus staging `recipient_delivered_at` and `recipient_read_at`; legacy `delivered_at`, `read_at` and `is_read` coexist; private per-owner seen records, per-owner mutation events, conversation summaries, local caches, Realtime notifications and OS badges are additional representations. Staging separates private unread clearing from the public read preference. Summaries may therefore disagree temporarily when a private-unread override cannot be fetched. A Realtime event is a wakeup, not proof that every durable change was applied.

### Lifecycle semantics in the current design

| Intended state | Ownership, evidence and UI | Recovery and qualification |
|---|---|---|
| Pending | Local message and durable outbox created atomically; queued clock. | SQLite-backed across app restart by design; real restart and local-disk failure need device tests. |
| Sending | Claimed in-flight outbox attempt or media phase; sending/clock indicator. | Interrupted or ambiguous guarded attempts are reconciled by client identity before another send. |
| Retrying | Retry count and `nextRetryAt` in local outbox; backoff or reconciliation-only. | 5 s to 1 h capped delays, ordinary limit 48 and media 6; safe recovery is not proven for every failure or device. |
| Sent | Canonical server message accepted/recovered and local row settled; single neutral check. | Unique sender/client ID in both hosted catalogs helps prevent duplicates when ID is reused. Full coverage of all media and legacy paths is unverified. |
| Delivered | Recipient sync fetches an eligible persisted envelope and calls acknowledgement; canonical timestamp is sender proof. | Means at least one eligible recipient client acknowledged the envelope; attachment bytes may still be unavailable. No per-device/all-devices guarantee is demonstrated. |
| Read | Eligible client records private seen and submits public acknowledgement; staging shares only if allowed by preference. Double gold check follows canonical read projection for ordinary messages. | Does not prove comprehension. Public privacy opt-out may leave the sender at Delivered while local unread clears. See R03–R05 and R09. |
| Failed | Permanent/exhausted ordinary cases and missing media source can become failed; UI supports retry/cancel. | A text-row colour defect is R09. Some uncertain outcomes deliberately remain reconciliation-only rather than falsely failed or sent. |
| Cancelled | Explicit cancellation paths exist for queued operations. | Race handling has local fixture coverage; do not infer remote cancellation of an already committed send. |

Statuses are not one universal state machine: local attempt and retry state, confirmed canonical receipts, legacy fields, private seen and summary projections have separate lifetimes. That separation is useful, but requires explicit translation and repair when representations diverge. See `lib/chat/outbox/chat-outbox-service.ts:92-106,696-746,960-1071,1143-1250`; `lib/chat/local/chat-repository.ts:1966-2070`; and `lib/chat/message-state.ts:126-165`.

## C. Strengths worth preserving

1. Atomic local enqueue ties optimistic message and outbox write together; a failed durable enqueue is covered by a current local draft-retention fixture. Previous account-switch and enqueue concerns have local identity/session-generation guards and fixtures, so should not be reported as unchanged current defects without a fresh reproduction.
2. Stable client message IDs, sender/client uniqueness in both hosted catalogs, and lookup-before-retry of ambiguous sends address the classic committed-but-response-lost case. Idempotency still depends on every path retaining the same ID and correctly honoring the server contract.
3. Staging acknowledgement authenticates the recipient, checks the pair and exact messages, uses server time and `COALESCE`, and makes read imply delivered. Private seen is separate from public receipt sharing. SQL protects canonical receipt fields from arbitrary client changes. See `supabase/migrations/20261119124000_chat_canonical_receipts.sql` and the deployed staging function catalog.
4. The ordered owner mutation feed, generation scope, transactional local projection/cursor and Realtime wakeups form a useful recovery foundation; they should be advanced rather than replaced with new infrastructure.
5. Canonical receipt merge preserves stronger evidence in several local paths. Sender state is not established by presence or push-provider acceptance in the reviewed canonical delivery path.
6. Current UI has meaningful accessibility labels on standard receipt icons, and the founder has physically selected the gold styling. Preserve these while testing all variants.

## D. Weakness register

Severity describes product impact, not proof of exploitation. **Confirmed** refers to the identified source/catalog behavior; observed device failure is specifically labeled. All corrections below are proposals only.

### R01 — P0: candidate and production backend are incompatible

- **Affected:** workspace admission and owner mutation sync; production database.
- **Actual / expected:** current client probes `rpc_chat_mutation_page` for normal admission and fails closed when the feed is missing; Chat can show the paused state. Production catalog lacks this RPC, canonical recipient columns and acknowledgement RPC, while staging has them. A client rollout must have a compatible authenticated backend or a deliberately supported backward-compatible mode.
- **Evidence:** `lib/chat/sync/chat-owner-mutation-sync.ts:171-186,254-259`; `lib/chat/sync/chat-generation-admission.ts:245-278`; `app/(tabs)/chat.tsx:111`; missing-feed fixture `__tests__/chat-owner-mutation-sync.regression.test.cjs:349-358`; read-only hosted catalogs. Production also lacks `recipient_delivered_at`/`recipient_read_at`. Column-select fallback alone does not supply authoritative receipts, and the delivery scan/RPC still expect newer backend capabilities.
- **Root cause / impact:** incompatible deployment contracts; a current-candidate production rollout can pause chat or lack canonical receipts. The exact production release artifact is not frozen and this was not run against production accounts. Existing 1.1.1 behavior remains unverified.
- **Correction / verification:** freeze candidate and baseline; develop and locally test a compatibility matrix, then stage a reviewed scoped backend/client sequence with rollback and 1.1.1/1.2.0 upgrade tests before any release.

### R02 — P0: production privileged summary writer lacks participant validation

- **Affected:** production `public.upsert_chat_conversation_summary_from_message` and `refresh_chat_conversation_summary`.
- **Actual / expected:** production catalog shows SECURITY DEFINER functions executable by `anon` and `authenticated`; the upsert reads a supplied message and accepts supplied owner/peer IDs without checking they are its participants. A privileged summary writer should be internal or authenticate and validate the exact pair and message. Staging direct EXECUTE is revoked for these functions.
- **Evidence:** read-only `pg_get_functiondef`, function grants and role catalog checks in each deployed catalog; the production function owner is `postgres` with `BYPASSRLS`, and `anon` has usage on `public`. Relevant prior source baseline: `supabase/migrations/20260713034644_remote_production_baseline.sql`. The summary table itself has RLS and no direct authenticated SELECT/INSERT grant; that is counterevidence against assuming an unrestricted direct table read.
- **Root cause / impact:** broad function privilege plus missing pair validation creates an authorization/corruption risk when required identifiers and API exposure are available. No production function was invoked to exploit this; data exposure or an incident is not established.
- **Correction / verification:** review exposed function grants and internal callers; scope/revoke direct execution or enforce authorization without breaking trigger paths, then verify with isolated negative-role and participant tests and a reviewed compatibility rollout.

### R03 — P1: visible read retries can stop permanently for a stable screen

- **Actual / expected:** after an initial attempt and two retries, failure stops until another focus, visibility, network or lifecycle trigger. A still-visible eligible read should eventually reconcile after a recoverable failure without requiring the user to reopen the app.
- **Evidence:** `components/chat/ChatScreen.tsx:5252-5298`; confirmed source path. The latest two-phone failure is observed but not tied to this branch.
- **Impact / correction:** read may stay neutral despite an open conversation. Use an account/thread-scoped, bounded and coalesced acknowledgement worker with transient/permanent classification and backoff; cancel on scope change, honor visibility and privacy. Test eventual recovery, offline, permanent denial, repeated events and resource bounds.

### R04 — P1: a zero-change acknowledgement is treated as success

- **Actual / expected:** `acknowledgeChatReceipts` returns true for any error-free RPC response and discards its changed count; `ChatScreen` then marks the item locally acknowledged. Staging RPC can return zero for already acknowledged, privacy conditions, hidden/ineligible/mismatched messages, or unchanged rows. Zero alone cannot distinguish success from a condition requiring reconciliation.
- **Evidence:** `lib/chat/delivery-receipts.ts:35-55`, `ChatScreen.tsx:5271-5288`, deployed `rpc_ack_chat_receipts` definition and `supabase/migrations/20261119124000_chat_canonical_receipts.sql:300-345`.
- **Impact / correction:** a visible message can stop being reconsidered without proof that its public read was persisted; zero is also valid for idempotency and privacy. Introduce a safe outcome contract or authorized reconciliation that distinguishes already applied, privacy suppressed, ineligible and transient failure. Never force a public read or retry indefinitely. Device-specific causation remains unverified.

### R05 — P1: delivery/read recovery and live propagation are not qualified end to end

- **Actual / expected:** staging device reports a newly visible text remained neutral; earlier some receipts updated only after refresh. Staging aggregate inspection from prior work showed recent delivered texts without canonical read timestamps, but cannot identify the tested message. Workspace Realtime/feed wakeup and rechecks are present; exact 8085 snapshot differs from workspace in some sync code.
- **Impact / root cause:** potentially missing visibility, RPC, read persistence, event wakeup or projection. None is proven for that message. A durable server record plus bounded reconciliation should repair missed events without restart.
- **Correction / verification:** run one controlled, content-free, stage-by-stage two-phone test on an exactly identified candidate; inspect visibility, private seen, acknowledgement outcome, authoritative read and sender projection separately. Repeat reverse direction, reconnect, navigation, restart and two devices per account before claiming repair.

### R06 — P1: global outbox head-of-line hold and uncertain ordering

- **Actual / expected:** staging maintenance preflight fails closed when its RPC is missing and a held first item breaks the flush; a queued GIF was observed holding later text until the isolated staging-only expression workaround was loaded. Separately, the due query excludes backoff-held items and the worker can continue after a failure, so strict per-conversation ordering across ambiguous sends is not established.
- **Evidence:** `lib/chat/chat-maintenance.ts:10-36`; `lib/chat/outbox/chat-outbox-service.ts:2793-2847`; `lib/chat/local/chat-outbox-query.ts:5-27`; earlier owner-confirmed staging delivery. Workspace opt-in is text-only; the isolated 8085 expression exception is not release code.
- **Impact / correction:** one hold can starve later work, including other conversations; permitting later work without resolving ambiguity can reorder a conversation. Use a real, supported maintenance contract, per-conversation sequencing and independent scheduling; preserve original IDs and do not discard uncertain sends. Test outage, holds, multiple threads and ambiguous commit. Production occurrence not demonstrated.

### R07 — P1: unresolved outcome can remain queued indefinitely

- **Actual / expected:** exhausted or irreconcilable guarded attempts can enter reconciliation-only with repeated deferral and no established terminal resolution. Avoiding false Sent is correct, but users also need eventual recovery or an actionable, truthful disposition.
- **Evidence:** `lib/chat/outbox/chat-outbox-service.ts:1013-1022,1143-1176,1225-1228`; local source behavior, not proven data loss.
- **Correction / verification:** persist uncertainty, surface a non-deceptive action/status and measure age; reconcile under bounded policy without creating a duplicate. Exercise server-committed/lost-response, server-unavailable, restart and simultaneous workers.

### R08 — P1: private seen and summary unread representations may diverge

- **Actual / expected:** private unread excludes owner-seen messages independently of public read; legacy summary counters use public `is_read`. The client attempts a private unread override with a 2.5 s timeout and falls back to summary on error. With privacy suppressed and a failed override, an old counter can temporarily overstate unread.
- **Evidence:** `supabase/migrations/20261119126000_chat_mutation_feed.sql:211-255,284-307`; `supabase/migrations/20261119124000_chat_canonical_receipts.sql:269-289`; `lib/chat/sync/chat-list-sync-service.ts:562-599`. **Correction during BMRE work:** the summaries RPC requests up to 200 rows; the separate accepted-matches query has the 60-row limit. The private-unread RPC accepts at most 200 peer IDs, so that observed call does not by itself establish a >200-peer batch defect.
- **Impact / correction:** badges can disagree while override is unavailable; duration and real-device frequency are unverified. Reconcile from private owner-seen state, retain prior known-good counts on transient failure, and test concurrent incoming messages, hidden/deleted messages, opt-out, multiple devices, pagination and reconnect.

### R09 — P2: metadata presentation is not fully unified

- **Actual / expected:** standard shared mapping selects red for failed and gold for read, but an outgoing inline text branch overrides non-read colour to neutral; the view-once branch uses gold on `viewOnceViewedByPeer` independently of canonical `item.status === 'read'`. The product contract reserves gold for confirmed Read; decide explicitly whether confirmed view-once opening is equivalent evidence under privacy policy. Some non-text paths use light-mode metadata capsules and media overlays.
- **Evidence:** `components/chat/message-variants/shared.ts:28-51`; `components/chat/MessageRowItem.tsx:145-151,187-193,903-1064,1135-1165`; `components/chat/styles/chat-screen.styles.ts:2401-2444`; `components/chat/message-variants/MediaMessageContent.tsx:509-525,622-649`.
- **Impact / correction:** inconsistent failure colour or noncanonical gold can confuse users; gold works when ordinary text receives `read`. Consolidate shared state-to-icon semantics and accessible labels, retaining overlays only when needed for contrast. Do not change the chosen gold colour. Actual screen-reader and all-type device behavior is unverified.

### R10 — P2: theme-only changes may leave memoized rows stale

- **Actual / expected:** memo comparator omits `theme`, `isDark` and `styles` even though the row consumes them. If other compared props remain unchanged on a theme update, the row may not re-render.
- **Evidence:** `components/chat/message-row-memo.ts:19-68`; `components/chat/ChatScreen.tsx:8290-8292`.
- **Impact / correction:** potential stale presentation after theme change, not shown to explain a missing read. Compare relevant stable theme inputs and test theme-only change across message variants. Actual occurrence depends on other props and is unverified on device.

### R11 — P1: current photo contract differs from production finalizer

- **Actual / expected:** current client requests the `moderate_image_batch`/1.2.0 contract; read-only source retrieval shows staging finalizer v63 contains that contract while production v35 does not. Exact end-to-end 1.2.0-to-production photo behavior was not exercised.
- **Evidence:** deployed `chat-attachment-finalize` source/metadata and `lib/chat/attachment-lifecycle.ts`; prior owner reported queued images on staging. This is a release compatibility risk, separate from receipt rendering.
- **Correction / verification:** review precise request, bucket and response contracts and compatible rollout for each installed version; test ordinary images and encrypted view-once independently. Keep view-once encryption on the sender phone. Do not infer all media types fail.

### R12 — P2: telemetry minimization and operational metrics are incomplete

- **Actual / expected:** exception context can receive local message/thread IDs (`lib/chat/outbox/chat-outbox-service.ts:2820-2824`); Sentry context passes through `redact` (`lib/telemetry/sentry.ts:141-157`), but those keys are not explicitly removed. Attachment observability strips identifiers; do not conflate the two.
- **Impact / correction:** possible unnecessary diagnostic metadata, not proof it was emitted or exposed. Audit enabled sinks, redaction and retention, then report aggregate queue age, failures, ack persistence and propagation delays without contents or unnecessary identifiers.

## E. Reliability scorecard

Scores are engineering judgments on the audited **workspace and available staging evidence**, not measured production service-level objectives. Unverified means insufficient evidence for a defensible numeric score.

| Subsystem | Score / 10 | Evidence and limitation |
|---|---:|---|
| Pending and outbox | 6 | Atomic local writes and guarded reconciliation exist; R06/R07 and real restart/ordering qualification remain. |
| Message persistence | 7 | Server uniqueness and guarded identity reconciliation; cross-type deployed/device proof incomplete. |
| Sent accuracy | 6 | Canonical lookup protects ambiguous response path; all media and installed versions unverified. |
| Delivery acknowledgement | 6 | Explicit recipient envelope acknowledgement in staging; at-least-one device semantics and reconnect need live qualification. |
| Read acknowledgement | 4 | Physical inconsistency observed; retry and zero-result handling gaps R03/R04. |
| Unread accuracy | 5 | Private seen plus override; fallback divergence R08, multi-device unverified. |
| Monotonic progression | 7 | Database and several merges are monotonic by design and fixture; no universal cross-path/device proof. |
| Reconnection recovery | 6 | Durable feed, cursor and lifecycle wakes; no proven complete reconnect matrix. |
| Multi-device consistency | Unverified | No adequate simultaneous same-account two-device run. |
| Message-type parity | Unverified | Separate transport/render paths; full state/type/device matrix missing. |
| Timestamp consistency | 6 | Android light/dark owner approval for tested view; other message variants and dynamic text unverified. |
| Gold receipt rendering | 5 | Ordinary read projection works; view-once exception and incomplete UI matrix. |
| Privacy and account isolation | 5 | Session fencing, preference and recipient checks are strengths; production privileged writer R02 and telemetry review remain. |
| Performance and scalability | Unverified | Indexes and batching exist; no representative load, write amplification or battery measurements. |
| Observability and self-healing | 4 | Outbox events and Sentry exist; actionable stuck/read propagation metrics and recovery qualification incomplete. |
| Automated test coverage | 6 | Focused tests below pass; meaningful device, cross-version and broader suite gates remain. |
| Overall architecture | 6 | Strong incremental foundation, but key correctness and compatibility gaps prevent a higher confidence rating. |

## F. Target architecture and design choices

Preserve SQLite's atomic enqueue, account-generation fencing, stable IDs, server uniqueness, authenticated recipient acknowledgements, canonical timestamps, private seen, mutation feed, and gold design. Consolidate state translation and row metadata around one typed contract: local transmission (`queued`, `sending`, `retrying`, `failed`, `cancelled`) is separate from server persistence and authoritative delivery/read evidence. A display state is derived, never used as evidence. Keep older installed-client behavior explicitly versioned until its support window closes.

For the existing one-to-one system, start with **the existing per-message canonical timestamps**, using small batched, idempotent recipient acknowledgements and the existing durable ordered feed. This handles visibility gaps and per-message privacy more precisely than a naive last-read cursor. A conversation cursor alone can incorrectly mark hidden, unread or out-of-order messages and needs careful semantics. A hybrid cursor plus exceptions may become useful if measured per-message write or feed volume justifies it; do not introduce it or Redis/Kafka merely as a theoretical optimization. Benchmark actual writes, Realtime authorization cost, indexes and client battery before deciding. Supabase documents [Postgres Changes and scaling considerations](https://supabase.com/docs/guides/realtime/postgres-changes) and [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security); the implementation must still be tested with Betweener's exact policies and workload.

Add a coalesced owner/thread-scoped acknowledgement queue or equivalent bounded persistence, clear outcome semantics for zero changes, privacy-aware local unread reconciliation, and targeted durable refresh after Realtime reconnect. A stale or duplicate event must never undo stronger confirmed read evidence. Schedule independent conversations fairly while maintaining each conversation's defined ordering. Keep real maintenance holds fail-closed, but distinguish an absent optional development facility from a verified maintenance state. Explicitly define what users see for unresolved ambiguous sends.

**Migration:** freeze the exact candidate and installed 1.1.1 capabilities; compare all columns/RPCs/Edge Function contracts and grants. Validate mixed-version backward and forward behavior with staging fixtures and physical upgrades; deploy reviewed compatible backend changes in a scoped reversible order, then client. Reconcile historical legacy receipt fields without manufacturing public read evidence or bypassing privacy. Roll back only after checking that older clients can safely consume new persisted data.

## G. Prioritized implementation roadmap

Relative effort is S/M/L, not a deadline. Pre-release means necessary to ship the relevant chat capability honestly and safely; later items may move earlier if tests expose a concrete problem.

| Priority / work | Dependency and scope | Acceptance and regression evidence | Effort / release timing / impact |
|---|---|---|---|
| P0 R02: production summary authority | Map actual trigger/privileged callers; add reviewed access/participant protection. | Negative anonymous/nonparticipant and valid trigger tests; no message text leakage; compare old-client behavior. | M; before production chat release; protects authorization and summary integrity. |
| P0 R01/R11: contract compatibility | Freeze exact client; enumerate production versus staging schema, functions, media contracts, grants, versions and rollout/rollback. | Clean mixed 1.1.1/1.2.0 tests and two-phone upgrades with chat admission, send and supported media; no unsafe blind broad migration. | L; before release; prevents paused chat and unsupported sends. |
| P1 R03–R05: reliable read outcomes | Establish observed failure with privacy-safe stage evidence; bounded scoped retry and explicit zero/idempotency/privacy outcome. | Fresh visible messages both directions update live; offline/reconnect/reopen/foreground, privacy-off, duplicates and account switch pass; never falsely gold. | M–L; before claiming read reliability; reduces silent neutral ticks. |
| P1 R06/R07: queue fairness, ambiguity and ordering | Define maintenance authority and per-thread sequencing; keep same IDs and uncertainty. | Lost response creates one server message; no unrelated thread starvation; recover or expose truthful actionable unresolved state; restart and race fixtures/device. | L; before release if affected send types are enabled; prevents stuck or reordered sends. |
| P1 R08: private unread reconciliation | Define private seen versus shared receipt semantics and timeout fallback. | Concurrent incoming/read, hidden/deleted, privacy-off, multiple devices and reconnect converge without marking unseen new messages read. | M; before release if inconsistency reproduced or contract cannot be established; otherwise targeted follow-up. |
| P1 R11: photo/media qualification | Reviewed staging compatible finalizer and sender-side encryption retained. | Each enabled media type passes upload interruption, response loss, send, delivery, receipt, restart and access control; encrypted view-once before leaving sender. | L; before enabling/claiming supported media. |
| P2 R09/R10: shared metadata and theme | Stable state contract and product decision for view-once gold. | Type × state × theme tests, no gold without approved evidence, red failed, accessible labels, dynamic text and wallpaper coverage. | M; follow release unless false confirmation is present. |
| P2 R12: metrics and privacy | Define redacted aggregate events and retention with operational owners. | Dashboard or structured signals for pending age, recovery, ack/write latency, divergence and duplicates; no contents; alert thresholds based on measured baseline. | M; staged after correctness foundation, with minimum safe diagnostics earlier. |
| P2: scalability and reconciliation | Instrument real workload before cursor redesign. | Query plans, acknowledgement batching/load, battery/network, feed catch-up and saturation tests; documented budgets. | M–L; follow initial correctness unless load reveals a present risk. |
| P3: optional visual polish | Product review after semantic fixes. | Confirm contrast on both themes and multiple backgrounds without changing selected gold. | S; follow release; cosmetic improvements only. |

### Message-type qualification matrix

The source types are `text`, `voice`, `image`, `mood_sticker`, `video`, `document`, `location`, `date_plan` and `system` (`components/chat/types.ts:38-45`). GIF/sticker expressions are provider/media variants of image; emoji, replies and shared links have text variants. System messages do not have ordinary peer-read semantics. All non-system types need the lifecycle test matrix below; separate paths mean text success cannot certify media.

| Group | Send / confirmation | Receipt / metadata | Current evidence |
|---|---|---|---|
| Text, emoji, reply, link | Durable guarded outbox and canonical server lookup. | Standard row, neutral/gold mapping. | Text delivery and inconsistent reads reported on staging; no comprehensive offline/device test. |
| Image / view-once | Preparation, upload and finalizer; view-once has special encrypted path. | Media overlay; view-once has independent viewed signal. | Staging owner reported queued images; production finalizer differs; sender encryption requirement retained, no fresh audit send. |
| Video / voice / document | Attachment-specific preparation, upload, finalization and recovery. | Multiple specialized row/overlay paths. | Source and local tests only; per-type device lifecycle unverified. |
| GIF / sticker / mood sticker | Provider expression or other sticker path; validated reference handling. | Expression-specific rendering. | GIF and later text reached iPhone after temporary staging-only workaround; no general release qualification. |
| Location / date plan | Special payload and, for live location, updates. | Specialized row behavior. | Source paths exist; receipt, cancellation and account-switch device behavior unverified. |

For every enabled group test pending, sending, retry, confirmed sent, delivered, read, failed, cancel, restart, interrupted network, light/dark timestamps and receipt labels; add screen reader, dynamic text, long messages and custom wallpapers. The Expo project has a web script and shared code, but web SQLite persistence, receipts, offline behavior and rendering were not qualified.

## H. Tests, operational evidence and final answers

### Executed in this audit

- **40 passed:** `node --test __tests__/chat-outbox-auth-retention.regression.test.cjs __tests__/chat-guarded-outbox-repository.regression.test.cjs __tests__/chat-atomic-send-ui.regression.test.cjs __tests__/chat-outbox-cancellation.regression.test.cjs`. Mocked/VM and local in-memory SQLite fixtures.
- **38 passed:** `node --no-warnings=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --test __tests__/chat-recipient-receipts.regression.test.ts __tests__/chat-message-state.regression.test.ts __tests__/chat-message-list-reconciliation.regression.test.ts`.
- **44 passed:** `node --test __tests__/chat-owner-mutation-sync.regression.test.cjs __tests__/chat-local-mutation-repository.regression.test.cjs __tests__/chat-m1-6-read-ui.certification.cjs`; one module-type warning. Local fixture/SQLite behavior.
- **33 passed:** `node --no-warnings=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --test __tests__/chat-message-state.regression.test.ts __tests__/chat-list-message-merge.regression.test.ts __tests__/thread-message-state-merge.regression.test.ts __tests__/chat-message-mappers.regression.test.ts`. Tests overlap other runs; do not add counts as unique coverage.
- **27 passed, 3 failed:** `node --no-warnings=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --test __tests__/notification-routing.regression.test.ts __tests__/chat-message-list-reconciliation.regression.test.ts __tests__/chat-list-message-merge.regression.test.ts __tests__/chat-list-enrichment-plan.regression.test.ts __tests__/thread-message-state-merge.regression.test.ts`. Failures are three Live notification route expectations; they are not chat receipt test failures, and their cause was not resolved in this audit.
- **Interrupted; no result:** `node --require ./test/offline-network-guard.cjs --no-deprecation ./node_modules/jest/bin/jest.js --runInBand --config jest.config.js __tests__/ChatMessageVariants.interaction.test.tsx __tests__/ChatThreadIntegration.interaction.test.tsx`. No pass claimed. No full repository, end-to-end physical-device, concurrency load, real network interruption, signed binary or deployed write test was performed.

### Environment comparison

| Item | Staging | Production |
|---|---|---|
| Canonical receipt fields / `rpc_ack_chat_receipts` | Present, with November receipt compatibility fixes. | Absent in catalog checked; legacy `delivered_at`, `read_at`, `is_read` exist. |
| Ordered mutation / private seen RPCs | Present. | Absent in inspected catalog. |
| `public.messages` Realtime publication | Present. | Present. |
| Sender/client uniqueness | Partial unique index on `(sender_id, client_message_id)` for non-null IDs. | Same index definition. |
| Summary helper execute | Reviewed helper direct EXECUTE revoked for anon/authenticated. | Both reviewed SECURITY DEFINER summary helpers executable by anon/authenticated; upsert lacks participant validation. |
| Guarded send Edge Function | v43, provider-expression support present. | v10; inspected source lacks that provider-expression branch. |
| Attachment finalizer | v63 includes `moderate_image_batch`/1.2.0 string. | v35 inspected source lacks those strings. |
| Push Edge Function | v30, `verify_jwt=false`. | v76, `verify_jwt=false`. Versions are project-local and cannot be ranked numerically across projects; internal authentication and exact deployed push contract were not fully audited. |

Staging migration history includes `20261119124000_chat_canonical_receipts`, `20261119126000_chat_mutation_feed`, and `20261125183007`/`20261125185553` receipt compatibility migrations; those are absent from the inspected production history. The installed iOS 1.1.1 (46) and Android 1.1.1 (12) were supplied by the owner; exact deployed JS/OTA history and older-client capabilities were not independently verified. Database drift alone does not prove a defect in the installed 1.1.1 clients.

### Direct engineering verdict

1. **Reliability:** partially reliable, with observed staging read inconsistency and unqualified release compatibility.
2. **Strongest components:** atomic durable outbox, stable IDs and server uniqueness, recipient-authenticated canonical receipts, session-scoped dispatch, ordered mutation feed and monotonic merge paths.
3. **Most important weaknesses:** production authorization/compatibility, finite read retries, ambiguous zero-result handling, uncertain queue/ordering recovery, private unread fallback and cross-type qualification.
4. **Missing or incorrect receipts:** state may not have been persisted or reconciled; selected rendering paths also differ. The exact cause of the latest test is not established.
5. **Read but Delivered/unread:** failed or suppressed acknowledgement, stale projection or private/public unread divergence are supported mechanisms; a public privacy opt-out intentionally suppresses shared Read. The particular message remains undiagnosed.
6. **Gold renderer:** ordinary text correctly maps its supplied read state to gold; it cannot repair missing upstream state. View-once gold and failed text colour require product/engineering correction or explicit semantics.
7. **Acknowledgement authority:** staging canonical delivery/read use authenticated recipient evidence and database persistence, subject to pair eligibility and read preference. Push/presence are not sufficient; production's legacy contract needs separate installed-client qualification.
8. **Regression:** staging DB and several client merge paths enforce monotonicity; a universal no-regression claim across legacy paths, devices and stale event sequences is unproven.
9. **Missed-event recovery:** ordered feed, persisted cursor and reconnect wakeups support recovery in workspace; no universal automatic-recovery guarantee is proven.
10. **Unread consistency:** private and public representations have compatible intent but can temporarily diverge; cross-device consistency is unverified.
11. **Incremental improvement:** yes. Preserve and harden the existing components; a complete rewrite is not justified by this evidence.
12. **Improve first:** fix R02 and establish R01 production compatibility; isolate and repair the reproducible staging read flow in parallel, then qualify send/media ordering.
13. **Mature messaging:** require measured end-to-end reliability, bounded self-healing, idempotency and monotonic invariants, versioned compatibility, privacy-safe diagnostics, realistic load and broad physical-device/offline/multi-device validation. No equivalence to another product is claimed today.
14. **Before release:** authorization and compatibility, verified no-false-confirmation/outbox and read correctness for enabled types, sender-side view-once encryption, and successful staging/upgrade matrix.
15. **After release where safe:** non-misleading cosmetic metadata polish, measured batching/cursor optimization and richer operational reporting. Move any item earlier if a concrete test demonstrates user harm.

The next actionable step is to implement a narrowly scoped, locally tested correction plan for R01–R05 and verify it on staging; this audit itself made no implementation or hosted changes.
