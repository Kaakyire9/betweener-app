// Offline review controls only. Uses synthetic API/SDK fixtures; no device or provider.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, deferred, settle } = require('./fixtures/connect-product-fixture.cjs');

async function receiver(t) {
  const f = fixture(true, { connectionRecovery: true });
  t.after(() => f.product.dispose());
  await f.active();
  f.model.state = 'ACTIVE';
  f.model.connected_at = new Date().toISOString();
  f.model.version++;
  await f.composition.controller.refresh();
  assert.equal(f.composition.controller.getSnapshot().phase, 'ACTIVE');
  return f;
}
function fault(f) {
  f.sdkState.failure = { code: 'e2ee.unencrypted_frame', party: 'remote', trackType: 'AUDIO' };
  f.emit('reconnecting-failed');
}
const ends = f => f.events.filter(e => e.rpc === 'rpc_connect_act' && e.args.p_action === 'end').length;

test('receiver fault before canonical End retains warning and stops capture without waiting for End RPC', async t => {
  const f = await receiver(t), gate = deferred(), act = f.services.api.act;
  t.after(() => gate.resolve());
  f.services.api.act = async (...args) => { if (args[1] === 'end') await gate.promise; return act(...args); };
  fault(f);
  assert.equal(f.composition.controller.getSnapshot().interruption, 'encryption_failed');
  assert.ok(f.tracks.every(track => !track.enabled && track.readyState === 'ended'));
  gate.resolve();
  await settle(); await settle();
  const final = f.composition.controller.getSnapshot();
  assert.equal(final.session.state, 'ENDED');
  assert.equal(final.interruption, 'encryption_failed');
  assert.equal(ends(f), 1);
  assert.equal(f.counts().credentialCount, 1);
});

test('receiver accepts canonical End atomically while native fault metadata and rejection remain recorded', async t => {
  const f = await receiver(t), controller = f.composition.controller;
  let injected = false;
  const off = controller.subscribe(() => {
    if (!injected && controller.getSnapshot().session.state === 'ENDING') {
      injected = true; fault(f);
    }
  });
  t.after(off);
  f.model.state = 'ENDING'; f.model.version++;
  await controller.refresh(); await settle();
  assert.equal(injected, true);
  assert.equal(controller.getSnapshot().interruption, undefined);
  assert.equal(f.composition.owner().getSnapshot().reason, 'encryption_failed');
  assert.equal(f.sdkState.failure.code, 'e2ee.unencrypted_frame');
  assert.ok(f.tracks.every(track => !track.enabled && track.readyState === 'ended'));
  assert.equal(ends(f), 0);
});

for (const kind of ['stale version', 'different call generation']) {
  test(`${kind} cannot convert an active receiver fault into a clean End`, async t => {
    const f = await receiver(t), get = f.services.api.getCall;
    const invalid = { ...f.model, state: 'ENDING' };
    if (kind === 'stale version') invalid.version--;
    else invalid.created_at = '2020-01-01T00:00:00Z';
    f.services.api.getCall = async () => invalid;
    await f.composition.controller.refresh();
    f.services.api.getCall = get;
    assert.equal(f.composition.controller.getSnapshot().session.state, 'ACTIVE');
    fault(f); await settle(); await settle();
    assert.equal(f.composition.controller.getSnapshot().interruption, 'encryption_failed');
    assert.equal(ends(f), 1);
  });
}
