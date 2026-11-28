# Chat summary writer permission review — 27 November 2026

**Status: local proposal; not applied to production.** This change is independently reviewable and does not depend on enabling BMRE public reads, unread overlays or media reservations.

The proposed migration is [`20261126080022_chat_summary_writer_execution.sql`](../../supabase/migrations/20261126080022_chat_summary_writer_execution.sql), SHA-256 `045a2b91d4b7dbcb844b584944668f0ed79e132b60c8073bd7e21b9ee6a3a8dd`. It revokes `EXECUTE` from `PUBLIC`, `anon` and `authenticated` on exactly these overloads:

- `public.upsert_chat_conversation_summary_from_message(uuid,uuid,uuid,integer)`
- `public.refresh_chat_conversation_summary(uuid,uuid)`
- `public.refresh_chat_conversation_summary_unchecked(uuid,uuid)`

It does not revoke the existing `service_role` grant or change reader APIs. The 27 November production catalog read reported all three effectively executable by client roles, with privileged owners. Staging was reported to deny direct client execution. These are catalog observations; no production function or user row was invoked or inspected.

`node scripts/test-chat-summary-writer-local.cjs` passed on 27 November in a disposable, network-disabled local database. The [fixture](../../supabase/tests/chat_summary_writer_execution.sql) verifies effective anonymous and authenticated denial for all three signatures, actual successful `service_role` calls, preserved authenticated reader and legacy read APIs, and synthetic message, read, hide and reaction trigger paths. The container was removed after the run. The first sandboxed start failed before the fixture with `LOCAL_DOCKER_FAILED`; the authorized local-Docker rerun passed. This is a schema clone, not the production catalog or an installed-client test.

Source searches found the expected internal trigger chains and no literal direct calls from the searched app, component, library, feature and Edge sources or the recorded older reference revisions. Dynamic or external clients, exact installed binaries and every production service caller remain unverified. Before a separately authorized rollout, compare target signatures, ownership, inherited grants, role membership and function/trigger definitions; inventory legitimate direct service and client callers; test with the actual execution roles and prepare a reviewed forward repair. Restoring broad client grants would reopen the original exposure and is not a safe default rollback. No production change is authorized by this document.
