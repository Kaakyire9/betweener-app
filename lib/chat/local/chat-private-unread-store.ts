import { withSerializedChatDbTransaction } from '@/lib/storage/sqlite';
import { compareUnreadRevisions, isUnreadRevision, parsePrivateUnreadSnapshot, type PrivateUnreadSnapshot } from '@/lib/chat/sync/chat-private-unread-snapshot';
import type { ChatGenerationIdentity } from '@/lib/chat/local/chat-schema';

type GenerationRow = {
  phase: string;
  activeGeneration: string | null;
  activeTarget: string | null;
  observedGeneration: string | null;
  observedTarget: string | null;
};
type Ticket = { owner: string; generation: ChatGenerationIdentity; localEpoch: number; peers: readonly string[] };
type StoredRow = { peerId: string; generationId: string; targetId: string; revision: string; unread: number; localEpoch: number };

const generationSql = `select phase, active_generation_id as activeGeneration, active_target_id as activeTarget,
  observed_generation_id as observedGeneration, observed_target_id as observedTarget
  from chat_mutation_generation where owner_user_id = ?`;
const epochSql = `select epoch from chat_private_unread_local_epoch where owner_user_id = ?`;
const pendingSeenSql = (count: number) => `select 1 as pending from chat_qualified_read_observations
  where owner_user_id = ? and generation_id = ? and target_id = ? and state = 'pending'
    and peer_user_id in (${Array(count).fill('?').join(',')}) limit 1`;
const highWaterSql = `select generation_id as generationId, target_id as targetId, server_revision as revision
  from chat_private_unread_high_water where owner_user_id = ?`;
type HighWater = { generationId: string; targetId: string; revision: string };
const matchesGeneration = (row: GenerationRow | null, generation: ChatGenerationIdentity) =>
  row?.phase === 'NORMAL' && row.activeGeneration === generation.generationId &&
  row.observedGeneration === generation.generationId && row.activeTarget === generation.targetId &&
  row.observedTarget === generation.targetId;
const validEpoch = (epoch: number) => Number.isSafeInteger(epoch) && epoch >= 0;
const validPeers = (peers: readonly string[]) => Array.isArray(peers) && peers.length >= 1 && peers.length <= 200 &&
  peers.every((peer) => typeof peer === 'string' && peer.length > 0) && new Set(peers).size === peers.length;

/** Let an unresolved private read hold its peer without starving other pages. */
export async function filterPrivateUnreadReadyPeers(
  owner: string, generation: ChatGenerationIdentity, peers: readonly string[], assertActive: () => void,
): Promise<string[] | null> {
  if (!validPeers(peers)) return null;
  const expectedPeers = [...peers];
  const expectedGeneration = { ...generation };
  let ready: string[] | null = null;
  await withSerializedChatDbTransaction(async (db) => {
    assertActive();
    const state = await db.getFirstAsync<GenerationRow>(generationSql, owner);
    const blocked = await db.getAllAsync<{ peerId: string }>(`select distinct peer_user_id as peerId
      from chat_qualified_read_observations where owner_user_id = ? and generation_id = ? and target_id = ?
        and state = 'pending' and peer_user_id in (${Array(expectedPeers.length).fill('?').join(',')})`,
    owner, expectedGeneration.generationId, expectedGeneration.targetId, ...expectedPeers);
    assertActive();
    if (!matchesGeneration(state, expectedGeneration)) return;
    const blockedPeers = new Set(blocked.map((row) => row.peerId));
    ready = expectedPeers.filter((peer) => !blockedPeers.has(peer));
  }, { priority: 'background', label: 'filter-private-unread-ready-peers' });
  return ready;
}

/** Capture before issuing the network request, under the same session fence. */
export async function beginPrivateUnreadSnapshot(
  owner: string, generation: ChatGenerationIdentity, peers: readonly string[], assertActive: () => void,
): Promise<Ticket | null> {
  if (!validPeers(peers)) return null;
  // Do not retain mutable caller input across the network request.
  const expectedPeers = Object.freeze([...peers]);
  const expectedGeneration = Object.freeze({ ...generation });
  let ticket: Ticket | null = null;
  await withSerializedChatDbTransaction(async (db) => {
    assertActive();
    const state = await db.getFirstAsync<GenerationRow>(generationSql, owner);
    const localEpoch = (await db.getFirstAsync<{ epoch: number }>(epochSql, owner))?.epoch ?? 0;
    const pendingSeen = await db.getFirstAsync(pendingSeenSql(expectedPeers.length), owner,
      expectedGeneration.generationId, expectedGeneration.targetId, ...expectedPeers);
    assertActive();
    if (!pendingSeen && matchesGeneration(state, expectedGeneration) && validEpoch(localEpoch)) {
      ticket = Object.freeze({ owner, generation: expectedGeneration, localEpoch, peers: expectedPeers });
    }
  }, { priority: 'background', label: 'begin-private-unread-snapshot' });
  return ticket;
}

