// A local model of an independent erasure/recovery barrier, NOT deployed code.
// Provider terminal evidence is represented by an explicit trusted callback;
// this fixture does not establish that Auth or Storage expose that evidence.
const test = require('node:test');
const assert = require('node:assert/strict');

function independentAuthority(verifyTerminalProof) {
  let held = false;
  const operations = new Map();
  return {
    fence() { held = true; },
    register(id, scope) {
      if (held) throw Error('RECOVERY_HELD');
      if (operations.has(id)) throw Error('DUPLICATE_ATTEMPT');
      operations.set(id, { scope, status: 'unresolved' });
    },
    settle(id, proof) {
      const operation = operations.get(id);
      if (!operation || operation.status !== 'unresolved'
        || !verifyTerminalProof({ id, scope: operation.scope, proof })) throw Error('NO_TERMINAL_EVIDENCE');
      operation.status = 'terminal';
    },
    canRestore() { return held && [...operations.values()].every(operation => operation.status === 'terminal'); },
  };
}

const authority = () => independentAuthority(({ id, scope, proof }) =>
  proof?.type === 'provider-terminal' && proof.id === id && proof.scope === scope);

test('recovery holds when a Storage request was registered but its response is lost', () => {
  const guard = authority();
  guard.register('storage-1', 'generation-1');
  guard.fence();
  assert.equal(guard.canRestore(), false);
  assert.throws(() => guard.settle('storage-1', { type: 'timeout', id: 'storage-1', scope: 'generation-1' }), /NO_TERMINAL_EVIDENCE/);
  assert.equal(guard.canRestore(), false);
});

test('the recovery fence blocks new requests and waits for every already-admitted operation', () => {
  const guard = authority();
  guard.register('storage-1', 'generation-1');
  guard.register('auth-1', 'generation-1');
  guard.fence();
  assert.throws(() => guard.register('storage-2', 'generation-1'), /RECOVERY_HELD/);
  guard.settle('storage-1', { type: 'provider-terminal', id: 'storage-1', scope: 'generation-1' });
  assert.equal(guard.canRestore(), false);
  guard.settle('auth-1', { type: 'provider-terminal', id: 'auth-1', scope: 'generation-1' });
  assert.equal(guard.canRestore(), true);
});

test('provider evidence must match the exact attempt and scope', () => {
  const guard = authority();
  guard.register('auth-1', 'generation-1');
  guard.fence();
  for (const proof of [
    { type: 'provider-terminal', id: 'auth-2', scope: 'generation-1' },
    { type: 'provider-terminal', id: 'auth-1', scope: 'generation-2' },
    { type: 'local-readback', id: 'auth-1', scope: 'generation-1' },
  ]) assert.throws(() => guard.settle('auth-1', proof), /NO_TERMINAL_EVIDENCE/);
  assert.equal(guard.canRestore(), false);
});

test('restoring an old database image cannot erase unresolved work from the independent authority', () => {
  const guard = authority();
  const oldDatabaseImage = { attempts: [] };
  guard.register('storage-1', 'generation-1');
  const restoredDatabase = structuredClone(oldDatabaseImage);
  guard.fence();
  assert.deepEqual(restoredDatabase.attempts, []);
  assert.equal(guard.canRestore(), false);
});

test('a crash between durable registration and sending cannot be automatically dismissed', () => {
  const guard = authority();
  guard.register('auth-1', 'generation-1');
  guard.fence();
  assert.equal(guard.canRestore(), false);
  assert.throws(() => guard.register('auth-1', 'generation-1'), /RECOVERY_HELD/);
});
