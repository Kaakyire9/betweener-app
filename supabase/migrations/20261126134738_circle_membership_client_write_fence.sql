-- Local candidate, NOT deployed. Prevent client table writes from assigning
-- membership, role, status or historical timestamps. Existing Circle RPCs
-- execute as their database owner and must continue to enforce actor checks.
-- This does not attest historical records or qualify account succession.
revoke insert, update, delete, truncate, references, trigger
  on table public.circle_members from public, anon, authenticated;
