// Research-only: these synthetic SQL statements are not wired to Auth or media.
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, rmdirSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');

function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'bmre-offline-owner-'));
  const filename = path.join(directory, 'owner.sqlite');
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE owner_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      epoch INTEGER NOT NULL,
      owner TEXT,
      active INTEGER NOT NULL CHECK (active IN (0,1)),
      profile TEXT
    );
    INSERT INTO owner_state VALUES (1, 0, NULL, 0, NULL);`);
  const get = () => db.prepare('SELECT epoch, owner, active, profile FROM owner_state WHERE id = 1').get();
  const transition = (epoch, owner, active, profile) => db.prepare(`
    UPDATE owner_state SET epoch = epoch + 1, owner = ?, active = ?, profile = ?
    WHERE id = 1 AND epoch = ?`).run(owner, active, profile, epoch).changes;
  const write = (epoch, owner, profile) => db.prepare(`
    UPDATE owner_state SET profile = ? WHERE id = 1 AND epoch = ? AND owner = ? AND active = 1
  `).run(profile, epoch, owner).changes;
  return { db, filename, get, transition, write, close() {
    db.close();
    for (const file of [filename, `${filename}-wal`, `${filename}-shm`]) rmSync(file, { force: true });
    rmdirSync(directory);
  } };
}

test('conditional owner epochs reject delayed snapshots after A to B to A', () => {
  const f = fixture();
  try {
    assert.equal(f.transition(0, 'alice', 1, 'a1'), 1);
    assert.equal(f.transition(1, 'bob', 1, 'b'), 1);
    assert.equal(f.transition(2, 'alice', 1, 'a2'), 1);
    assert.equal(f.write(1, 'alice', 'stale-a1'), 0);
    assert.equal(f.write(2, 'bob', 'stale-b'), 0);
    assert.equal(f.write(3, 'alice', 'current-a2'), 1);
    assert.equal(f.get().profile, 'current-a2');
  } finally { f.close(); }
});

test('committed retirement survives restart and rejects old epoch writes', () => {
  const f = fixture();
  let reopened;
  try {
    assert.equal(f.transition(0, 'alice', 1, 'cached'), 1);
    assert.equal(f.transition(1, null, 0, null), 1);
    reopened = new DatabaseSync(f.filename);
    assert.deepEqual({ ...reopened.prepare('SELECT epoch, owner, active, profile FROM owner_state').get() },
      { epoch: 2, owner: null, active: 0, profile: null });
    assert.equal(f.write(1, 'alice', 'late'), 0);
  } finally { reopened?.close(); f.close(); }
});

test('failed retirement rolls back and must not be reported durable', () => {
  const f = fixture();
  try {
    assert.equal(f.transition(0, 'alice', 1, 'cached'), 1);
    f.db.exec('BEGIN IMMEDIATE');
    assert.equal(f.transition(1, null, 0, null), 1);
    f.db.exec('ROLLBACK');
    assert.deepEqual({ ...f.get() }, { epoch: 1, owner: 'alice', active: 1, profile: 'cached' });
  } finally { f.close(); }
});

test('another SQLite connection cannot commit stale writes through a held retirement transaction', () => {
  const f = fixture();
  let other;
  try {
    assert.equal(f.transition(0, 'alice', 1, 'cached'), 1);
    other = new DatabaseSync(f.filename);
    other.exec('PRAGMA busy_timeout=0');
    f.db.exec('BEGIN IMMEDIATE');
    assert.equal(f.transition(1, null, 0, null), 1);
    const staleWrite = other.prepare('UPDATE owner_state SET profile = ? WHERE id = 1 AND epoch = ? AND owner = ? AND active = 1');
    assert.throws(() => staleWrite.run('late', 1, 'alice'), /locked/);
    f.db.exec('COMMIT');
    assert.equal(staleWrite.run('late', 1, 'alice').changes, 0);
  } finally { other?.close(); f.close(); }
});
