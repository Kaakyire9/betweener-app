# Chat M1.2 — Authorization and privacy hardening

**Owner** Nyansapa Ltd  
**Baseline** `efc49b4d058de10e49955975fb8dfa9b871858a3` on `feature/betweener-live`  
**Scope** Local source changes and isolated defensive verification  
**Verdict** M1.2 **PASS** locally. Coordinated legacy rollout **BLOCKED** where noted below.

The checkout began with 27 M1.1 working paths. M1.2 adds migrations, a local test runner, SQL fixtures, and this report. It preserves the M1.1 implementation, report, and saved Chat 360° catalog evidence. Hosted staging and production were untouched.

## Root causes and boundaries

- **B01 — Summary authority.** The saved catalog and current baseline show a client-executable privileged projection writer. The projection reader scoped rows to the owner, but that did not validate the participants of the source message. Owner hides were also client presentation state on some history/search paths. The migration closes writer access, validates canonical source pairs, and rebuilds invalid projections. It leaves both existing summary reader shapes in place.
- **B02 — Attachment authority.** The previous Storage decision accepted message text as attachment evidence and shared authorization between upload staging and reading. The new decision uses the exact published message–attachment binding, ready state and independent object ownership or approval provenance. A legacy typed path requires independent uploader evidence. Recipient access additionally requires recipient-bound evidence. Arbitrary text confers no access.
- **B03/B04 — Consent.** Existing raw message RLS had an accepted-pair check. Some privileged writers could persist after merely checking blocks. Production's retained catalog lacked the deployed transition authority represented by `20261028064220_relationship_acceptance_authority.sql`. Chat publication now enforces one pair admission rule at the database write boundary, including for trusted publishers. The migration requires the existing match authority to be installed and verifies that client roles lack direct match writes.
- **B05 — Message state integrity.** Broad table grants and permissive sender update policies allowed updates beyond the intended location and receipt operations. Client grants now permit documented legacy inputs only. Direct sends get server-owned defaults, receipt time is server-owned, and edits and tombstones use their existing RPC contracts. Typed media provenance and edit history stay under trusted writers. Reply targets require the correct pair and visible history. When the provider-media constraint exists, authenticated writes can execute its pure JSON validator while the provider metadata stays service-owned.

## Authorization invariants

| Surface | Authority for access or mutation |
|---|---|
| History and text search | The requesting account is an actual message participant and has not hidden the row. A historical message can survive consent withdrawal. |
| Conversation summaries, previews, unread | Existing owner-scoped RPCs read internal projections. Projection references must match their canonical pair. Hide, read, and trusted identity changes reconcile the relevant summary. |
| Hides, pins, reactions | Each write identifies its requester and the canonical visible pair where applicable. Reaction writes require current pair eligibility. Removing a reaction or hiding history does not require renewed consent. |
| New content and edits | Current accepted relationship, eligible profiles, both block directions clear, and no active sender restriction. The gate covers legacy DML, moderated text, expressions, Date Plans, content updates, and media publication. Existing authorized message replay keeps its canonical identity. |
| Ordinary media read | Participant ownership of the exact ready published asset or independently proven typed legacy binding. Own hide, tombstone, expiry, quarantine, or unproven binding denies new access. Ordinary retained shared history survives unmatch or block. |
| Upload and view-once | Eligible authenticated sender can stage within the matching pair namespace. View-once disclosure uses the authenticated receiver, canonical attachment, current consent, and existing atomic claim and consumption rules. Ordinary Storage policies deny direct view-once reads. |
| Identity and writes | Authenticated direct writes have column grants for supported legacy payloads and field guards for sender/recipient operations. Privileged finalizers and recovery paths own canonical IDs, principals, publication metadata, and lifecycle changes. |

## Verification

The SQL runner uses the local Docker PostgreSQL image, a schema-only dump and role metadata, synthetic rows, and a separate container with networking disabled. The container and its temporary database are removed on exit. Run `node scripts/test-chat-authorization-local.cjs` against the documented unpatched local schema baseline. The runner applies the existing relationship prerequisite before M1.2. It keeps privileged migration execution separate from the user-role assertions.

