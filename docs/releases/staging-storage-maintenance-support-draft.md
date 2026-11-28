# Draft: Supabase staging Storage maintenance question

**Draft only; not sent.**

**Superseded 28 November 2026.** The managed-Storage-trigger design below is no longer current. Do not contact Supabase about this draft. Use the [BMRE 2.0 staging execution packet](bmre-2-0-staging-execution-packet-20261128.md), whose self-service credential rotation, complete deployed-function inventory and 24-hour capability drain replace the former enquiry path.

Subject: Supported way to fence Storage writes during a staging database migration

Hello Supabase Support,

We are preparing a maintenance window for our existing staging project `xsgzxadwuxuziubglvps` in `eu-north-1`. Our Chat upgrade changes database functions and must preserve existing private Storage objects and pending uploads while schema and application versions are mixed.

Our planned database-side maintenance fence would install an `ENABLE ALWAYS` trigger on `storage.objects`. A verified direct `postgres` connection can create triggers on that table but cannot assume its owner, `supabase_storage_admin`, to change the trigger's enabled mode. We understand that Supabase recommends treating the Storage schema as read-only, and we do not want to change managed ownership or grant ourselves a reserved role.

What supported approach should we use to temporarily prevent **new and already-authorized** writes or deletes in specific private buckets during this migration, while preserving reads and unrelated buckets? In particular:

1. How should the approach handle service-role/privileged writes, in-flight requests, previously issued signed upload URLs and resumable uploads?
2. Is there a supported way to drain or invalidate those capabilities and verify the fence before applying SQL, without deleting objects?
3. Can Supabase provide an owner-authorized, scoped maintenance operation if a database-level fence is necessary, or is a different supported mechanism recommended?
4. How can we verify that the fence is effective and reverse it safely after the migration?

We are asking for guidance only. Please do not modify the project, rotate credentials, suspend the project or access, alter or delete any stored objects without an explicit coordinated change request.
