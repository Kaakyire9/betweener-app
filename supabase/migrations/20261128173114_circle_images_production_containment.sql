-- Contain the private production circle-images bucket without changing Circle
-- product authority. Reads follow approved public visibility, ownership,
-- membership and pending-invitation rules. Writes match the existing
-- rpc_update_circle_image creator-or-platform-admin authority.
begin;

do $guard$
declare
  policy_count integer;
  policy_bundle_sha256 text;
begin
  if not exists (
    select 1 from storage.buckets
    where id = 'circle-images' and name = 'circle-images' and not public
  ) then
    raise exception 'circle-images containment refused: private bucket metadata drifted';
  end if;

  if to_regprocedure('public.can_read_circle_image_object(text)') is not null
     or to_regprocedure('public.can_manage_circle_image_object(text)') is not null then
    raise exception 'circle-images containment refused: helper collision';
  end if;

  if not exists (
    select 1 from pg_proc p join pg_roles owner_role on owner_role.oid=p.proowner
    where p.oid='public.is_admin_user(uuid)'::regprocedure
      and owner_role.rolname='postgres'
      and p.prosecdef
      and p.proconfig=array['search_path=public']::text[]
      and encode(extensions.digest(replace(p.prosrc,E'\r\n',E'\n'),'sha256'),'hex')
        = '2c53b12cc2bd61086389fa92f00bb0cc715bbf41522470e9e7122d5daee96ca0'
      and not exists (
        select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        where acl.grantee=0 and acl.privilege_type='EXECUTE'
      )
      and has_function_privilege('authenticated',p.oid,'EXECUTE')
      and has_function_privilege('service_role',p.oid,'EXECUTE')
  ) then
    raise exception 'circle-images containment refused: admin authority drifted';
  end if;

  if not exists (
    select 1 from pg_proc p join pg_roles owner_role on owner_role.oid=p.proowner
    where p.oid='public.rpc_update_circle_image(uuid,uuid,text)'::regprocedure
      and owner_role.rolname='postgres'
      and p.prosecdef
      and p.proconfig=array['search_path=public, pg_catalog','row_security=off']::text[]
      and encode(extensions.digest(replace(p.prosrc,E'\r\n',E'\n'),'sha256'),'hex')
        = '1a4cc4cf18f5595a89330abbe44ce46e2acf859d41fc644c936a53984f1c25b2'
      and not exists (
        select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl
        where acl.grantee=0 and acl.privilege_type='EXECUTE'
      )
      and has_function_privilege('authenticated',p.oid,'EXECUTE')
      and has_function_privilege('service_role',p.oid,'EXECUTE')
  ) then
    raise exception 'circle-images containment refused: image update authority drifted';
  end if;

  if (select count(*) from information_schema.columns
      where table_schema='public' and (table_name,column_name) in (
        ('circles','id'),('circles','created_by_user_id'),('circles','created_by_profile_id'),
        ('circles','status'),('circles','archived_at'),('circles','visibility_scope'),
        ('circles','visibility'),('profiles','id'),('profiles','user_id'),
        ('profiles','deleted_at'),('circle_members','circle_id'),
        ('circle_members','profile_id'),('circle_members','user_id'),
        ('circle_members','status'),('circle_invitations','circle_id'),
        ('circle_invitations','invited_profile_id'),('circle_invitations','status'),
        ('circle_invitations','expires_at')
      )) <> 18 then
    raise exception 'circle-images containment refused: Circle authority schema drifted';
  end if;

  select count(*),
         encode(extensions.digest(string_agg(concat_ws('|',policyname,roles::text,cmd,
           coalesce(qual,''),coalesce(with_check,'')), E'\n' order by policyname),'sha256'),'hex')
    into policy_count, policy_bundle_sha256
  from pg_policies
  where schemaname='storage' and tablename='objects'
    and policyname in (
      'circle images read','circle images upload','circle images update','circle images delete'
    );

  if policy_count <> 4
     or policy_bundle_sha256 <> 'a2309240f437cadcdcc206ed06ae5339ea8b73afd294fdb60e025e5e7be9b43a' then
    raise exception 'circle-images containment refused: policy drifted (%, %)',
      policy_count, policy_bundle_sha256;
  end if;
end
$guard$;

create function public.can_read_circle_image_object(p_object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_catalog
set row_security = off
as $function$
declare
  actor uuid := auth.uid();
  circle_text text := split_part(coalesce(p_object_name,''),'/',1);
  v_circle_id uuid;
begin
  if actor is null
     or circle_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    return false;
  end if;
  v_circle_id := circle_text::uuid;

  return public.is_admin_user(actor)
    or exists (
      select 1
      from public.circles circle_row
      left join public.profiles creator on creator.id=circle_row.created_by_profile_id
      where circle_row.id=v_circle_id
        and (
          circle_row.created_by_user_id=actor
          or (creator.user_id=actor and creator.deleted_at is null)
          or (
            circle_row.status='approved'
            and circle_row.archived_at is null
            and circle_row.visibility_scope<>'invite_only'
            and circle_row.visibility='public'
          )
        )
    )
    or exists (
      select 1
      from public.circle_members member
      join public.profiles member_profile on member_profile.id=member.profile_id
      where member.circle_id=v_circle_id
        and member.status='active'
        and member_profile.deleted_at is null
        and (member.user_id=actor or member_profile.user_id=actor)
    )
    or exists (
      select 1
      from public.circle_invitations invitation
      join public.profiles invited_profile on invited_profile.id=invitation.invited_profile_id
      where invitation.circle_id=v_circle_id
        and invitation.status='pending'
        and invitation.expires_at>timezone('utc',now())
        and invited_profile.user_id=actor
        and invited_profile.deleted_at is null
    );
end
$function$;

create function public.can_manage_circle_image_object(p_object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_catalog
set row_security = off
as $function$
declare
  actor uuid := auth.uid();
  circle_text text := split_part(coalesce(p_object_name,''),'/',1);
  v_circle_id uuid;
begin
  if actor is null
     or circle_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    return false;
  end if;
  v_circle_id := circle_text::uuid;

  return public.is_admin_user(actor)
    or exists (
      select 1
      from public.circles circle_row
      join public.profiles creator on creator.id=circle_row.created_by_profile_id
      where circle_row.id=v_circle_id
        and creator.user_id=actor
        and creator.deleted_at is null
    );
end
$function$;

revoke all on function public.can_read_circle_image_object(text)
from public,anon,authenticated,service_role;
revoke all on function public.can_manage_circle_image_object(text)
from public,anon,authenticated,service_role;
grant execute on function public.can_read_circle_image_object(text) to authenticated;
grant execute on function public.can_manage_circle_image_object(text) to authenticated;

drop policy "circle images read" on storage.objects;
drop policy "circle images upload" on storage.objects;
drop policy "circle images update" on storage.objects;
drop policy "circle images delete" on storage.objects;

create policy "circle images read" on storage.objects
for select to authenticated
using (bucket_id='circle-images' and public.can_read_circle_image_object(name));

create policy "circle images upload" on storage.objects
for insert to authenticated
with check (bucket_id='circle-images' and public.can_manage_circle_image_object(name));

create policy "circle images update" on storage.objects
for update to authenticated
using (bucket_id='circle-images' and public.can_manage_circle_image_object(name))
with check (bucket_id='circle-images' and public.can_manage_circle_image_object(name));

create policy "circle images delete" on storage.objects
for delete to authenticated
using (bucket_id='circle-images' and public.can_manage_circle_image_object(name));

commit;
