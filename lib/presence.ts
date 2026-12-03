export const ONLINE_WINDOW_MS = 3 * 60 * 1000;
export const ONLINE_HEARTBEAT_STALE_MS = 90 * 1000;
export const ACTIVE_WINDOW_MS = 15 * 60 * 1000;
export const RECENTLY_ACTIVE_WINDOW_MS = 45 * 60 * 1000;

const getLastActiveTime = (lastActive?: string | null) => {
  if (!lastActive) return null;
  const time = new Date(lastActive).getTime();
  return Number.isNaN(time) ? null : time;
};

export const resolveLatestPeerActivityAt = (
  backendLastActive?: string | null,
  latestPeerMessageAt?: string | null,
  now = Date.now(),
) => {
  const backendTime = getLastActiveTime(backendLastActive);
  const messageTime = getLastActiveTime(latestPeerMessageAt);
  const validTimes = [backendTime, messageTime]
    .filter((value): value is number => value != null)
    // Server clocks can differ slightly; never render activity in the future.
    .map((value) => Math.min(value, now));

  if (validTimes.length === 0) return null;
  return new Date(Math.max(...validTimes)).toISOString();
};

export const getPresenceAgeMs = (lastActive?: string | null, now = Date.now()) => {
  const time = getLastActiveTime(lastActive);
  if (time == null) return null;
  return Math.max(0, now - time);
};

export const isOnlineFromLastActive = (lastActive?: string | null, now = Date.now()) => {
  const ageMs = getPresenceAgeMs(lastActive, now);
  return ageMs != null && ageMs <= ONLINE_WINDOW_MS;
};

export const isActiveFromLastActive = (lastActive?: string | null, now = Date.now()) => {
  const ageMs = getPresenceAgeMs(lastActive, now);
  return ageMs != null && ageMs <= ACTIVE_WINDOW_MS;
};

export const isRecentlyActiveFromLastActive = (lastActive?: string | null, now = Date.now()) => {
  const ageMs = getPresenceAgeMs(lastActive, now);
  return ageMs != null && ageMs > ACTIVE_WINDOW_MS && ageMs <= RECENTLY_ACTIVE_WINDOW_MS;
};

export const getPresenceDisplay = (lastActive?: string | null, now = Date.now()) => {
  const online = isOnlineFromLastActive(lastActive, now);
  const activeNow = !online && isActiveFromLastActive(lastActive, now);
  const recentlyActive = !online && !activeNow && isRecentlyActiveFromLastActive(lastActive, now);

  return {
    online,
    activeNow,
    recentlyActive,
    showPresence: online || activeNow || recentlyActive,
    label: online ? 'Online' : activeNow ? 'Active now' : recentlyActive ? 'Recently active' : '',
  };
};

/**
 * Keeps recent activity useful without exposing discouraging long raw ages.
 * Exact minute/hour values are reserved for the period where they help users.
 */
export const formatChatLastSeen = (lastActive?: string | Date | null, now = Date.now()) => {
  const time = lastActive instanceof Date ? lastActive.getTime() : getLastActiveTime(lastActive);
  if (time == null || Number.isNaN(time)) return null;
  const ageMs = Math.max(0, now - time);
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return 'this week';
  if (days < 30) return 'recently';
  return 'a while ago';
};

export const getAuthoritativePresenceDisplay = (
  online?: boolean | null,
  lastActive?: string | null,
  now = Date.now(),
) => {
  const ageMs = getPresenceAgeMs(lastActive, now);
  const isFreshHeartbeat = ageMs != null && ageMs <= ONLINE_HEARTBEAT_STALE_MS;
  const isOnline = online === true && isFreshHeartbeat;
  const activeNow = !isOnline && ageMs != null && ageMs <= ACTIVE_WINDOW_MS;
  const recentlyActive =
    !isOnline &&
    !activeNow &&
    ageMs != null &&
    ageMs <= RECENTLY_ACTIVE_WINDOW_MS;

  return {
    online: isOnline,
    activeNow,
    recentlyActive,
    showPresence: isOnline || activeNow || recentlyActive,
    label: isOnline ? 'Online' : activeNow ? 'Active now' : recentlyActive ? 'Recently active' : '',
  };
};

export const getChatThreadPresenceKind = (
  online?: boolean | null,
  lastActive?: string | null,
  threadActive = false,
  now = Date.now(),
) => {
  if (threadActive) return 'active_now' as const;
  const presence = getAuthoritativePresenceDisplay(online, lastActive, now);
  if (!presence.online) return 'offline' as const;
  return 'recently_active' as const;
};

const hashRealtimeTopic = (value: string) => {
  let hash = 5381;
  for (let i = 0; i < value.length; i += 1) {
    hash = ((hash << 5) + hash) ^ value.charCodeAt(i);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

export const buildPairScopedRealtimeTopic = (
  prefix: string,
  userA: string,
  userB: string,
) => {
  const seed = [userA, userB].sort().join(':');
  return `${prefix}:${hashRealtimeTopic(seed)}`;
};

export const buildUserScopedRealtimeTopic = (prefix: string, userId: string) => {
  return `${prefix}:${hashRealtimeTopic(userId)}`;
};
