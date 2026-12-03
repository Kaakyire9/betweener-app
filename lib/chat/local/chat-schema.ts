import type { ChatExpressionMediaKind } from '@/lib/chat/expressions/chat-gif-provider';
import { CHAT_OUTBOX_RECOVERY_SCHEMA_SQL } from '@/lib/chat/local/chat-outbox-recovery';
import { CHAT_READ_OBSERVATION_SCHEMA_SQL } from '@/lib/chat/local/chat-read-observation-schema';
import { CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL } from '@/lib/chat/local/chat-outbox-sequence';
import { CHAT_READ_PREFERENCE_SNAPSHOT_SCHEMA_SQL } from '@/lib/chat/local/chat-read-preference-snapshot-schema';
import { CHAT_PRIVATE_UNREAD_SCHEMA_SQL } from '@/lib/chat/local/chat-private-unread-schema';

export const CHAT_DB_NAME = 'betweener_chat.db';
export const CHAT_SCHEMA_VERSION = 24;

export type ChatGenerationIdentity = { generationId: string; targetId: string };
export type ChatMutationGenerationPhase =
  | 'NORMAL'
  | 'GENERATION_MISMATCH'
  | 'RECONCILING'
  | 'RECOVERY_BLOCKED'
  | 'RECOVERED';
export type ChatMutationGenerationUpdate = {
  phase: ChatMutationGenerationPhase;
  active: ChatGenerationIdentity | null;
  observed: ChatGenerationIdentity | null;
};
export type ChatMutationGenerationState = ChatMutationGenerationUpdate & {
  cursor: string;
  persisted: boolean;
};

export type ChatHistoricalRecoveryStage = 'manifest' | 'archive' | 'catchup' | 'complete';
export type ChatHistoricalRecoveryCheckpoint = ChatGenerationIdentity & {
  recoveryId: string;
  pageIndex: number;
  stage: ChatHistoricalRecoveryStage;
  pageAck: string | null;
  proof: string | null;
  resumeCursor: string | null;
};
export type ChatHistoricalRecoveryEntry = {
  messageId: string;
  kind: 'upsert' | 'remove';
  messageJson: string | null;
};

export type ChatRecoveryLiveCheckpoint = ChatGenerationIdentity & {
  recoveryId: string;
  proof: string;
  pageIndex: number;
  pageAck: string | null;
  eventKeys: string | null;
  idleCursor: string | null;
};

export type ChatRecoveryLivePage = Omit<ChatRecoveryLiveCheckpoint, 'pageAck' | 'eventKeys' | 'idleCursor'> & {
  pageAck: string;
  eventKeys: string;
};

export type ChatRecoveredConversation = {
  peerId: string;
  latestMessageId: string | null;
  latestAt: string | null;
  unreadCount: number;
  peerName: string | null;
  canSend: boolean;
  muted: boolean;
  pinned: boolean;
  archived: boolean;
  blockedByMe: boolean;
  blockedMe: boolean;
};

export type ChatRecoverySnapshotCheckpoint = ChatGenerationIdentity & {
  recoveryId: string;
  proof: string;
  checkpointCursor: string;
  pageIndex: number;
  pageAck: string;
};

export type ChatRecoveredFeed = ChatGenerationIdentity & {
  permit: string;
  cursor: string;
  shareReadReceipts: boolean;
};

export type ChatThreadLocalStatus = 'active' | 'hidden' | 'deleted';
export type ChatThreadType = 'direct';
export type ChatMessageDirection = 'incoming' | 'outgoing';
export type ChatMessageStatus = 'pending' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'deleted';
export type ChatMessageType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'voice'
  | 'document'
  | 'location'
  | 'date_plan'
  | 'mood_sticker'
  | 'system';
export type ChatMediaUploadStatus = 'none' | 'pending' | 'uploading' | 'uploaded' | 'failed';
export type ChatOutboxStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'cancelled';
export type ChatSyncScope =
  | 'global_threads'
  | 'thread_messages'
  | 'realtime'
  | 'conversation_mutations'
  | 'conversation_mutations_baseline';

export type ChatHistoryCursor = {
  createdAt: string;
  id: string;
};

