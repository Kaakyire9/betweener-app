# Betweener Chat 1.2.0 — staging finalizer release receipt

**Artifact readiness BLOCKED.** The frozen source inputs are verified. The candidate deployment-bundle SHA-256 is **unavailable**. This receipt is for local artifact preparation for `chat-attachment-finalize` on existing Betweener Staging `xsgzxadwuxuziubglvps`. Deployment requires separate approval. [Staging authorization package](betweener-1-2-0-chat-staging-deployment-authorization.md#owner-dashboard-evidence-for-chat-attachment-finalize)

## Verified release inputs

On 22 November 2026 UTC, the working branch was `feature/betweener-live` at `efc49b4d058de10e49955975fb8dfa9b871858a3`. Independently traversing the TypeScript imports reproduced the frozen graph. The entrypoint, ten shared source files, four packaging/config files, all 20 ordered SQL files, the inherited relationship migration, and 859 retained DR evidence hashes matched. [Input verification and per-file manifests](../../.tmp/chat-120-finalizer-artifact/frozen-inputs.json) · [Reproduction script](../../.tmp/chat-120-finalizer-artifact/prepare.cjs)

| Evidence | SHA-256 or status |
| --- | --- |
| Frozen Chat 1.2.0 manifest | `635988cf9152c235efbac72fb128f80ae5bf2beca0a4d63022888d5bf01b5d4c` |
| Finalizer entrypoint | `3e209059edc59c53a119402e6d901bdab2d4ace10b1672c2286cdc2d527b1608` |
| Declared source/import/config graph | `23eb54ef120c3c126c6f4290e2f656a8266903e9681e2ead9053b5f6dd83da6a` |
| Deterministic 15-file source/config input archive | `e64d78c87d468c75a3ca0db8f4bc9e90a5c8b188b6b5692bf74fb2e384a3bddf` · 245,760 bytes. Two generations matched and every archive entry rehashed correctly. This digest identifies the input archive only. |
| Fully resolved Edge dependency graph and exact upload bundle | **Unavailable**. No ESZIP payload or upload SHA-256 was produced. |

[Frozen input archive](../../.tmp/chat-120-finalizer-artifact/finalizer-frozen-inputs.tar) · [Archive receipt](../../.tmp/chat-120-finalizer-artifact/archive-receipt.json) · [Archive reproduction script](../../.tmp/chat-120-finalizer-artifact/archive-inputs.py)

### Packaging evidence and limiting dependency

The declared roots are Deno std `0.168.0` HTTP server, direct `esm.sh` imports for `@supabase/supabase-js@2.110.7`, `tweetnacl@1.0.3` and `tweetnacl-util@0.15.1`, plus `fast-png@8.0.0`, `jpeg-js@0.4.4` and `jsqr@1.4.0` resolved by the finalizer's `deno.json` aliases. The verified configuration includes that file, the shared `deno.json` and `import_map.json`, and `supabase/config.toml`. The actual resolved remote bytes, transitive npm resolutions, redirects and their integrity remain unavailable. Local npm packages and older vendored fixtures are insufficient to verify that graph. [Frozen config and import graph](../../.tmp/chat-120-finalizer-artifact/frozen-inputs.json)

The cached `supabase/edge-runtime:v1.77.4` image (`sha256:ad45164b7548bf5820ed7be714789c17ac2865edce79a09cfb4c3756c3d365a8`) attempted `bundle` with the exact files mounted read-only, a disposable cache, networking disabled and image pulls prohibited. The first uncached `https://deno.land/std@0.168.0/http/server.ts` import failed during DNS resolution, before an ESZIP was created. The CLI 2.122.1 help exposes no package-only or dry-run deployment command. Its `--use-api` option bundles during hosted deployment. No such command was run. Any later locally produced ESZIP still needs evidence mapping its bytes to the actual upload path. [Exact command and exit status](../../.tmp/chat-120-finalizer-artifact/eszip-attempt-1/receipt.json) · [Packager output](../../.tmp/chat-120-finalizer-artifact/eszip-attempt-1/bundle.log)

## Redacted staging configuration and compatibility

| Item | Verified evidence and required decision |
| --- | --- |
| Legacy gateway JWT | Owner Settings screenshot confirms the incumbent's **Verify JWT with legacy secret** is on. The frozen `supabase/config.toml` has no finalizer-specific JWT stanza. Record `verify_jwt=true` explicitly in the proposed finalizer release configuration. |
| Staging user JWT | The candidate forwards the bearer to Supabase Auth `getUser()`, returns 401 if user authentication fails, then checks the healthy-generation service fence before handling requests. The retained local fixtures cover handler behavior with synthetic auth. Actual staged user-session signing compatibility with the enabled gateway remains unverified. Require a redacted issuer and signing-key-class match for user sessions from the candidate staging client. Expected issuer is `https://xsgzxadwuxuziubglvps.supabase.co/auth/v1`. Keep tokens, key material and secret values out of the receipt. |
| Atomic finalization | Proposed during the maintenance hold: explicitly attest `CHAT_ATTACHMENT_ATOMIC_FINALIZATION_ENABLED=false` on the candidate. Source defaults to enabled when absent. The flag holds new atomic publication and preserves authorized exact replay and status lookup. Maintain the separate stage admission boundary. The current effective hosted flag is unverified. |
| Fallback | The retained catalog records active staging v62, `a0a8d951-4d3f-49d5-b94a-f6c00c7293f4`, with gateway JWT on and immutable digest unavailable. No retained fallback proves immutable bytes and upgraded-schema compatibility. Use the continued-hold disposition if the finalizer change fails. |

[Owner evidence and required disposition](betweener-1-2-0-chat-staging-deployment-authorization.md#owner-dashboard-evidence-for-chat-attachment-finalize) · [Candidate authorization and flag](../../supabase/functions/chat-attachment-finalize/index.ts#L1352) · [Local compatibility tests](chat-m1-4-photo-media-compatibility.md) · [Retained stage catalog](betweener-1-2-0-chat-staging-final-evidence.md#edge-and-schedule-readback)

## Compatible deployment order

The finalizer depends directly on candidate migrations **2–3, 6, 8–9, 15 and 17–18**, covering attachment authority, current consent and bilateral blocking, immutable media recovery, terminal outcome and decision retention, and the healthy-generation and service-route fences. Inherited requirements cover v3/v4 and cancellation contracts (`20260803120000`, `20260804120000`, `20260919120000`), media provenance (`20260921123000`), moderation decision recording (`20260904113000`) and relationship acceptance (`20261028064220`). Migration 9 supplies the service-only outcome RPC. Migrations 19–20 are part of the complete staging candidate and govern push rather than finalization. [Inherited prerequisites and SQL order](betweener-1-2-0-chat-release-plan.md#3-exact-database-and-edge-order)

Under the existing change approval, first verify the exact staged migration prefix, then apply only the approved missing suffix of the ordered 20-file chain. Read back healthy segment 1, stage target/cluster binding, empty recovery head, finalizer service RPC grants and compatible Storage/media policies. Apply the direct Edge wave in order `private-message-guard-send` → `chat-attachment-finalize` → `chat-attachment-consume`. Keep ordinary admission, delivery, DR activation and attachment retention under their existing planned holds. Functional smoke and changes to admission require separate scope. [Current staging sequence and holds](betweener-1-2-0-chat-package-a-execution-proposal.md#approval-1--staging-change-window)

## Smallest next evidence

Supply either an owner/CI-produced immutable packaging receipt for the exact candidate upload, or the complete approved offline dependency cache with resolved-graph integrity and the pinned deployment packager. With the latter, rebuild twice, compare artifact SHA-256 values and document how the approved deployment path uses those bytes. Attach the redacted JWT and atomic-publication attestations above. Keep the finalizer and wider staging approval blocked until those inputs and the existing change gates pass.

No source or migration was modified. No function invocation, deployment, secrets access, hosted request, new project or provider spending occurred.
