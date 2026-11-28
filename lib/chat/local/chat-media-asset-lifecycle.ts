import { mediaReservationPayload, type ChatMediaReservationScope } from './chat-media-reservation.ts';

// Experimental SQL only. This table is not installed by the application and
// these statements do not delete files. A future adapter must allocate an
// exclusive path, persist it before starting native I/O, and coordinate every
// publisher before treating any row as safe to remove.
export const CHAT_MEDIA_ASSET_LIFECYCLE_SCHEMA_SQL = `
create table if not exists chat_media_preparation_assets (
  asset_id text primary key not null,
  owner_user_id text not null,
  thread_id text not null,
  message_id text not null,
  generation_id text not null,
  target_id text not null,
  preparation_id text not null,
  staged_uri text unique not null,
  state text not null check (state in ('allocated', 'copying', 'ready', 'uncertain', 'published', 'cleanup_claimed', 'cleaned')),
  cancelled integer not null default 0 check (cancelled in (0, 1)),
  updated_at text not null,
  unique (owner_user_id, message_id, preparation_id)
);
create table if not exists chat_media_preparation_asset_refs (
  asset_id text not null references chat_media_preparation_assets(asset_id),
  ref_id text not null,
  primary key (asset_id, ref_id)
);
create trigger if not exists chat_media_preparation_asset_ref_guard
before insert on chat_media_preparation_asset_refs
when not exists (select 1 from chat_media_preparation_assets asset
  where asset.asset_id = new.asset_id and asset.cancelled = 0
    and asset.state in ('allocated', 'copying', 'ready', 'published'))
begin
  select raise(abort, 'chat_media_asset_reference_closed');
end;
create trigger if not exists chat_media_preparation_asset_ref_update_guard
before update on chat_media_preparation_asset_refs
begin
  select raise(abort, 'chat_media_asset_reference_immutable');
end;
`;

export type ChatMediaPreparationAsset = ChatMediaReservationScope & {
  assetId: string;
  stagedUri: string;
};

const identity = `asset_id = ? and owner_user_id = ? and thread_id = ? and message_id = ?
  and generation_id = ? and target_id = ? and preparation_id = ? and staged_uri = ?`;

const activeReservation = `exists (
  select 1 from chat_pending_outbox o
  join chat_mutation_generation g on g.owner_user_id = o.owner_user_id
  where o.id = chat_media_preparation_assets.message_id
    and o.local_message_id = chat_media_preparation_assets.message_id
    and o.owner_user_id = chat_media_preparation_assets.owner_user_id
    and o.thread_id = chat_media_preparation_assets.thread_id
    and o.status = 'queued' and o.error_code = 'MEDIA_PREPARING' and o.payload_json = ?
    and g.phase = 'NORMAL' and g.active_generation_id = chat_media_preparation_assets.generation_id
    and g.active_target_id = chat_media_preparation_assets.target_id
    and not exists (select 1 from chat_outbox_recovery_quarantine q
      where q.owner_user_id = o.owner_user_id and q.outbox_id = o.id)
)`;

// The prospective URI is journalled only while the exact reservation and
// generation are active. The caller must commit before starting a copy.
export const INSERT_MEDIA_PREPARATION_ASSET = `
insert or ignore into chat_media_preparation_assets
  (asset_id, owner_user_id, thread_id, message_id, generation_id, target_id,
   preparation_id, staged_uri, state, cancelled, updated_at)
select ?, ?, ?, ?, ?, ?, ?, ?, 'allocated', 0, ?
where exists (select 1 from chat_pending_outbox o
  join chat_mutation_generation g on g.owner_user_id = o.owner_user_id
  where o.id = ? and o.local_message_id = ? and o.owner_user_id = ? and o.thread_id = ?
    and o.status = 'queued' and o.error_code = 'MEDIA_PREPARING' and o.payload_json = ?
    and g.phase = 'NORMAL' and g.active_generation_id = ? and g.active_target_id = ?
    and not exists (select 1 from chat_outbox_recovery_quarantine q
      where q.owner_user_id = o.owner_user_id and q.outbox_id = o.id))`;

export function mediaAssetIdentityParams(asset: ChatMediaPreparationAsset) {
  // Reuse the reservation's strict identity validation before binding SQL.
  mediaReservationPayload(asset);
  if (!asset.assetId.trim() || !asset.stagedUri.trim()) throw new Error('chat_media_asset_scope_invalid');
  return [asset.assetId, asset.ownerUserId, asset.threadId, asset.messageId,
    asset.generationId, asset.targetId, asset.preparationId, asset.stagedUri] as const;
}