/** Commit all peers together; newer server evidence and local edits win. */
export async function commitPrivateUnreadSnapshot(
  ticket: Ticket, snapshot: PrivateUnreadSnapshot, assertActive: () => void,
): Promise<'accepted' | 'stale' | 'local_changed'> {
  let result: 'accepted' | 'stale' | 'local_changed' = 'stale';
  if (!validPeers(ticket.peers) || !parsePrivateUnreadSnapshot(snapshot, ticket.generation, ticket.peers)) return result;
  await withSerializedChatDbTransaction(async (db) => {
    assertActive();
    const generation = await db.getFirstAsync<GenerationRow>(generationSql, ticket.owner);
    const localEpoch = (await db.getFirstAsync<{ epoch: number }>(epochSql, ticket.owner))?.epoch ?? 0;
    const pendingSeen = await db.getFirstAsync(pendingSeenSql(ticket.peers.length), ticket.owner,
      ticket.generation.generationId, ticket.generation.targetId, ...ticket.peers);
    assertActive();
    if (!matchesGeneration(generation, ticket.generation)) return;
    if (pendingSeen || !validEpoch(localEpoch) || localEpoch !== ticket.localEpoch) { result = 'local_changed'; return; }
    const highWater = await db.getFirstAsync<HighWater>(highWaterSql, ticket.owner);
    assertActive();
    if (highWater?.generationId === ticket.generation.generationId && highWater.targetId === ticket.generation.targetId &&
      (!isUnreadRevision(highWater.revision) || compareUnreadRevisions(highWater.revision, snapshot.revision) > 0)) return;
    for (const item of snapshot.rows) {
      const previous = await db.getFirstAsync<StoredRow>(`select peer_user_id as peerId,
        generation_id as generationId, target_id as targetId, server_revision as revision,
        unread_count as unread, local_epoch as localEpoch from chat_private_unread_snapshots
        where owner_user_id = ? and peer_user_id = ?`, ticket.owner, item.peerId);
      assertActive();
      if (previous?.generationId === ticket.generation.generationId && previous.targetId === ticket.generation.targetId) {
        if (!isUnreadRevision(previous.revision)) return;
        const order = compareUnreadRevisions(previous.revision, snapshot.revision);
        if (order > 0 || (order === 0 && previous.unread !== item.unread)) return;
      }
    }
    for (const item of snapshot.rows) {
      await db.runAsync(`insert into chat_private_unread_snapshots
        (owner_user_id, peer_user_id, generation_id, target_id, server_revision, local_epoch, unread_count)
        values (?, ?, ?, ?, ?, ?, ?) on conflict(owner_user_id, peer_user_id) do update set
        generation_id = excluded.generation_id, target_id = excluded.target_id,
        server_revision = excluded.server_revision, local_epoch = excluded.local_epoch, unread_count = excluded.unread_count`,
      ticket.owner, item.peerId, snapshot.generationId, snapshot.targetId, snapshot.revision, localEpoch, item.unread);
      assertActive();
    }
    await db.runAsync(`insert into chat_private_unread_high_water(owner_user_id, generation_id, target_id, server_revision)
      values (?, ?, ?, ?) on conflict(owner_user_id) do update set generation_id = excluded.generation_id,
      target_id = excluded.target_id, server_revision = excluded.server_revision`,
    ticket.owner, snapshot.generationId, snapshot.targetId, snapshot.revision);
    assertActive();
    result = 'accepted';
  }, { priority: 'background', label: 'commit-private-unread-snapshot' });
  return result;
}

