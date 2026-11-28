-- Renewal can resume a still-valid scope or authorize a complete replay under
-- current operator evidence. It never signs a replacement permit or cursor.
begin;

create function public.rpc_chat_recovery_renew(
  p_generation_id uuid,
  p_target_id uuid,
  p_previous_permit uuid
)
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_owner uuid := auth.uid();
  v_session_claim text := auth.jwt()->>'session_id';
  v_session uuid;
  v_active private.chat_feed_generations;
  v_evidence private.chat_recovery_authority%rowtype;
  v_previous record;
  v_result jsonb;
begin
  if v_owner is null or v_session_claim is null or
    v_session_claim !~ '^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$' then
    raise exception 'CHAT_RECOVERY_AUTH_REQUIRED' using errcode = '42501';
  end if;
  v_session := v_session_claim::uuid;
  if not exists (
    select 1 from auth.sessions session
    join auth.users account on account.id = session.user_id
    where (session.id, account.id) = (v_session, v_owner)
      and account.deleted_at is null
      and (account.banned_until is null or account.banned_until <= statement_timestamp())
      and (session.not_after is null or session.not_after > statement_timestamp())
  ) then
    raise exception 'CHAT_RECOVERY_AUTH_REQUIRED' using errcode = '42501';
  end if;
  v_active := private.chat_feed_active_generation();
  if (v_active.generation_id, v_active.target_id) is distinct from (p_generation_id, p_target_id) or
    private.chat_dr2_recovery_open(p_generation_id, p_target_id) is not true then
    raise exception 'CHAT_RECOVERY_HOLD' using errcode = '42501';
  end if;

  select promotion.owner_user_id, promotion.generation_id, promotion.target_id,
    promotion.auth_session_id, promotion.visibility_stamp, traversal.evidence_id
  into v_previous
  from private.chat_recovery_promotions promotion
  join private.chat_recovery_traversals traversal on traversal.id = promotion.recovery_id
  where promotion.permit = p_previous_permit;
  if found and (v_previous.owner_user_id, v_previous.generation_id, v_previous.target_id)
    is distinct from (v_owner, p_generation_id, p_target_id) then
    raise exception 'CHAT_RECOVERY_RENEWAL_SCOPE_INVALID' using errcode = '42501';
  end if;

  v_result := jsonb_build_object('generationId', p_generation_id, 'targetId', p_target_id);
  select * into v_evidence from private.chat_recovery_authority
  where (generation_id, target_id, owner_user_id) = (p_generation_id, p_target_id, v_owner)
    and expires_at > statement_timestamp();
  if not found or v_evidence.archived_event_count is distinct from
    private.chat_recovery_count_sealed(v_owner, v_active.segment) or
    private.chat_dr2_attested_owner(p_generation_id, p_target_id, v_owner, v_evidence.evidence_id) is not true then
    return v_result || jsonb_build_object('state', 'reattestation_required');
  end if;

  if v_previous.auth_session_id = v_session and v_previous.evidence_id = v_evidence.evidence_id
    and v_previous.visibility_stamp = private.chat_dr1_visibility_stamp(v_owner) then
    perform private.chat_recovery_check_promoted_session(p_generation_id, p_target_id, p_previous_permit);
    return v_result || jsonb_build_object('state', 'continue');
  end if;

  -- A current traversal that already acknowledged pages requires its matching
  -- local checkpoint. New evidence or a different verified session can start a
  -- fresh walk. The mutable scope never inherits the previous projection.
  if exists (select 1 from private.chat_recovery_traversals traversal
    where (traversal.generation_id, traversal.target_id, traversal.owner_user_id,
      traversal.auth_session_id, traversal.evidence_id) =
      (p_generation_id, p_target_id, v_owner, v_session, v_evidence.evidence_id)
      and (traversal.stage <> 'manifest' or traversal.page_index <> 0
        or traversal.visibility_stamp <> private.chat_recovery_visibility_stamp(v_owner))) then
    return v_result || jsonb_build_object('state', 'reattestation_required');
  end if;

  return v_result || jsonb_build_object('state', 'reconcile');
end;
$$;

revoke all on function public.rpc_chat_recovery_renew(uuid,uuid,uuid)
from public, anon, authenticated, service_role, chat_recovery_reader, chat_recovery_operator;
grant execute on function public.rpc_chat_recovery_renew(uuid,uuid,uuid) to authenticated;

commit;