export function mediaAssetInsertParams(asset: ChatMediaPreparationAsset, now: string) {
  return [...mediaAssetIdentityParams(asset), now, asset.messageId, asset.messageId,
    asset.ownerUserId, asset.threadId, mediaReservationPayload(asset), asset.generationId, asset.targetId] as const;
}

// Starting native work requires an already committed journal entry. A crash
// during a copy remains 'copying'; a timeout is not evidence it stopped.
export const START_MEDIA_ASSET_COPY = `update chat_media_preparation_assets
  set state = 'copying', updated_at = ? where ${identity}
  and state = 'allocated' and cancelled = 0 and ${activeReservation}`;

// A native rejection does not prove whether a partial or late write exists.
// Settlement is allowed after cancellation or a generation change so late
// completion is still recorded against the original attempt.
export const SETTLE_MEDIA_ASSET_COPY = `update chat_media_preparation_assets
  set state = ?, updated_at = ? where ${identity} and state = 'copying'`;

// The adapter must perform this together with reservation cancellation in the
// same SQLite transaction. It intentionally never removes an asset row.
export const CANCEL_MEDIA_ASSET = `update chat_media_preparation_assets
  set cancelled = 1, updated_at = ? where ${identity}
  and state in ('allocated', 'copying', 'ready', 'uncertain')`;

// Execute in the same transaction as the validated outbox promotion; roll
// back both if either update fails. No path may be published separately.
export const PUBLISH_MEDIA_ASSET = `update chat_media_preparation_assets
  set state = 'published', updated_at = ? where ${identity}
  and state = 'ready' and cancelled = 0 and ${activeReservation}`;

// This is an inventory of possible work, not authority to unlink. Runtime
// writer fencing and all reference stores must first be proven complete.
export const LIST_POSSIBLE_MEDIA_ASSET_ORPHANS = `select * from chat_media_preparation_assets
  where owner_user_id = ? and cancelled = 1 and state in ('allocated', 'ready')`;

// Experimental reclaim claim. This must not be wired to an unlinker until
// every producer registers references, owns an exclusive URI and proves a
// completed native write cannot continue. Malformed JSON blocks reclamation.
// Check all owners: older app versions could reuse another operation's URI.
export const CLAIM_MEDIA_ASSET_CLEANUP = `update chat_media_preparation_assets
  set state = 'cleanup_claimed', updated_at = ? where ${identity}
  and cancelled = 1 and state in ('allocated', 'ready')
  and not exists (select 1 from chat_media_preparation_asset_refs r
    where r.asset_id = chat_media_preparation_assets.asset_id)
  and not exists (select 1 from chat_message_media m
    where m.local_uri = chat_media_preparation_assets.staged_uri)
  and not exists (select 1 from chat_pending_outbox o
    where not json_valid(o.payload_json) or exists (
      select 1 from json_tree(case when json_valid(o.payload_json) then o.payload_json else '{}' end) j
      where j.type = 'text' and j.value = chat_media_preparation_assets.staged_uri))
  and not exists (select 1 from chat_messages m
    where m.body = chat_media_preparation_assets.staged_uri
      or (m.metadata_json is not null and (not json_valid(m.metadata_json) or exists (
        select 1 from json_tree(case when json_valid(m.metadata_json) then m.metadata_json else '{}' end) j
        where j.type = 'text' and j.value = chat_media_preparation_assets.staged_uri))))
  and not exists (select 1 from chat_recovered_messages m
    where not json_valid(m.message_json) or exists (
      select 1 from json_tree(case when json_valid(m.message_json) then m.message_json else '{}' end) j
      where j.type = 'text' and j.value = chat_media_preparation_assets.staged_uri))`;

// Call only after confirmed idempotent unlink. A crash after unlink can retry
// the same claimed URI, provided the exclusive-writer contract holds.
export const COMPLETE_MEDIA_ASSET_CLEANUP = `update chat_media_preparation_assets
  set state = 'cleaned', updated_at = ? where ${identity} and state = 'cleanup_claimed'`;

export function mediaAssetTransitionParams(asset: ChatMediaPreparationAsset, now: string) {
  return [now, ...mediaAssetIdentityParams(asset)] as const;
}

export function mediaAssetActiveTransitionParams(asset: ChatMediaPreparationAsset, now: string) {
  return [...mediaAssetTransitionParams(asset, now), mediaReservationPayload(asset)] as const;
}

export function mediaAssetSettlementParams(asset: ChatMediaPreparationAsset, now: string, completed: boolean) {
  return [completed ? 'ready' : 'uncertain', ...mediaAssetTransitionParams(asset, now)] as const;
}
