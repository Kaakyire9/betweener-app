-- The verification launcher keeps this read-only transaction open long enough
-- for a distinct observer to match the backend. It then explicitly rolls back.
begin read only;
set local lock_timeout = '5s';
set local statement_timeout = '10s';

with scope(name) as (values
  ('public.messages'), ('public.message_edits'), ('public.message_reactions'),
  ('public.message_hides'), ('public.message_pins'), ('public.message_views'),
  ('public.message_attachments'), ('public.message_attachment_secrets'),
  ('public.chat_conversation_summaries'), ('public.approved_chat_media_objects'),
  ('public.chat_attachment_cancellations'), ('public.chat_attachment_cleanup_queue'),
  ('public.chat_attachment_finalization_keys'), ('public.chat_media_album_item_cancellations'),
  ('public.chat_image_moderation_receipts'), ('public.view_once_moderation_receipts'),
  ('storage.objects')
), relations as materialized (
  select s.name, c.oid, c.relowner, c.relnamespace
  from scope s left join pg_catalog.pg_class c on c.oid=to_regclass(s.name)
), stage as materialized (
  select current_database()='postgres'
    and exists (
      select 1 from private.push_config where id=1
        and webhook_url='https://xsgzxadwuxuziubglvps.supabase.co/functions/v1/push-notifications'
    ) and exists (
      select 1 from private.push_application_config where id
        and app_environment='staging' and application_id='com.aduboffour.betweener.staging'
        and expo_project_id='7f38a835-2da7-419b-a20b-e1a12e021547'::uuid
    ) as matches
)
select jsonb_build_object(
  'observedAt', clock_timestamp(), 'targetMatches', stage.matches,
  'database', current_database(), 'login', session_user, 'role', current_user,
  'roleSetting', current_setting('role'), 'readOnly', current_setting('transaction_read_only')='on',
  'lockTimeout', current_setting('lock_timeout'), 'pid', pg_backend_pid(),
  'backendStart', activity.backend_start::text, 'runTag', activity.application_name,
  'tls', ssl.ssl, 'tlsVersion', ssl.version,
  'privateSchema', has_schema_privilege('private','USAGE') and has_schema_privilege('private','CREATE'),
  'publicSchema', has_schema_privilege('public','USAGE') and has_schema_privilege('public','CREATE'),
  'storageSchema', has_schema_privilege('storage','USAGE'),
  'pgControlExecute', has_function_privilege('pg_catalog.pg_control_system()','EXECUTE'),
  'missingRelations', array(select name from relations where oid is null order by name),
  'missingTriggerPrivilege', array(select name from relations where oid is not null
    and not has_table_privilege(oid,'TRIGGER') order by name),
  'missingChatOwnerAuthority', array(select name from relations where oid is not null
    and name<>'storage.objects' and not pg_has_role(relowner,'USAGE') order by name),
  'storageOwner', pg_get_userbyid(storage.relowner),
  'storageOwnerUsage', pg_has_role(storage.relowner,'USAGE'),
  'storageOwnerSet', pg_has_role(session_user,storage.relowner,'SET'),
  'storageOwnerSchemaUsage', has_schema_privilege(storage.relowner,storage.relnamespace,'USAGE'),
  'bootstrapTriggerFunctionAbsent', to_regprocedure('private.chat_maintenance_fence_write()') is null
)
from stage cross join relations storage
join pg_catalog.pg_stat_activity activity on activity.pid=pg_backend_pid()
join pg_catalog.pg_stat_ssl ssl on ssl.pid=activity.pid
where storage.name='storage.objects';
