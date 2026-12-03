begin;

-- Staging-only admission for persistent canonical Chat notifications. This
-- removes the operator/event budget used by the temporary pilot while keeping
-- the normal event claim, message binding, token provenance and worker fences.
create function public.rpc_service_validate_chat_staging_delivery_v1(
  p_event_id uuid
)
returns boolean
language sql
security definer
set search_path = pg_catalog
as $$
  select p_event_id is not null and exists (
    select 1
    from private.push_notification_events event
    join public.messages message
      on message.id = case
        when coalesce(event.data->>'message_id', '')
          ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
          then (event.data->>'message_id')::uuid
        else null
      end
      and message.sender_id = event.actor_user_id
      and message.receiver_id = event.recipient_user_id
      and message.deleted_for_all is false
    where event.id = p_event_id
      and event.delivery_kind = 'unicast'
      and event.event_type = 'message'
      and event.status = 'pending'
      and event.claimed_at is null
      and event.completed_at is null
      and event.expires_at > clock_timestamp()
      and event.actor_user_id is not null
      and event.recipient_user_id is not null
      and event.actor_user_id <> event.recipient_user_id
      and event.data->>'type' = 'message'
      and event.data->>'peer_user_id' = event.actor_user_id::text
      and exists (
        select 1
        from public.push_tokens token
        where token.user_id = event.recipient_user_id
          and token.app_environment = 'staging'
          and token.application_id = 'com.aduboffour.betweener.staging'
          and token.expo_project_id = '7f38a835-2da7-419b-a20b-e1a12e021547'::uuid
          and token.provenance_status = 'verified'
          and token.quarantined_at is null
      )
      and not exists (
        select 1
        from private.push_notification_delivery_reservations reservation
        where reservation.event_id = event.id
      )
  );
$$;

create function public.rpc_service_revalidate_chat_staging_delivery_v1(
  p_event_id uuid,
  p_recipient_user_id uuid
)
returns boolean
language sql
security definer
set search_path = pg_catalog
as $$
  select p_event_id is not null
    and p_recipient_user_id is not null
    and exists (
      select 1
      from private.push_notification_events event
      join public.messages message
        on message.id = case
          when coalesce(event.data->>'message_id', '')
            ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
            then (event.data->>'message_id')::uuid
          else null
        end
        and message.sender_id = event.actor_user_id
        and message.receiver_id = event.recipient_user_id
        and message.deleted_for_all is false
      where event.id = p_event_id
        and event.delivery_kind = 'unicast'
        and event.event_type = 'message'
        and event.status = 'processing'
        and event.claimed_at is not null
        and event.completed_at is null
        and event.expires_at > clock_timestamp()
        and event.recipient_user_id = p_recipient_user_id
        and event.actor_user_id is not null
        and event.actor_user_id <> event.recipient_user_id
        and event.data->>'type' = 'message'
        and event.data->>'peer_user_id' = event.actor_user_id::text
        and exists (
          select 1
          from public.push_tokens token
          where token.user_id = event.recipient_user_id
            and token.app_environment = 'staging'
            and token.application_id = 'com.aduboffour.betweener.staging'
            and token.expo_project_id = '7f38a835-2da7-419b-a20b-e1a12e021547'::uuid
            and token.provenance_status = 'verified'
            and token.quarantined_at is null
        )
    );
$$;

revoke all on function
  public.rpc_service_validate_chat_staging_delivery_v1(uuid),
  public.rpc_service_revalidate_chat_staging_delivery_v1(uuid, uuid)
from public, anon, authenticated;

grant execute on function
  public.rpc_service_validate_chat_staging_delivery_v1(uuid),
  public.rpc_service_revalidate_chat_staging_delivery_v1(uuid, uuid)
to service_role;

commit;
