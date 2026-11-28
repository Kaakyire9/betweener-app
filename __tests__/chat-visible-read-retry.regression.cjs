const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const ts = require('typescript');

function fixture(onSpace) {
  const timers = [];
  const exports = {};
  const code = ts.transpileModule(readFileSync('lib/chat/read-state/chat-visible-read-retry.ts', 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(code, { exports, Math: { min: Math.min, round: Math.round, random: () => 0 },
    setTimeout: (run, delay) => { const timer = { run, delay, cancelled: false }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { timer.cancelled = true; },
  });
  const queue = new exports.ChatVisibleReadRetryQueue(onSpace);
  return { queue, timers, run: async () => {
    const timer = timers.find((item) => !item.cancelled);
    assert.ok(timer);
    timer.cancelled = true;
    timer.run();
    await new Promise((resolve) => setImmediate(resolve));
    return timer.delay;
  } };
}

test('failed work retries in one shared slow lane and deduplicates a message', async () => {
  const view = fixture();
  let calls = 0;
  view.queue.enqueue('a', async () => ++calls === 1 ? 'retry' : 'done');
  view.queue.enqueue('a', async () => ++calls === 1 ? 'retry' : 'done');
  assert.equal(await view.run(), 1000);
  assert.equal(await view.run(), 2000);
  assert.equal(calls, 2);
  assert.equal(view.timers.filter((timer) => !timer.cancelled).length, 0);
});

test('removal during an in-flight failure prevents a retry after scrolling away', async () => {
  const view = fixture();
  let finish;
  view.queue.enqueue('a', () => new Promise((resolve) => { finish = resolve; }));
  await view.run();
  view.queue.remove('a');
  finish('retry');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(view.timers.filter((timer) => !timer.cancelled).length, 0);
});

test('a disposed thread cannot schedule more work and capacity is bounded', () => {
  const view = fixture();
  for (let index = 0; index < 500; index++) assert.equal(view.queue.enqueue(String(index), async () => 'done'), true);
  assert.equal(view.queue.enqueue('overflow', async () => 'done'), false);
  view.queue.dispose();
  assert.equal(view.queue.enqueue('new', async () => 'done'), false);
  assert.equal(view.timers.filter((timer) => !timer.cancelled).length, 0);
});

test('removing a queued item announces capacity for an overflow read', () => {
  let freed = 0;
  const view = fixture(() => { freed++; });
  for (let index = 0; index < 500; index++) view.queue.enqueue(String(index), async () => 'done');
  view.queue.remove('0');
  assert.equal(freed, 1);
  assert.equal(view.queue.enqueue('overflow', async () => 'done'), true);
  view.queue.dispose();
});

test('reconnection wakes pending work promptly without overlapping in-flight work', async () => {
  const view = fixture();
  let finish;
  let calls = 0;
  view.queue.enqueue('a', () => { calls++; return new Promise((resolve) => { finish = resolve; }); });
  view.queue.wake();
  assert.equal(await view.run(), 200);
  view.queue.wake();
  assert.equal(calls, 1);
  assert.equal(view.timers.filter((timer) => !timer.cancelled).length, 0);
  finish('done');
  await new Promise((resolve) => setImmediate(resolve));
});

test('a failing message rotates behind other visible messages', async () => {
  const view = fixture();
  const order = [];
  view.queue.enqueue('a', async () => { order.push('a'); return 'retry'; });
  view.queue.enqueue('b', async () => { order.push('b'); return 'done'; });
  await view.run();
  await view.run();
  assert.deepEqual(order, ['a', 'b']);
});

test('repeated failures back off to a bounded five-minute delay', async () => {
  const view = fixture();
  view.queue.enqueue('a', async () => 'retry');
  let delay = 0;
  for (let index = 0; index < 12; index++) delay = await view.run();
  assert.equal(delay, 300000);
  view.queue.dispose();
});