export type ChatThreadRow = {
  id: string;
  owner_user_id: string;
  peer_user_id: string | null;
  peer_profile_id: string | null;
  peer_name: string | null;
  peer_avatar_url: string | null;
  peer_verified: number;
  peer_presence_status: string | null;
  peer_last_active: string | null;
  title: string | null;
  thread_type: ChatThreadType;
  last_message_id: string | null;
  last_message_preview: string | null;
  last_message_sender_id: string | null;
  last_message_status: ChatMessageStatus | null;
  last_message_media_kind: ChatExpressionMediaKind | null;
  last_message_edited_at: string | null;
  last_message_reaction_emoji: string | null;
  last_message_reaction_user_id: string | null;
  last_message_reaction_created_at: string | null;
  last_message_reaction_target_type: ChatMessageType | null;
  last_activity_kind: 'edit' | 'reaction' | null;
  last_activity_message_id: string | null;
  last_activity_preview: string | null;
  last_activity_at: string | null;
  last_message_at: string | null;
  unread_count: number;
  is_muted: number;
  is_pinned: number;
  is_archived: number;
  local_status: ChatThreadLocalStatus;
  remote_updated_at: string | null;
  local_updated_at: string;
  created_at: string | null;
  last_message_recipient_delivered_at?: string | null;
  last_message_recipient_read_at?: string | null;
};

export type ChatMessageRow = {
  id: string;
  local_id: string | null;
  thread_id: string;
  owner_user_id: string;
  sender_user_id: string;
  receiver_user_id: string | null;
  body: string | null;
  message_type: ChatMessageType;
  status: ChatMessageStatus;
  direction: ChatMessageDirection;
  created_at: string;
  server_created_at: string | null;
  edited_at: string | null;
  deleted_at: string | null;
  reply_to_message_id: string | null;
  is_view_once: number;
  local_only: number;
  error_code: string | null;
  metadata_json: string | null;
  remote_updated_at: string | null;
  local_updated_at: string;
  recipient_delivered_at?: string | null;
  recipient_read_at?: string | null;
  mutation_cursor?: string | null;
};

export type ChatPendingOutboxRow = {
  id: string;
  local_message_id: string;
  thread_id: string;
  owner_user_id: string;
  payload_json: string;
  attempt_count: number;
  max_attempts: number;
  next_retry_at: string | null;
  status: ChatOutboxStatus;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  recovery_quarantined?: 0 | 1;
  enqueue_sequence?: number;
};

export type ChatSyncStateRow = {
  id: string;
  owner_user_id: string;
  scope: ChatSyncScope;
  thread_id: string | null;
  last_cursor: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  updated_at: string;
};

export type ChatViewOnceStatusRow = {
  owner_user_id: string;
  message_id: string;
  thread_id: string;
  viewed_by_me: number;
  viewed_by_peer: number;
  open_attempt_id: string | null;
  open_attempt_expires_at: string | null;
  updated_at: string;
};

export type ChatComposerDraftRow = {
  owner_user_id: string;
  thread_id: string;
  text: string;
  updated_at: string;
};

export const CHAT_COMPOSER_DRAFT_SCHEMA_SQL = `
create table if not exists chat_composer_drafts (
  owner_user_id text not null,
  thread_id text not null,
  text text not null check(length(text) <= 4000),
  updated_at text not null,
  primary key(owner_user_id, thread_id)
);
create index if not exists idx_chat_composer_drafts_owner_updated
  on chat_composer_drafts(owner_user_id, updated_at desc);
`;

// Both PostgREST's UTC timestamps and legacy ISO cache timestamps use this key,
// with fractional seconds normalized to six digits before comparing an ID tie.
const historyTime = 'coalesce(server_created_at, created_at)';
export const CHAT_HISTORY_TIME_SQL = `
  substr(${historyTime}, 1, 19) || '.' ||
  case when substr(${historyTime}, 20, 1) = '.'
    then substr(replace(replace(substr(${historyTime}, 21), '+00:00', ''), 'Z', '') || '000000', 1, 6)
    else '000000'
  end
`;

export const CHAT_MUTATION_SCHEMA_SQL = `
create table if not exists chat_mutation_hidden (
  owner_user_id text not null,
  thread_id text not null,
  message_id text not null,
  primary key(owner_user_id, thread_id, message_id)
);
create index if not exists idx_chat_messages_history_tuple
  on chat_messages(owner_user_id, thread_id, (${CHAT_HISTORY_TIME_SQL}) desc, id desc);

create trigger if not exists ignore_hidden_chat_message_insert
before insert on chat_messages
when exists (
  select 1 from chat_mutation_hidden hidden
  where hidden.owner_user_id = new.owner_user_id
    and hidden.thread_id = new.thread_id and hidden.message_id = new.id
)
begin
  select raise(ignore);
end;
`;

