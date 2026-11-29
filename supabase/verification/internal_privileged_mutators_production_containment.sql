-- Catalog-only verifier. This does not invoke a function or inspect app rows.
do $verify$
declare
  signature text;
  function_oid oid;
begin
  foreach signature in array array[
    'public.backfill_profile_country_codes(uuid[])',
    'public.backfill_profile_ghana_locality_promotions(uuid[])',
    'public.backfill_profile_location_labels(uuid[])',
    'public.backfill_profile_region_city_promotions(uuid[])',
    'public.cleanup_stale_circle_love_seats(uuid)',
    'public.enqueue_vibes_v4_metric_refresh(uuid,boolean,boolean,boolean,text)',
    'public.notify_internal_admin_queue_item(text,uuid,text,jsonb)',
    'public.refresh_profile_recommendation_quality_metrics(uuid[])',
    'public.refresh_profile_visibility_entitlements(uuid[])',
    'public.refresh_viewer_profile_behavior_summary(uuid,uuid[])',
    'public.reset_daily_superlikes()',
    'public.rpc_process_vibes_v4_jobs(integer,integer,integer,interval,interval,interval)'
  ] loop
    function_oid := to_regprocedure(signature)::oid;
    if function_oid is null then
      raise exception 'missing contained function %', signature;
    end if;
    -- anon inherits PUBLIC privileges, so this also detects a surviving
    -- PUBLIC execute grant without treating PUBLIC as a catalog role.
    if has_function_privilege('anon', function_oid, 'EXECUTE')
      or has_function_privilege('authenticated', function_oid, 'EXECUTE') then
      raise exception 'client role can still execute %', signature;
    end if;
    if not has_function_privilege('service_role', function_oid, 'EXECUTE') then
      raise exception 'service role lost execution on %', signature;
    end if;
  end loop;

  foreach signature in array array[
    'public.rpc_list_circle_love_seats_for_host(uuid,uuid)',
    'public.rpc_nominate_circle_love_seat(uuid,uuid,uuid,text,text)'
  ] loop
    function_oid := to_regprocedure(signature)::oid;
    if function_oid is null or not has_function_privilege('authenticated', function_oid, 'EXECUTE') then
      raise exception 'authenticated wrapper RPC was not preserved: %', signature;
    end if;
  end loop;

  function_oid := to_regprocedure('public.rpc_apply_profile_guard_semantic_decision(uuid,text,jsonb,jsonb)')::oid;
  if function_oid is null or not has_function_privilege('service_role', function_oid, 'EXECUTE') then
    raise exception 'profile guard service wrapper was not preserved';
  end if;
end
$verify$;

select 'internal_privileged_mutators_production_containment: PASS' as result;
