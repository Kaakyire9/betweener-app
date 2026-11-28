# Chat M1.6B Private Media Cache Isolation

**M1.6B LOCAL PASS.** The original attachment race and the view-once dismissal race failed before repair and passed afterward. The isolated verification supports the new owner, publication and cleanup boundaries. Physical iOS and Android and pre-upgrade native cache behavior remain unverified. Integrated M1.6 recertification is a separate release gate.

## Baseline and reproduction

The repair started on 19 November 2026 at `feature/betweener-live`, HEAD `efc49b4d058de10e49955975fb8dfa9b871858a3`. The working tree contained 112 modified, deleted or untracked paths, with zero staged changes. The check against M1.6A found no hash conflict. The baseline includes SHA-256 for 84 prior audit and regression artifacts. [Baseline](../../.tmp/chat-m1-6b-cache-isolation/baseline.json) · [M1.6 R1](chat-m1-6-integrated-certification.md#r1-previous-account-attachment-cache-residue) · [M1.6A handoff](chat-m1-6a-integrated-defect-remediation.md#m16b-handoff--r1-attachment-cache-residue)

The attachment transfer ran outside the manifest queue. Cleanup enumerated completed entries and left the pending operation able to write. After cleanup, the synthetic transfer rebuilt the previous owner's file and manifest entry and returned a usable URI. The same assertion passed after the fix. The original audit established residual plaintext. Cross-account display was unverified. [Retained R1 evidence](../../.tmp/chat-production-audit-20261119/media-findings.json#L75) · [R1 red](../../.tmp/chat-m1-6b-cache-isolation/r1-before.log) · [R1 green](../../.tmp/chat-m1-6b-cache-isolation/r1-after-first.log)

An independent synthetic view-once test reproduced a closed viewer adopting late plaintext. Ordinary dismissal kept the component mounted and its pending work active. [View-once red](../../.tmp/chat-m1-6b-cache-isolation/view-once-before.log) · [View-once verification](../../.tmp/chat-m1-6b-cache-isolation/view-once-final.log)

## Ownership and cancellation

1. Admission captures the authenticated Chat owner and generation. Explicit owner and pre-scoped input keys must match. Per-operation leases become unusable when their account generation, key or category retires. An old completion cannot release a newer lease for the same key.
2. Downloads and copies write unique private staging files. Non-successful HTTP responses and write failures produce no cache hit. Publication serializes the strict manifest and checks the lease again immediately before synchronously moving the file. Interruption before the move leaves a pointer to an absent final file and an unindexed staging path. [Expo FileSystem reference](https://docs.expo.dev/versions/latest/sdk/filesystem/)
3. Recovery recognizes only this cache's filenames. A failed temporary deletion never authorizes lookup or URI adoption. Later operations and startup retry failed removals. Recovery preserves bound files and skips uncertain paths. A transient manifest read failure cannot authorize eviction based on an empty manifest.
4. AuthProvider starts cleanup on account changes and explicit or terminal sign-out. Recoverable suspension retires work while preserving committed same-account media. Chat file, signing, playback and viewer code carry the originating scope. Private renderers opt out of the secondary native image disk cache.
5. View-once retires an open on dismissal, replacement, thread change, logout, background or unmount. A canonical claim completed for the current account and thread stays consumed. Its plaintext and temporary document previews remain outside persistent media caches.

## Cache-family coverage

| Family | Local classification | Scope and native gate |
|---|---|---|
| Attachment files, received voice and documents | PASS | Actual application store logic exercised with synthetic files and manifests. Native audio and document handoff remain unverified. |
| Image and video files, thumbnails and copies | PASS | Both cache families share the staged publication boundary. Private Chat renderers bypass implicit disk caching. Native decoder behavior remains unverified. |
| Voice playback and signed URI adoption | PASS for local owner fencing | Native player release and OS buffers require physical verification. |
| View-once receive and document previews | PASS | Synthetic dismissal, late completion, storage failure and orphan recovery. Native deletion and third-party preview activity remain unverified. |
| Outgoing draft media and upload staging | PASS for preservation | Existing owner-scoped pending sends keep their attachments. Process death during OS media preparation before durable enqueue is **NOT VERIFIED**. |
| Server publication, historical binding and retention | PASS in isolated SQL | Installed and hosted compatibility gates from M1.6 remain open. |
| Public profile/provider art outside Chat | NOT APPLICABLE | Private durable cache admission now requires an authenticated generation. Public rendering fallback remains in its consumers. |

## Changed files

| Boundary | Paths |
|---|---|
| Auth retirement and cache stores | `lib/auth-context.tsx`, `lib/offline/attachment-file-store.ts`, `lib/offline/core.ts`, `lib/offline/image-store.ts`, `lib/offline/private-media-cache.ts`, `lib/offline/video-store.ts`, `lib/offline/visual-cache-store.ts` |
| Chat scope, access and temporary files | `components/chat/ChatScreen.tsx`, `lib/chat/attachment-lifecycle.ts`, `lib/chat/attachments/view-once-playback-files.ts`, `lib/chat/hooks/use-chat-media-access.ts`, `lib/chat/hooks/use-chat-thread-message-ui.ts`, `lib/chat/media-uri.ts`, `lib/chat/media/chat-document-preview.ts`, `lib/chat/media/chat-media-paths.ts` |
| Private Chat presentation | `components/chat/MessageRowItem.tsx`, `components/chat/media/ChatDocumentViewer.tsx`, `components/chat/media/ChatImageViewer.tsx`, `components/chat/media/ChatVideoViewer.tsx`, `components/chat/message-row-contract.ts`, `components/chat/message-variants/MediaMessageContent.tsx`, `components/chat/message-variants/VideoPreview.tsx` |
| Regressions | `__tests__/ChatPrivateMediaAccess.interaction.test.tsx`, `__tests__/chat-document-preview-isolation.regression.test.cjs`, `__tests__/chat-media-access.regression.test.ts`, `__tests__/chat-message-state.regression.test.ts`, `__tests__/chat-private-cache-isolation.regression.test.cjs`, `__tests__/chat-view-once-cache-isolation.regression.test.cjs` |
| Documentation | `docs/releases/chat-m1-6b-private-media-cache-isolation.md` |

The worktree reconciliation accounted for 135 paths. The branch, HEAD, index and 84 protected evidence files match the baseline. All seven M1.2–M1.5 migrations and existing Edge source hashes match as well. [Final path and hash verification](../../.tmp/chat-m1-6b-cache-isolation/final-state.json)

## Verification evidence

All application tests used synthetic inputs under the offline network guard. Counts overlap across suites.

| Check | Local result | Evidence |
|---|---|---|
| M1.1–M1.6A Node foundation, plus private-cache and view-once fixtures | 225 passed, zero skipped. Includes the original D1 and D2 tests, both earlier receipt and publication suites and the owner/generation restart tests. | [Final foundation](../../.tmp/chat-m1-6b-cache-isolation/foundation-candidate.log) |
| Private media stores | 12 assertions included in the foundation total. Covers R1, validated same-account restart, ABA, reading during download, copy/download convergence, manifest failure/rollback, stage deletion failure, storage exhaustion, 403, scoped cleanup and conservative historical matching. | [Store checkpoint](../../.tmp/chat-m1-6b-cache-isolation/privacy-cache-first.log) · [Visual final](../../.tmp/chat-m1-6b-cache-isolation/visual-regression-final.log) |
| Standalone view-once | 9 passed. Dismissal, cancellation, signed expiry, already-consumed replay, deferred native writes, removal failure, scope retirement and restart. | [View-once final](../../.tmp/chat-m1-6b-cache-isolation/view-once-final.log) |
| Private media signing, URI selection and document preview | 29 passed. Includes canonical/signed selection, denied refresh, orphaned previews and release after deferred copies. | [Caller regression](../../.tmp/chat-m1-6b-cache-isolation/caller-media-node-final.log) |
| `npm.cmd run test:chat-logic` | 235 passed, zero skipped. | [Chat logic](../../.tmp/chat-m1-6b-cache-isolation/chat-logic-candidate.log) |
| Targeted Chat React Native group | All 43 distinct cases passed across the eight-suite run and the isolated reaction-suite rerun. The new privacy test passed again after its typed Jest import. | [Eight-suite candidate](../../.tmp/chat-m1-6b-cache-isolation/react-native-candidate.log) · [Thread rerun](../../.tmp/chat-m1-6b-cache-isolation/react-native-reaction-rerun.log) · [Private-media rerun](../../.tmp/chat-m1-6b-cache-isolation/react-native-private-final.log) |
| `npm.cmd run typecheck` | Final exit 0. | [Final TypeScript](../../.tmp/chat-m1-6b-cache-isolation/typecheck-final.log) |
| Scoped ESLint | Exit 0 on all 28 changed source and test paths. The typed fixture also passed on rerun. | [ESLint](../../.tmp/chat-m1-6b-cache-isolation/eslint-candidate.log) · [Input paths](../../.tmp/chat-m1-6b-cache-isolation/lint-files.json) · [Typed fixture lint](../../.tmp/chat-m1-6b-cache-isolation/eslint-typed-fixture.log) |
| `node scripts/test-chat-authorization-local.cjs --integrated-certification` | PostgreSQL 17.6, original seven migrations plus relationship prerequisite, 19/19 API signatures, 215 numbered assertions, three additional M1.2 suites and zero skips. Local Docker approval allowed the second run after the default sandbox blocked Docker's local socket. The isolated fixture was removed. | [Initial SQL launch](../../.tmp/chat-m1-6b-cache-isolation/sql-combined-initial-8ad0c797.log) · [SQL pass](../../.tmp/chat-m1-6b-cache-isolation/sql-combined-local-2393484c.log) |

The initial visual restart test showed that the manifest could list a final file that was still absent. A read now verifies file presence before allowing a synchronous cache peek. The first view-once lint caught two fixture-only issues that were corrected without changing an expectation. [Visual restart before](../../.tmp/chat-m1-6b-cache-isolation/visual-peek-restart-before.log) · [Visual restart after](../../.tmp/chat-m1-6b-cache-isolation/visual-regression-final.log) · [View-once lint before](../../.tmp/chat-m1-6b-cache-isolation/view-once-lint.log) · [View-once lint after](../../.tmp/chat-m1-6b-cache-isolation/view-once-lint-final.log)

Two initial React Native runs hit the existing inline 15-second timeout in the first image interaction. The eight-suite candidate run passed that file and the new private-media test, for 42 of 43 overall. Its remaining failure was the reaction-summary test exceeding the 30-second runner budget. All four thread-integration tests passed in isolation using a 120-second command-line budget. The assertions and product code stayed the same for that rerun. [Initial two-suite attempt](../../.tmp/chat-m1-6b-cache-isolation/caller-media-rn.log) · [Image-only rerun](../../.tmp/chat-m1-6b-cache-isolation/caller-message-variants-rn-rerun.log) · [Eight-suite candidate](../../.tmp/chat-m1-6b-cache-isolation/react-native-candidate.log) · [Isolated thread rerun](../../.tmp/chat-m1-6b-cache-isolation/react-native-reaction-rerun.log)

The first TypeScript command exposed missing Jest globals in the new React Native test. The fixture now imports the same typed globals used by the other tests. [Initial TypeScript](../../.tmp/chat-m1-6b-cache-isolation/typecheck-candidate.log)

## Compatibility and native limits

The repair uses existing Expo and authentication dependencies. Previously bound legacy filenames remain readable under matching keys. Unverified paths grant no access or authority to delete external media. Previously authorized same-account media remains available during a live session. A device cannot learn an undiscovered server revocation while offline.

Native storage may temporarily retain inaccessible staging bytes if deletion fails. Physical deletion, whole-process interruption, OS playback buffers and backing filesystem durability remain device gates. Outgoing staging stays separate so cleanup does not destroy queued sends. Pre-upgrade opaque Expo Image disk entries and copies made by separately opened native document handlers remain **NOT VERIFIED**. A global disk purge would remove unrelated media, so device qualification must account for the installed upgrade state as well as a fresh installation.

## Physical iOS and Android checklist

**DEVICE NOT VERIFIED.** Use separately approved staging builds and synthetic A and B accounts. Record build, OS, scope transition, file and manifest state and player results.

1. Throttle a photo, poster, voice clip and document. Logout mid-transfer, switch A → B and return to A before the old operation exits. Verify no old URI or manifest entry appears and the new authorized operation completes.
2. Repeat during background/foreground and process termination while writing staged bytes, after writing the index and after publication. Confirm orphan recovery keeps authorized media and queued outgoing attachments.
3. Expire signed URLs, deny access and constrain disk. Check later retry, repeated cleanup, unrelated media and the difference between an inaccessible staging file and verified deletion.
4. Dismiss view-once before fetch, during decryption or native write, and during playback. Include rapid reopen, account/thread change and kill/relaunch. Check canonical consumed state, no retired playback and private file cleanup.
5. Stop voice playback with logout and OS audio interruption. Dismiss a document during native preview. Verify player/source release and inspect private thumbnails and photos for additional native disk copies.
