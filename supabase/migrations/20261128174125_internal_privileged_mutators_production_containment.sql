begin;

-- Production-only containment for internal maintenance and trigger helpers.
-- Normal clients reach these operations through the reviewed wrapper RPCs and
-- database triggers; background processors use service_role. Refuse to alter
-- grants if any reviewed production definition or ACL has drifted.
do $guard$
declare
  target record;
  function_oid oid;
  actual_execute_grantees text[];
begin
  for target in
    select *
    from (values
      ('public.backfill_profile_country_codes(uuid[])',
        '7046a51c5e807b24135b39a3e9b298670fcb65930abaf18d668c36091ba53028',
        array['anon','authenticated','postgres','service_role']::text[],
        array['search_path=public, pg_catalog']::text[]),
      ('public.backfill_profile_ghana_locality_promotions(uuid[])',
        'c18a665d4e5f28b1399ec95e67a17202f49d44df6d84ceda5c9e37e003f3e994',
        array['anon','authenticated','postgres','service_role']::text[],
        array['search_path=public, pg_catalog']::text[]),
      ('public.backfill_profile_location_labels(uuid[])',
        '84d1e6566049dc42184a373737235f886a18555d74ee11a3c5ee0657508a6796',
        array['anon','authenticated','postgres','service_role']::text[],
        array['search_path=public, pg_catalog']::text[]),
      ('public.backfill_profile_region_city_promotions(uuid[])',
        'a35dd4e7864d8787d4bbaf22b8841e3592d3cdbc64a222ebe1da48b37b2b6af2',
        array['anon','authenticated','postgres','service_role']::text[],
        array['search_path=public, pg_catalog']::text[]),
      ('public.cleanup_stale_circle_love_seats(uuid)',
        'f07b0081932dbe60c24e46314b1574042733b10ce565293a54735cf7bcad79d5',
        array['anon','authenticated','postgres','service_role']::text[],
        array['search_path=public, pg_catalog']::text[]),
      ('public.enqueue_vibes_v4_metric_refresh(uuid,boolean,boolean,boolean,text)',
        'f9075864c4c6ca6edbd3fb4f38de1b4342dc9cca502f0e81eed903651703bf83',
        array['anon','authenticated','postgres','service_role']::text[],
        array['search_path=public, pg_catalog']::text[]),
      ('public.notify_internal_admin_queue_item(text,uuid,text,jsonb)',
        'b763731419babd2cec7e5baefbd8834f4756b260a050ae4b0667b9353f663c69',
        array['PUBLIC','anon','authenticated','postgres','service_role']::text[],
        array['search_path=public']::text[]),
      ('public.refresh_profile_recommendation_quality_metrics(uuid[])',
        '1277f1c2be9909246b6b1b640bc089f299aa03a488e5f56f6437e72140852c7f',
        array['anon','authenticated','postgres','service_role']::text[],
        array['search_path=public, pg_catalog']::text[]),
      ('public.refresh_profile_visibility_entitlements(uuid[])',
        '2469e63e8a62440e67f3c930a55589526516d2b3564a7b2743646207f6f1d12e',
        array['anon','authenticated','postgres','service_role']::text[],
        array['search_path=public, pg_catalog']::text[]),
      ('public.refresh_viewer_profile_behavior_summary(uuid,uuid[])',
        'b28fe8d237357d6210e87e86aa8ba4acd916d1e1c306c3d3043f2880c0fac9ee',
        array['anon','authenticated','postgres','service_role']::text[],
        array['search_path=public, pg_catalog']::text[]),
      ('public.reset_daily_superlikes()',
        '93946efd1260fb5e43a74b84b7b65fd876c0d52fccd16da82ccf27bf972e604b',
        array['PUBLIC','anon','authenticated','postgres','service_role']::text[],
        array['search_path=public, pg_catalog']::text[]),
      ('public.rpc_process_vibes_v4_jobs(integer,integer,integer,interval,interval,interval)',
        '618e3b43e09abf871920176fefade6a1ba75b159a76654ecdb2ef310ef6224cf',
        array['anon','authenticated','postgres','service_role']::text[],
        array['search_path=public, pg_catalog']::text[])
    ) expected(signature, normalized_body_sha256, execute_grantees, function_config)
  loop
    function_oid := to_regprocedure(target.signature)::oid;
    if function_oid is null then
      raise exception 'internal mutator containment refused: missing %', target.signature;
    end if;

    if not exists (
      select 1
      from pg_proc p
      join pg_roles owner_role on owner_role.oid = p.proowner
      where p.oid = function_oid
        and owner_role.rolname = 'postgres'
        and p.prosecdef
        and p.proconfig = target.function_config
        and encode(extensions.digest(replace(p.prosrc, E'\r\n', E'\n'), 'sha256'), 'hex')
          = target.normalized_body_sha256
    ) then
      raise exception 'internal mutator containment refused: definition metadata drifted for %', target.signature;
    end if;

    select array_agg(coalesce(grantee_role.rolname, 'PUBLIC') order by coalesce(grantee_role.rolname, 'PUBLIC'))
      into actual_execute_grantees
    from pg_proc p
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
    left join pg_roles grantee_role on grantee_role.oid = acl.grantee
    where p.oid = function_oid
      and acl.privilege_type = 'EXECUTE';

    if actual_execute_grantees is distinct from target.execute_grantees then
      raise exception 'internal mutator containment refused: ACL drifted for %', target.signature;
    end if;
  end loop;
end
$guard$;

revoke execute on function
  public.backfill_profile_country_codes(uuid[]),
  public.backfill_profile_ghana_locality_promotions(uuid[]),
  public.backfill_profile_location_labels(uuid[]),
  public.backfill_profile_region_city_promotions(uuid[]),
  public.cleanup_stale_circle_love_seats(uuid),
  public.enqueue_vibes_v4_metric_refresh(uuid, boolean, boolean, boolean, text),
  public.notify_internal_admin_queue_item(text, uuid, text, jsonb),
  public.refresh_profile_recommendation_quality_metrics(uuid[]),
  public.refresh_profile_visibility_entitlements(uuid[]),
  public.refresh_viewer_profile_behavior_summary(uuid, uuid[]),
  public.reset_daily_superlikes(),
  public.rpc_process_vibes_v4_jobs(integer, integer, integer, interval, interval, interval)
from public, anon, authenticated;

commit;
