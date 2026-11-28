// Local model only. It does not read or mutate Circle data and must not be used
// as the transfer authority: eligibility, recorded join and locking require a reviewed
// database contract and qualification against the actual writer graph.
// Product priority treats host and admin alike. The two role representations
// have not yet been reconciled; conflicting priority evidence is not silently
// converted into an ownership decision. This helper is local modeling only.
function resolveCirclePriority(membershipRole, assignedRoles) {
  const membershipRoles = new Set(['member', 'host', 'moderator', 'admin', 'leader', 'matchmaker']);
  const secondaryRoles = new Set(['host', 'moderator', 'admin']);
  if (!membershipRoles.has(membershipRole) || !Array.isArray(assignedRoles)
    || assignedRoles.some((role) => !secondaryRoles.has(role))) {
    throw new TypeError('Invalid Circle role evidence');
  }
  const priority = (role) => role === 'host' || role === 'admin';
  const membershipPriority = priority(membershipRole);
  if (assignedRoles.some((role) => priority(role) !== membershipPriority)) {
    return { status: 'ambiguous' };
  }
  return { status: 'modeled', priority: membershipPriority };
}

function chooseCircleSuccessor(candidates) {
  if (!Array.isArray(candidates)) throw new TypeError('Candidates must be an array');
  const ids = new Set();
  const eligible = [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate.id !== 'string' || !candidate.id || ids.has(candidate.id)
        || typeof candidate.eligible !== 'boolean' || typeof candidate.admin !== 'boolean') {
      throw new TypeError('Invalid succession candidate');
    }
    ids.add(candidate.id);
    if (!candidate.eligible) continue;
    // Integer microseconds preserve PostgreSQL timestamp ordering.
    if (typeof candidate.recordedJoinAt !== 'bigint') throw new TypeError('Missing recorded join date');
    eligible.push(candidate);
  }
  eligible.sort((a, b) => Number(b.admin) - Number(a.admin)
    || (a.recordedJoinAt < b.recordedJoinAt ? -1 : a.recordedJoinAt > b.recordedJoinAt ? 1 : 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return eligible.length === 0
    ? { action: 'archive' }
    : { action: 'transfer', successorId: eligible[0].id };
}

module.exports = { chooseCircleSuccessor, resolveCirclePriority };
