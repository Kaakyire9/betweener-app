const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { openJournal } = require('../scripts/lib/bmre-erasure-journal-rehearsal.cjs');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bmre-erasure-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'independent.sqlite');
}

test('ready work survives a worker restart and can be claimed without a user session', t => {
  const path = fixture(t);
  let journal = openJournal(path, 'project-a');
  journal.enqueue('task-1', 'gen-1', 'storage');
  journal.close();
  journal = openJournal(path, 'project-a');
  assert.equal(journal.begin('task-1').state, 'uncertain');
  assert.equal(journal.audit().counts.uncertain, 1);
  journal.close();
});

test('a crash after admission persists uncertainty and never automatically retries', t => {
  const path = fixture(t);
  let journal = openJournal(path, 'project-a');
  journal.enqueue('task-1', 'gen-1', 'auth');
  journal.begin('task-1');
  journal.close();
  journal = openJournal(path, 'project-a');
  assert.throws(() => journal.begin('task-1'), /NOT_READY/);
  assert.equal(journal.audit().counts.uncertain, 1);
  journal.close();
});

test('a held independent journal survives restoring an older application database', t => {
  const path = fixture(t);
  let journal = openJournal(path, 'project-a');
  journal.enqueue('task-1', 'gen-1', 'storage');
  journal.begin('task-1');
  journal.hold();
  journal.close();
  writeFileSync(join(dirname(path), 'application-snapshot'), 'old image with no deletion records');
  journal = openJournal(path, 'project-a');
  assert.throws(() => journal.enqueue('task-2', 'gen-1', 'auth'), /RECOVERY_HELD/);
  assert.equal(journal.audit().counts.uncertain, 1);
  assert.equal(journal.audit().admission, 'not-evaluated');
  journal.close();
});

test('hold and begin serialize across independent connections', t => {
  const path = fixture(t);
  const first = openJournal(path, 'project-a');
  const second = openJournal(path, 'project-a');
  first.enqueue('task-1', 'gen-1', 'storage');
  first.hold();
  assert.throws(() => second.begin('task-1'), /RECOVERY_HELD/);
  assert.equal(second.audit().counts.ready, 1);
  first.close();
  second.close();
});

test('response must match the exact target, attempt, generation and service', t => {
  const journal = openJournal(fixture(t), 'project-a');
  journal.enqueue('task-1', 'gen-1', 'storage');
  journal.begin('task-1');
  const receipt = { id: 'task-1', generation: 'gen-1', kind: 'storage', target: 'project-a' };
  for (const change of [{ id: 'other' }, { generation: 'gen-2' }, { kind: 'auth' }, { target: 'project-b' }]) {
    assert.throws(() => journal.recordSuccessfulResponse({ ...receipt, ...change }), /MISMATCH/);
  }
  assert.equal(journal.audit().counts.uncertain, 1);
  journal.hold();
  journal.recordSuccessfulResponse(receipt);
  assert.equal(journal.audit().counts.completed, 1);
  assert.equal(journal.audit().admission, 'not-evaluated');
  journal.close();
});

test('journal refuses reuse under a different target identity', t => {
  const path = fixture(t);
  const journal = openJournal(path, 'project-a');
  journal.close();
  assert.throws(() => openJournal(path, 'project-b'), /TARGET_MISMATCH/);
});
