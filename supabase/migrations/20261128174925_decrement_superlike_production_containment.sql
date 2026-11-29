begin;

-- Preserve the installed-client RPC while binding an authenticated call to
-- the caller's own profile. Service workers retain the reviewed override.
-- Refuse to replace the function if production has drifted.
do $guard$
declare
  function_oid oid := to_regprocedure('public.decrement_superlike(uuid)')::oid;
  actual_execute_grantees text[];
begin
  if function_oid is null then
    raise exception 'decrement_superlike containment refused: function is missing';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_roles owner_role on owner_role.oid = p.proowner
    where p.oid = function_oid
      and owner_role.rolname = 'postgres'
      and p.prosecdef
      and p.proconfig = array['search_path=public, pg_catalog']::text[]
      and encode(extensions.digest(replace(p.prosrc, E'\r\n', E'\n'), 'sha256'), 'hex')
        = 'a8ac89e6116910d13d00a3bca173183e4eb36de842e9a459e36a6e5a4a7d3282'
  ) then
    raise exception 'decrement_superlike containment refused: definition metadata drifted';
  end if;

  select array_agg(coalesce(grantee_role.rolname, 'PUBLIC') order by coalesce(grantee_role.rolname, 'PUBLIC'))
    into actual_execute_grantees
  from pg_proc p
  cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
  left join pg_roles grantee_role on grantee_role.oid = acl.grantee
  where p.oid = function_oid
    and acl.privilege_type = 'EXECUTE';

  if actual_execute_grantees is distinct from
    array['PUBLIC','anon','authenticated','postgres','service_role']::text[] then
    raise exception 'decrement_superlike containment refused: ACL drifted';
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'user_id' and udt_name = 'uuid'
  ) then
    raise exception 'decrement_superlike containment refused: profile ownership column drifted';
  end if;
end
$guard$;

create or replace function public.decrement_superlike(p_profile_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_catalog
as $function$
declare
  new_count integer;
  actor_user_id uuid := auth.uid();
  claim_role text := coalesce(auth.jwt()->>'role', '');
  previous_server_managed_update text := current_setting('app.server_managed_update', true);
begin
  if claim_role <> 'service_role' and not exists (
    select 1
    from public.profiles profile
    where profile.id = p_profile_id
      and profile.user_id = actor_user_id
  ) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  perform set_config('app.server_managed_update', 'on', true);
  begin
    update public.profiles
    set superlikes_left = superlikes_left - 1,
        updated_at = now()
    where id = p_profile_id
      and superlikes_left > 0
    returning superlikes_left into new_count;
  exception when others then
    perform set_config('app.server_managed_update', coalesce(previous_server_managed_update, ''), true);
    raise;
  end;
  perform set_config('app.server_managed_update', coalesce(previous_server_managed_update, ''), true);

  if new_count is null then
    raise exception 'NO_SUPERLIKES';
  end if;

  return new_count;
end;
$function$;

revoke execute on function public.decrement_superlike(uuid) from public, anon;
grant execute on function public.decrement_superlike(uuid) to authenticated, service_role;

commit;
