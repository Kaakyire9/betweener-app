-- Catalog-only verifier. It does not read Storage objects or application rows.
do $verify$
declare
  policy_count integer;
  helper_oid oid;
  helper_signature text;
begin
  if not exists (select 1 from storage.buckets where id='circle-images' and not public) then
    raise exception 'circle-images private bucket is missing';
  end if;

  foreach helper_signature in array array[
    'public.can_read_circle_image_object(text)',
    'public.can_manage_circle_image_object(text)'
  ] loop
    helper_oid := to_regprocedure(helper_signature)::oid;
    if helper_oid is null then raise exception 'missing helper %',helper_signature; end if;
    if not has_function_privilege('authenticated',helper_oid,'EXECUTE')
      or has_function_privilege('anon',helper_oid,'EXECUTE')
      or has_function_privilege('service_role',helper_oid,'EXECUTE') then
      raise exception 'unexpected helper ACL for %',helper_signature;
    end if;
  end loop;

  select count(*) into policy_count
  from pg_policies
  where schemaname='storage' and tablename='objects'
    and policyname in ('circle images read','circle images upload','circle images update','circle images delete')
    and roles='{authenticated}'::name[]
    and (coalesce(qual,'') like '%can_%circle_image_object(name)%'
      or coalesce(with_check,'') like '%can_%circle_image_object(name)%');
  if policy_count<>4 then raise exception 'expected contained circle-images policies, found %',policy_count; end if;

  if encode(extensions.digest(replace(
      (select p.prosrc from pg_proc p where p.oid='public.rpc_update_circle_image(uuid,uuid,text)'::regprocedure),
      E'\r\n',E'\n'),'sha256'),'hex')
      <> '1a4cc4cf18f5595a89330abbe44ce46e2acf859d41fc644c936a53984f1c25b2' then
    raise exception 'rpc_update_circle_image changed unexpectedly';
  end if;
end
$verify$;

select 'circle_images_production_containment: PASS' as result;
