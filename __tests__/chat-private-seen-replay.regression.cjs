const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

const tick = () => new Promise((resolve) => setImmediate(resolve));
function fixture(overrides = {}) {
  const timers = [];
  const exports = {};
  const source = ts.transpileModule(readFileSync('lib/chat/read-state/private-seen-replay.ts', 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(source, { exports, Math: { min: Math.min, round: Math.round, random: () => 0 },
    setTimeout: (run, delay) => { const timer = { run, delay, cancelled: false }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { timer.cancelled = true; },
  });
  let active = true;
  let current = true;
  let generation = { generationId: 'first', targetId: 'first-target' };
  const rows = [];
  const confirmed = [];
  const calls = [];
  const dispatch = { ownerUserId: 'owner', isCurrent: () => current };
  const deps = {
    owner: 'owner', isActive: () => active, begin: () => dispatch,
    generation: async () => ({ phase: 'NORMAL', active: generation, observed: generation }),
    list: async (_owner, gen, after) => rows.filter((row) => row.generation === gen.generationId &&
      !confirmed.includes(row.messageId) && (!after || row.qualifiedAt > after.qualifiedAt)).slice(0, 1),
    recordPrivateSeen: async (_dispatch, peer, id) => {
      calls.push([peer, id]);
      return overrides.seen ? overrides.seen(id) : true;
    },
    confirm: async (_owner, _peer, id, _generation, assertActive) => {
      assertActive(); confirmed.push(id); return true;
    },
    classify: (error) => error?.code === '08006' ? 'retry' : 'blocked',
  };
  const worker = exports.startPrivateSeenReplay(deps);
  return { worker, rows, confirmed, calls, timers,
    replaceWorker: () => exports.startPrivateSeenReplay(deps),
    setActive: (value) => { active = value; },
    retire: () => { current = false; },
    setGeneration: (value) => { generation = value; },
    run: async () => {
      const timer = timers.find((item) => !item.cancelled);
      assert.ok(timer);
      timer.cancelled = true; timer.run(); await tick();
      return timer.delay;
    },
  };
}

test('qualified replay calls private seen only and records confirmation once', async () => {
  const view = fixture();
  view.rows.push({ peerUserId: 'peer', messageId: 'one', qualifiedAt: '1', generation: 'first' });
  view.worker.wake(); await view.run(); await view.run();
  assert.deepEqual(view.calls, [['peer', 'one']]);
  assert.deepEqual(view.confirmed, ['one']);
  assert.equal(view.timers.filter((timer) => !timer.cancelled).length, 0);
  view.worker.stop();
});

test('unknown private outcome stays pending after a bounded retry budget', async () => {
  const view = fixture({ seen: () => false });
  view.rows.push({ peerUserId: 'peer', messageId: 'one', qualifiedAt: '1', generation: 'first' });
  view.worker.wake();
  for (let index = 0; index < 6; index++) await view.run();
  assert.deepEqual(view.confirmed, []);
  assert.equal(view.calls.length, 3);
  assert.equal(view.timers.filter((timer) => !timer.cancelled).length, 0);
  view.worker.stop();
});

test('starting a replacement stops the earlier owner worker', () => {
  const view = fixture();
  view.worker.wake();
  const replacement = view.replaceWorker();
  assert.equal(view.timers.filter((timer) => !timer.cancelled).length, 0);
  view.worker.wake();
  assert.equal(view.timers.filter((timer) => !timer.cancelled).length, 0);
  replacement.wake();
  assert.equal(view.timers.filter((timer) => !timer.cancelled).length, 1);
  replacement.stop();
});

test('a wake arriving during an in-flight private RPC triggers a follow-up scan', async () => {
  let finish;
  const view = fixture({ seen: () => new Promise((resolve) => { finish = resolve; }) });
  view.rows.push({ peerUserId: 'peer', messageId: 'one', qualifiedAt: '1', generation: 'first' });
  view.worker.wake(); await view.run();
  view.worker.wake(); finish(true); await tick();
  assert.equal(await view.run(), 200);
  assert.deepEqual(view.confirmed, ['one']);
  view.worker.stop();
});

test('retired session cannot confirm after a delayed server response', async () => {
  let finish;
  const view = fixture({ seen: () => new Promise((resolve) => { finish = resolve; }) });
  view.rows.push({ peerUserId: 'peer', messageId: 'one', qualifiedAt: '1', generation: 'first' });
  view.worker.wake(); await view.run();
  view.retire(); view.worker.suspend(); finish(true); await tick();
  assert.deepEqual(view.confirmed, []);
  view.worker.stop();
});

test('generation change resets cursor before reading the new owner scope', async () => {
  const view = fixture();
  view.rows.push({ peerUserId: 'peer', messageId: 'old', qualifiedAt: '9', generation: 'first' },
    { peerUserId: 'peer', messageId: 'new', qualifiedAt: '1', generation: 'second' });
  view.worker.wake(); await view.run();
  view.setGeneration({ generationId: 'second', targetId: 'second-target' });
  await view.run();
  assert.deepEqual(view.confirmed, ['old', 'new']);
  view.worker.stop();
});

test('inactive app performs no work until resumed', async () => {
  const view = fixture();
  view.rows.push({ peerUserId: 'peer', messageId: 'one', qualifiedAt: '1', generation: 'first' });
  view.setActive(false); view.worker.wake();
  assert.equal(view.timers.filter((timer) => !timer.cancelled).length, 0);
  view.setActive(true); view.worker.wake(); await view.run();
  assert.deepEqual(view.confirmed, ['one']);
  view.worker.stop();
});

test('transient private failure backs off and retries without public submission', async () => {
  let attempts = 0;
  const view = fixture({ seen: () => {
    if (++attempts === 1) throw Object.assign(Error('offline'), { code: '08006' });
    return true;
  } });
  view.rows.push({ peerUserId: 'peer', messageId: 'one', qualifiedAt: '1', generation: 'first' });
  view.worker.wake(); await view.run(); await view.run();
  assert.ok((await view.run()) >= 2000);
  assert.deepEqual(view.confirmed, ['one']);
  view.worker.stop();
});