export const CHAT_MUTATION_GENERATION_SCHEMA_SQL = `
create table if not exists chat_mutation_generation (
  owner_user_id text primary key not null,
  phase text not null check (phase in (
    'NORMAL', 'GENERATION_MISMATCH', 'RECONCILING', 'RECOVERY_BLOCKED', 'RECOVERED'
  )),
  active_generation_id text null,
  active_target_id text null,
  observed_generation_id text null,
  observed_target_id text null,
  check ((active_generation_id is null) = (active_target_id is null)),
  check ((observed_generation_id is null) = (observed_target_id is null)),
  check (phase <> 'NORMAL' or (
    active_generation_id is not null and observed_generation_id is not null
    and active_generation_id = observed_generation_id and active_target_id = observed_target_id
  ))
);
`;

export const CHAT_HISTORICAL_RECOVERY_SCHEMA_SQL = `
create table if not exists chat_historical_recovery (
  owner_user_id text primary key not null,
  generation_id text not null,
  target_id text not null,
  recovery_id text not null,
  page_index integer not null check (page_index >= 0),
  stage text not null check (stage in ('manifest', 'archive', 'catchup', 'complete')),
  page_ack text null,
  proof text null,
  resume_cursor text null,
  check (
    (stage = 'complete' and page_ack is null and proof is not null and resume_cursor is not null)
    or (stage <> 'complete' and page_ack is not null and proof is null and resume_cursor is null)
  )
);
create table if not exists chat_historical_recovery_projection (
  owner_user_id text not null references chat_historical_recovery(owner_user_id) on delete cascade,
  page_index integer not null check (page_index >= 0),
  message_id text not null,
  message_json text null,
  primary key(owner_user_id, page_index, message_id)
);
`;

export const CHAT_RECOVERY_LIVE_SCHEMA_SQL = `
create table if not exists chat_recovery_live (
  owner_user_id text primary key not null references chat_historical_recovery(owner_user_id) on delete cascade,
  generation_id text not null,
  target_id text not null,
  recovery_id text not null,
  proof text not null,
  page_index integer not null check (page_index >= 0),
  page_ack text null,
  event_keys text null,
  idle_cursor text null,
  check ((page_ack is null) = (event_keys is null)),
  check (page_ack is not null or idle_cursor is not null)
);
`;

export const CHAT_RECOVERED_PROJECTION_SCHEMA_SQL = `
create table if not exists chat_recovery_snapshot (
  owner_user_id text primary key not null references chat_historical_recovery(owner_user_id) on delete cascade,
  generation_id text not null,
  target_id text not null,
  recovery_id text not null,
  proof text not null,
  checkpoint_cursor text not null,
  page_index integer not null,
  page_ack text not null
);
create table if not exists chat_recovery_snapshot_conversations (
  owner_user_id text not null references chat_recovery_snapshot(owner_user_id) on delete cascade,
  peer_id text not null,
  page_index integer not null,
  conversation_json text not null,
  primary key (owner_user_id, peer_id)
);
create table if not exists chat_recovered_feed (
  owner_user_id text primary key not null references chat_mutation_generation(owner_user_id) on delete cascade,
  generation_id text not null,
  target_id text not null,
  permit text not null,
  cursor text not null,
  share_read_receipts integer not null check (share_read_receipts in (0,1))
);
create table if not exists chat_recovered_conversations (
  owner_user_id text not null references chat_recovered_feed(owner_user_id) on delete cascade,
  peer_id text not null,
  conversation_json text not null,
  primary key (owner_user_id, peer_id)
);
create table if not exists chat_recovered_messages (
  owner_user_id text not null,
  peer_id text not null,
  message_id text not null,
  created_at text not null,
  message_json text not null,
  primary key (owner_user_id, message_id),
  foreign key (owner_user_id, peer_id) references chat_recovered_conversations(owner_user_id, peer_id) on delete cascade
);
create index if not exists idx_chat_recovered_history on chat_recovered_messages(
  owner_user_id, peer_id, created_at desc, message_id desc
);
`;

