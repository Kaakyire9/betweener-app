-- A separate, TLS-verified staging connection runs one observation at a time.
-- Supply the exact runner tuple as runner_pid, runner_backend_start, runner_tag.
-- Repeat in fresh transactions for timing. This file never signals a backend.
\set ON_ERROR_STOP on
begin read only;
set local statement_timeout = '10s';

with expected as (
  select :'runner_pid'::integer as pid,
    :'runner_backend_start'::timestamptz as backend_start,
    :'runner_tag'::text as run_tag
), staging as materialized (
  select current_database() = 'postgres'
    and exists (
      select 1 from private.push_config where id = 1
      and webhook_url = 'https://xsgzxadwuxuziubglvps.supabase.co/functions/v1/push-notifications'
    ) and exists (
      select 1 from private.push_application_config where id
      and app_environment = 'staging'
      and application_id = 'com.aduboffour.betweener.staging'
      and expo_project_id = '7f38a835-2da7-419b-a20b-e1a12e021547'::uuid
    ) as matches
), runner as materialized (
  select a.pid, a.backend_start, a.application_name, a.usename, a.xact_start,
    a.wait_event_type, role.rolsuper
  from expected e
  cross join staging st
  join pg_catalog.pg_stat_activity a on a.pid = e.pid
  join pg_catalog.pg_roles role on role.oid = a.usesysid
  where st.matches and e.pid <> pg_backend_pid()
    and e.run_tag <> '' and octet_length(e.run_tag) <= 63
    and a.datname = current_database() and a.backend_type = 'client backend'
    and a.backend_start = e.backend_start and a.application_name = e.run_tag
), waiting_pids as materialized (
  -- pg_locks exposes waiting PIDs even when details in another user's
  -- pg_stat_activity row are hidden. Only aggregate edges are returned.
  select distinct lk.pid
  from pg_catalog.pg_locks lk
  join pg_catalog.pg_stat_activity a on a.pid = lk.pid
  where not lk.granted and a.datname = current_database()
), other_waiters as (
  select w.pid from runner r join waiting_pids w on w.pid <> r.pid
  where r.pid = any(pg_catalog.pg_blocking_pids(w.pid))
), observer as (
  select session_user as login, current_user as effective_role,
    role.rolsuper as superuser,
    pg_has_role(current_user, 'pg_signal_backend', 'USAGE') as inherits_signal_role,
    has_function_privilege(current_user, 'pg_catalog.pg_cancel_backend(integer)', 'EXECUTE') as cancel_execute,
    has_function_privilege(current_user, 'pg_catalog.pg_blocking_pids(integer)', 'EXECUTE') as blocker_execute,
    ssl.ssl as tls
  from pg_catalog.pg_roles role cross join pg_catalog.pg_stat_ssl ssl
  where role.rolname = current_user and ssl.pid = pg_backend_pid()
)
select jsonb_build_object(
  'observedAt', clock_timestamp(),
  'targetMatches', st.matches,
  'readOnly', current_setting('transaction_read_only') = 'on',
  'observer', jsonb_build_object(
    'pid', pg_backend_pid(), 'login', o.login, 'role', o.effective_role, 'tls', o.tls,
    'signalRoleUsage', o.inherits_signal_role, 'superuser', o.superuser,
    'cancelFunctionExecute', o.cancel_execute, 'blockingFunctionExecute', o.blocker_execute
  ),
  'pidPresent', case when st.matches then exists (
    select 1 from pg_catalog.pg_stat_activity a where a.pid = e.pid and a.datname = current_database()
  ) else null end,
  'exactRunnerVisible', r.pid is not null,
  'runner', case when r.pid is not null then jsonb_build_object(
    'pid', r.pid, 'backendStart', r.backend_start, 'runTag', r.application_name,
    'login', r.usename, 'transactionOpen', r.xact_start is not null,
    'lockWait', coalesce(r.wait_event_type = 'Lock', false),
    'blockingPidCount', cardinality(pg_catalog.pg_blocking_pids(r.pid)),
    'otherWaiterCount', (select count(*) from other_waiters),
    'grantedLockCount', (select count(*) from pg_catalog.pg_locks where pid = r.pid and granted),
    'sameRole', r.usename = o.effective_role,
    'runnerRoleUsage', pg_has_role(o.effective_role, r.usename, 'USAGE'),
    'catalogCancelEligible', o.cancel_execute and (
      o.superuser or (not r.rolsuper and (
        pg_has_role(o.effective_role, r.usename, 'USAGE') or o.inherits_signal_role
      ))
    )
  ) else null end
)
from expected e cross join staging st cross join observer o left join runner r on true;

rollback;