/** A local membership change makes the prior count unavailable until refreshed. */
export async function readPrivateUnreadSnapshot(
  owner: string, generation: ChatGenerationIdentity, peer: string, assertActive: () => void,
): Promise<number | null> {
  let result: number | null = null;
  await withSerializedChatDbTransaction(async (db) => {
    assertActive();
    const state = await db.getFirstAsync<GenerationRow>(generationSql, owner);
    const row = await db.getFirstAsync<{ unread: number; localEpoch: number; revision: string }>(`select s.unread_count as unread,
      s.local_epoch as localEpoch, s.server_revision as revision from chat_private_unread_snapshots s
      where s.owner_user_id = ? and s.peer_user_id = ? and s.generation_id = ? and s.target_id = ?`,
    owner, peer, generation.generationId, generation.targetId);
    const epoch = (await db.getFirstAsync<{ epoch: number }>(epochSql, owner))?.epoch ?? 0;
    const pendingSeen = await db.getFirstAsync(pendingSeenSql(1), owner, generation.generationId, generation.targetId, peer);
    const highWater = await db.getFirstAsync<HighWater>(highWaterSql, owner);
    assertActive();
    if (!pendingSeen && matchesGeneration(state, generation) && row && validEpoch(epoch) && row.localEpoch === epoch &&
      highWater?.generationId === generation.generationId && highWater.targetId === generation.targetId &&
      isUnreadRevision(highWater.revision) && row.revision === highWater.revision &&
      Number.isSafeInteger(row.unread) && row.unread >= 0) result = row.unread;
  }, { priority: 'background', label: 'read-private-unread-snapshot' });
  return result;
}

/**
 * Materialize a previously accepted snapshot only while its evidence is still
 * current. The check and writes share the same SQLite transaction: callers
 * should notify list observers only after this promise resolves as applied.
 * This is an integration seam, not permission to enable the list flow; all
 * competing thread writers must also respect the same unread authority.
 */
export async function applyPrivateUnreadSnapshotToThreads(
  owner: string,
  generation: ChatGenerationIdentity,
  snapshot: PrivateUnreadSnapshot,
  assertActive: () => void,
): Promise<'applied' | 'stale'> {
  const peers = snapshot.rows?.map((row) => row.peerId) ?? [];
  const expectedGeneration = { ...generation };
  const expected = validPeers(peers) ? parsePrivateUnreadSnapshot(snapshot, expectedGeneration, peers) : null;
  if (!expected) return 'stale';
  let result: 'applied' | 'stale' = 'stale';
  await withSerializedChatDbTransaction(async (db) => {
    assertActive();
    const state = await db.getFirstAsync<GenerationRow>(generationSql, owner);
    const epoch = (await db.getFirstAsync<{ epoch: number }>(epochSql, owner))?.epoch ?? 0;
    const pending = await db.getFirstAsync(pendingSeenSql(peers.length), owner,
      expectedGeneration.generationId, expectedGeneration.targetId, ...peers);
    const highWater = await db.getFirstAsync<HighWater>(highWaterSql, owner);
    assertActive();
    if (!matchesGeneration(state, expectedGeneration) || !validEpoch(epoch) || pending ||
      highWater?.generationId !== expectedGeneration.generationId || highWater.targetId !== expectedGeneration.targetId ||
      highWater.revision !== expected.revision) return;
    for (const item of expected.rows) {
      const row = await db.getFirstAsync<StoredRow & { threadId: string | null }>(`select
        s.peer_user_id as peerId, s.generation_id as generationId, s.target_id as targetId,
        s.server_revision as revision, s.local_epoch as localEpoch, s.unread_count as unread,
        t.id as threadId from chat_private_unread_snapshots s
        left join chat_threads t on t.owner_user_id = s.owner_user_id and t.id = s.peer_user_id
        where s.owner_user_id = ? and s.peer_user_id = ?`, owner, item.peerId);
      assertActive();
      if (!row?.threadId || row.generationId !== expectedGeneration.generationId || row.targetId !== expectedGeneration.targetId ||
        row.revision !== expected.revision || row.localEpoch !== epoch || row.unread !== item.unread) return;
    }
    for (const item of expected.rows) {
      await db.runAsync('update chat_threads set unread_count = ? where owner_user_id = ? and id = ?',
        item.unread, owner, item.peerId);
      assertActive();
    }
    result = 'applied';
  }, { priority: 'background', label: 'apply-private-unread-to-threads' });
  return result;
}