export const CHAT_SCHEMA_SQL = `
create table if not exists local_schema_meta (
  key text primary key,
  value text not null,
  updated_at text not null
);

create table if not exists chat_threads (
  id text not null,
  owner_user_id text not null,
  peer_user_id text null,
  peer_profile_id text null,
  peer_name text null,
  peer_avatar_url text null,
  peer_verified integer not null default 0,
  peer_presence_status text null,
  peer_last_active text null,
  title text null,
  thread_type text not null default 'direct',
  last_message_id text null,
  last_message_preview text null,
  last_message_sender_id text null,
  last_message_status text null,
  last_message_media_kind text null,
  last_message_edited_at text null,
  last_message_reaction_emoji text null,
  last_message_reaction_user_id text null,
  last_message_reaction_created_at text null,
  last_message_reaction_target_type text null,
  last_activity_kind text null,
  last_activity_message_id text null,
  last_activity_preview text null,
  last_activity_at text null,
  last_message_at text null,
  unread_count integer not null default 0,
  is_muted integer not null default 0,
  is_pinned integer not null default 0,
  is_archived integer not null default 0,
  local_status text not null default 'active',
  remote_updated_at text null,
  local_updated_at text not null,
  created_at text null,
  last_message_recipient_delivered_at text null,
  last_message_recipient_read_at text null,
  primary key(owner_user_id, id)
);

create table if not exists chat_participants (
  id text primary key,
  thread_id text not null,
  owner_user_id text not null,
  user_id text not null,
  profile_id text null,
  display_name text null,
  avatar_url text null,
  role text not null default 'member',
  joined_at text null,
  updated_at text null,
  unique(thread_id, user_id, owner_user_id)
);

create table if not exists chat_messages (
  id text not null,
  local_id text null,
  thread_id text not null,
  owner_user_id text not null,
  sender_user_id text not null,
  receiver_user_id text null,
  body text null,
  message_type text not null default 'text',
  status text not null default 'sent',
  direction text not null,
  created_at text not null,
  server_created_at text null,
  edited_at text null,
  deleted_at text null,
  reply_to_message_id text null,
  is_view_once integer not null default 0,
  local_only integer not null default 0,
  error_code text null,
  metadata_json text null,
  remote_updated_at text null,
  local_updated_at text not null,
  recipient_delivered_at text null,
  recipient_read_at text null,
  mutation_cursor text null,
  primary key(owner_user_id, id)
);

create table if not exists chat_message_media (
  id text primary key,
  message_id text not null,
  thread_id text not null,
  owner_user_id text not null,
  media_type text not null,
  local_uri text null,
  remote_url text null,
  storage_path text null,
  mime_type text null,
  width integer null,
  height integer null,
  duration_ms integer null,
  size_bytes integer null,
  upload_status text not null default 'none',
  created_at text not null,
  updated_at text not null
);

create table if not exists chat_read_states (
  id text primary key,
  thread_id text not null,
  owner_user_id text not null,
  user_id text not null,
  last_read_message_id text null,
  last_read_at text null,
  unread_count integer not null default 0,
  updated_at text not null,
  unique(thread_id, user_id, owner_user_id)
);

create table if not exists chat_pending_outbox (
  id text primary key,
  local_message_id text not null,
  thread_id text not null,
  owner_user_id text not null,
  payload_json text not null,
  attempt_count integer not null default 0,
  max_attempts integer not null default 5,
  next_retry_at text null,
  status text not null default 'queued',
  error_code text null,
  error_message text null,
  created_at text not null,
  updated_at text not null
);

create table if not exists chat_sync_state (
  id text primary key,
  owner_user_id text not null,
  scope text not null,
  thread_id text null,
  last_cursor text null,
  last_synced_at text null,
  last_error text null,
  updated_at text not null,
  unique(owner_user_id, scope, thread_id)
);

create table if not exists chat_view_once_status (
  owner_user_id text not null,
  message_id text not null,
  thread_id text not null,
  viewed_by_me integer not null default 0,
  viewed_by_peer integer not null default 0,
  open_attempt_id text null,
  open_attempt_expires_at text null,
  updated_at text not null,
  primary key(owner_user_id, message_id)
);

create index if not exists idx_chat_threads_owner on chat_threads(owner_user_id);
create index if not exists idx_chat_threads_last_message on chat_threads(owner_user_id, is_pinned desc, last_message_at desc);
create index if not exists idx_chat_threads_unread on chat_threads(owner_user_id, unread_count);
create index if not exists idx_chat_threads_peer_profile on chat_threads(owner_user_id, peer_profile_id);
create index if not exists idx_chat_threads_archived on chat_threads(owner_user_id, is_archived);
create index if not exists idx_chat_threads_pinned on chat_threads(owner_user_id, is_pinned);
create index if not exists idx_chat_threads_active_list
  on chat_threads(
    owner_user_id,
    local_status,
    is_pinned desc,
    coalesce(last_message_at, created_at, local_updated_at) desc
  );
create index if not exists idx_chat_threads_active_archived_list
  on chat_threads(
    owner_user_id,
    local_status,
    is_archived,
    is_pinned desc,
    coalesce(last_message_at, created_at, local_updated_at) desc
  );

create index if not exists idx_chat_participants_thread on chat_participants(thread_id);
create index if not exists idx_chat_participants_owner on chat_participants(owner_user_id);
create index if not exists idx_chat_participants_user on chat_participants(user_id);
create index if not exists idx_chat_participants_profile on chat_participants(profile_id);

create index if not exists idx_chat_messages_thread_created on chat_messages(owner_user_id, thread_id, created_at desc);
create index if not exists idx_chat_messages_thread_incoming_created
  on chat_messages(owner_user_id, thread_id, direction, created_at desc, local_updated_at desc);
create index if not exists idx_chat_messages_owner on chat_messages(owner_user_id);
create index if not exists idx_chat_messages_status on chat_messages(owner_user_id, status);
create index if not exists idx_chat_messages_sender on chat_messages(sender_user_id);
create index if not exists idx_chat_messages_server_created on chat_messages(server_created_at);
create index if not exists idx_chat_messages_local_id on chat_messages(local_id);
create index if not exists idx_chat_messages_reply_to on chat_messages(reply_to_message_id);

create index if not exists idx_chat_message_media_message on chat_message_media(message_id);
create index if not exists idx_chat_message_media_thread on chat_message_media(thread_id);
create index if not exists idx_chat_message_media_upload on chat_message_media(upload_status);

create index if not exists idx_chat_pending_outbox_owner on chat_pending_outbox(owner_user_id);
create index if not exists idx_chat_pending_outbox_status on chat_pending_outbox(status);
create index if not exists idx_chat_pending_outbox_retry on chat_pending_outbox(next_retry_at);
create index if not exists idx_chat_pending_outbox_thread on chat_pending_outbox(thread_id);
create index if not exists idx_chat_pending_outbox_owner_local_message
  on chat_pending_outbox(owner_user_id, local_message_id);
create index if not exists idx_chat_pending_outbox_queued_due
  on chat_pending_outbox(owner_user_id, next_retry_at, created_at)
  where status = 'queued';
create index if not exists idx_chat_pending_outbox_sending_due
  on chat_pending_outbox(owner_user_id, updated_at, next_retry_at, created_at)
  where status = 'sending';
create index if not exists idx_chat_sync_state_owner_scope_thread
  on chat_sync_state(owner_user_id, scope, thread_id);
create index if not exists idx_chat_view_once_status_thread
  on chat_view_once_status(owner_user_id, thread_id);
${CHAT_MUTATION_SCHEMA_SQL}
${CHAT_MUTATION_GENERATION_SCHEMA_SQL}
${CHAT_HISTORICAL_RECOVERY_SCHEMA_SQL}
${CHAT_RECOVERY_LIVE_SCHEMA_SQL}
${CHAT_RECOVERED_PROJECTION_SCHEMA_SQL}
${CHAT_OUTBOX_RECOVERY_SCHEMA_SQL}
${CHAT_READ_OBSERVATION_SCHEMA_SQL}
${CHAT_READ_PREFERENCE_SNAPSHOT_SCHEMA_SQL}
${CHAT_OUTBOX_SEQUENCE_SCHEMA_SQL}
${CHAT_PRIVATE_UNREAD_SCHEMA_SQL}
${CHAT_COMPOSER_DRAFT_SCHEMA_SQL}
`;