| Local check | Result |
|---|---|
| Conversation SQL | **PASS**. Canonical summary binding, participant/outsider access, search and hides, unread, reaction and pin boundaries, and trusted account-recovery projection refresh. |
| Attachment SQL | **PASS**, 27 assertions and zero skips. Includes original and preview binding, rejected access without independent provenance, protected view-once claims, legacy and staging bucket policies in the local fixture, and positive legacy photo and voice finalization. |
| Relationship SQL | **PASS**. Sender-only acceptance denied, trusted approval and reconfirmation, accepted publication, blocked directions, old edit/write contracts, live share stop, ready-media gate, retention cleanup, and moderation restriction seeded through the existing service API. |
| Message-write SQL | **PASS**. Column privileges, canonical defaults, participant reply, recipient receipt time, and existing sender tombstone RPC. |
| M1.1 integrity | **PASS**, 35/35. All 27 original working paths match their baseline SHA-256 hashes. |
| Chat logic and media | **PASS**, 234/234 Chat logic and 39/39 targeted attachment logic checks with network-denied fixtures. The targeted count overlaps the Chat logic suite. |
| TypeScript and lint | **PASS**, `npm.cmd run typecheck`, zero-warning ESLint for the new runner, and `git diff --check`. No client or Edge TypeScript changed. |

The final PostgreSQL run applied all four migrations and the existing relationship prerequisite, then removed the fixture. Local setup iterations exposed a definer ownership dependency and the legacy provider-validator grant. They also required synthetic bucket fixtures and moderation events to use the real database interfaces. The unrelated broader Connect, Metro, and Circle suite failures recorded by the previous audit were outside this verification run.

## Compatibility and deployment prerequisites

- Validate exact production and staging versions independently. Consult the retained November 19 read-back for context, then review the current migration ledger, grants, summary RPC return shapes, Storage policy names, bucket identities, approved-publication rows, and required helper signatures under separate authorization. The new staging policy change is conditional on the staging bucket policy already existing.
- Install or verify `20261028064220_relationship_acceptance_authority.sql` before these four migrations. Keep the existing order of the four files. The migration identity needs authority over the affected Storage policies and function ownership. Keep end-user roles out of those privileges. Reconfirm legacy match provenance before deployment. The compatibility bridge recognizes unrevoked historical `ACCEPTED` rows, whose labels do not establish how acceptance originally happened. A recorded revocation requires fresh trusted proof.
- **BLOCKED — Older match acceptance and Date Plan eligibility.** The retained 1.1.1 source at `ac672bd` uses direct match writes in some Chat flows. These writes must stay denied. Qualify the client using authoritative acceptance before retiring the legacy behavior. Some old Date Plan surfaces offered suggestions from pending or guess-only states. New Date Plans require an accepted pair. Verify updated UI explains the denial. An owner can still end an existing live share if the legacy request only shortens its expiry and leaves the payload unchanged.
- **BLOCKED — Unproven historical media formats.** Recipient access for sender-only or text-only historical objects needs independently verified ownership and recipient provenance before rollout. Check affected counts and prepare a scoped backfill with reliable records. The saved v35 finalizer and newer candidate preflight vocabulary also remain separate from this authorization bundle.
- Test the existing and proposed clients on isolated staging with the exact RPC and finalizer versions, then verify Storage signing, native upload and view-once lifecycle, retention, Realtime, and notification behavior. PostgreSQL tests exercise the policies and RPC contracts. They do not exercise issued URL lifetimes, HTTP routing/provider flags, live deliveries, or physical devices.
- Direct legacy text keeps the database safety floor, pair checks and actor restrictions. Full semantic moderation and quota parity with the Edge guard still require moving legacy sends to the guarded interface. Existing push badge calculations may include messages hidden by the recipient, and previously issued signed URLs survive for their configured lifetime. These remain verification and rollout considerations.

## Rollback proposal

Pause the affected client rollout on an incompatible contract. Restore a reviewed compatible client or Edge artifact only where it works with the enforced database boundaries. If SQL repair is required, prepare a forward compensation migration that preserves participant binding, canonical attachment provenance, and trusted relationship acceptance. Recheck RLS and projection consistency before resuming. A catalog inventory and retained-history/media counts are prerequisites for any backfill or data repair.

## Change inventory

| Area | Files |
|---|---|
| Conversation authority | `supabase/migrations/20261119120000_chat_conversation_authority.sql`, `supabase/tests/chat_conversation_authority_m12.sql` |
| Attachment authority | `supabase/migrations/20261119121000_chat_attachment_authority.sql`, `supabase/tests/chat_attachment_authority_m12.sql` |
| Relationship authority | `supabase/migrations/20261119122000_chat_relationship_authority.sql`, `supabase/tests/chat_relationship_authority_m12.sql` |
| Message write authority | `supabase/migrations/20261119123000_chat_message_write_authority.sql`, `supabase/tests/chat_message_write_authority_m12.sql` |
| Verification and evidence | `scripts/test-chat-authorization-local.cjs`, `docs/releases/chat-m1-2-authorization-privacy.md` |
