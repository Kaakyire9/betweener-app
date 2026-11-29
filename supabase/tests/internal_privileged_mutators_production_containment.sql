-- Synthetic data only, in a disposable schema-only database.
\set ON_ERROR_STOP on
begin;

do $$
declare signature text;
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
    if has_function_privilege('anon', signature, 'EXECUTE')
      or has_function_privilege('authenticated', signature, 'EXECUTE') then
      raise exception 'client can execute internal mutator %', signature;
    end if;
    if not has_function_privilege('service_role', signature, 'EXECUTE') then
      raise exception 'service role grant lost for %', signature;
    end if;
  end loop;
end;
$$;

set local role service_role;
select public.backfill_profile_country_codes('{}'::uuid[]);
select public.backfill_profile_ghana_locality_promotions('{}'::uuid[]);
select public.backfill_profile_location_labels('{}'::uuid[]);
select public.backfill_profile_region_city_promotions('{}'::uuid[]);
select public.cleanup_stale_circle_love_seats('e0110000-0000-4000-8000-000000000099');
select public.enqueue_vibes_v4_metric_refresh(null, false, false, false, null);
select public.notify_internal_admin_queue_item('fixture', null, 'fixture', '{}'::jsonb);
select public.refresh_profile_recommendation_quality_metrics('{}'::uuid[]);
select public.refresh_profile_visibility_entitlements('{}'::uuid[]);
select public.refresh_viewer_profile_behavior_summary(
  'e0110000-0000-4000-8000-000000000099', '{}'::uuid[]);
select public.reset_daily_superlikes();
select public.rpc_process_vibes_v4_jobs(1, 1, 1, interval '100 years', interval '100 years', interval '100 years');

set local role authenticated;
select set_config('request.jwt.claim.role', 'authenticated', true);
select set_config('request.jwt.claim.sub', 'e0110000-0000-4000-8000-000000000003', true);
do $$
declare signature text;
begin
  foreach signature in array array[
    'public.backfill_profile_country_codes(uuid[])',
    'public.cleanup_stale_circle_love_seats(uuid)',
    'public.enqueue_vibes_v4_metric_refresh(uuid,boolean,boolean,boolean,text)',
    'public.notify_internal_admin_queue_item(text,uuid,text,jsonb)',
    'public.reset_daily_superlikes()',
    'public.rpc_process_vibes_v4_jobs(integer,integer,integer,interval,interval,interval)'
  ] loop
    begin
      execute format('select %s', case signature
        when 'public.backfill_profile_country_codes(uuid[])' then 'public.backfill_profile_country_codes(''{}''::uuid[])'
        when 'public.cleanup_stale_circle_love_seats(uuid)' then 'public.cleanup_stale_circle_love_seats(null)'
        when 'public.enqueue_vibes_v4_metric_refresh(uuid,boolean,boolean,boolean,text)' then
          'public.enqueue_vibes_v4_metric_refresh(null,false,false,false,null)'
        when 'public.notify_internal_admin_queue_item(text,uuid,text,jsonb)' then
          'public.notify_internal_admin_queue_item(''fixture'',null,''fixture'',''{}''::jsonb)'
        when 'public.reset_daily_superlikes()' then 'public.reset_daily_superlikes()'
        else 'public.rpc_process_vibes_v4_jobs(1,1,1,interval ''1 hour'',interval ''1 hour'',interval ''1 hour'')'
      end);
      raise exception 'authenticated direct call succeeded for %', signature;
    exception when insufficient_privilege then null;
    end;
  end loop;

  if not has_function_privilege('authenticated',
      'public.rpc_list_circle_love_seats_for_host(uuid,uuid)', 'EXECUTE')
    or not has_function_privilege('authenticated',
      'public.rpc_nominate_circle_love_seat(uuid,uuid,uuid,text,text)', 'EXECUTE') then
    raise exception 'authenticated circle wrapper RPC grant lost';
  end if;
end;
$$;

set local role anon;
do $$
begin
  begin
    perform public.reset_daily_superlikes();
    raise exception 'anonymous reset call succeeded';
  exception when insufficient_privilege then null;
  end;
end;
$$;

select 'internal_privileged_mutators_production_containment: PASS';
rollback;
