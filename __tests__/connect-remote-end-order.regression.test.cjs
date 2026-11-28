const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, settle } = require('./fixtures/connect-product-fixture.cjs');

function fault(f) {
  f.sdkState.failure = { code: 'e2ee.unencrypted_frame', party: 'remote', trackType: 'AUDIO' };
  f.emit('reconnecting-failed');
}

function endActions(f) {
  return f.events.filter(event => event.rpc === 'rpc_connect_act' && event.args.p_action === 'end');
}

for (const state of ['ENDING', 'ENDED', 'FAILED']) {
  test(`reentrant SDK failure after canonical ${state} preserves the canonical outcome`, async t => {
    const f = fixture();
    t.after(() => f.product.dispose());
    const controller = f.composition.controller;
    await f.active();
    assert.equal(controller.getSnapshot().phase, 'ACTIVE');

    let firstObservation;
    const unsubscribe = controller.subscribe(() => {
      const view = controller.getSnapshot();
      if (!firstObservation && view.session.state === state) {
        firstObservation = view;
        fault(f);
      }
    });
    t.after(unsubscribe);
    f.model.state = state;
    f.model.version++;
    if (state !== 'ENDING') f.model.ended_at = new Date().toISOString();
    await controller.refresh();
    unsubscribe();
    await settle();

    assert.ok(firstObservation);
    assert.ok(['ENDING', 'ENDED', 'FAILED'].includes(firstObservation.phase));
    assert.equal(controller.getSnapshot().interruption, undefined);
    if (state === 'ENDING') {
      assert.equal(controller.getSnapshot().phase, 'ENDING');
      f.model.state = 'ENDED';
      f.model.ended_at = new Date().toISOString();
      f.model.version++;
      await controller.tick();
      await settle();
    }
    const final = controller.getSnapshot();
    assert.equal(final.phase, state === 'FAILED' ? 'FAILED' : 'ENDED');
    assert.equal(final.session.state, state === 'FAILED' ? 'FAILED' : 'ENDED');
    assert.equal(final.endStatus, 'terminal');
    assert.equal(final.interruption, undefined);
    assert.equal(endActions(f).length, 0);
    assert.equal(final.localShutdown.sdkLeave, 'completed');
    if (state !== 'ENDING') assert.equal(final.quality.authorityEndMs, null);
  });
}

test('a remote encryption fault delivered during ACTIVE survives the later terminal acknowledgement', async t => {
  const f = fixture();
  t.after(() => f.product.dispose());
  const controller = f.composition.controller;
  await f.active();
  assert.equal(controller.getSnapshot().session.state, 'ACTIVE');
  fault(f);
  await settle();
  const final = controller.getSnapshot();
  assert.equal(final.interruption, 'encryption_failed');
  assert.equal(final.session.state, 'ENDED');
  assert.equal(final.endStatus, 'terminal');
  assert.equal(endActions(f).length, 1);
  assert.equal(final.localShutdown.sdkLeave, 'completed');
});
