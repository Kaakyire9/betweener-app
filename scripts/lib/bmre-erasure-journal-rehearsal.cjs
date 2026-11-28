// LOCAL REHEARSAL ONLY. This SQLite model is not a Supabase integration,
// endpoint fence, proof of an exhaustive caller inventory, or restore permit.
// No credentials, personal IDs, paths or Storage objects belong in this file.
const { DatabaseSync } = require('node:sqlite');

function openJournal(filename, target) {
  if (typeof target !== 'string' || !target.trim()) throw Error('INVALID_TARGET');
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA busy_timeout = 1000;
    CREATE TABLE IF NOT EXISTS control (id INTEGER PRIMARY KEY CHECK(id = 1), target TEXT NOT NULL, held INTEGER NOT NULL CHECK(held IN (0,1)));
    CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, generation TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('auth','storage')), state TEXT NOT NULL CHECK(state IN ('ready','uncertain','completed')));
  `);
  db.prepare('INSERT OR IGNORE INTO control VALUES (1, ?, 0)').run(target);
  if (db.prepare('SELECT target FROM control WHERE id = 1').get().target !== target) {
    db.close();
    throw Error('TARGET_MISMATCH');
  }

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = action();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function open() {
    if (db.prepare('SELECT held FROM control WHERE id = 1').get().held) throw Error('RECOVERY_HELD');
  }
  function validate(id, generation, kind) {
    if (![id, generation].every(value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value))
      || !['auth', 'storage'].includes(kind)) throw Error('INVALID_OPERATION');
  }

  return {
    enqueue(id, generation, kind) {
      validate(id, generation, kind);
      return transaction(() => {
        open();
        db.prepare('INSERT INTO operations VALUES (?, ?, ?, ?)').run(id, generation, kind, 'ready');
      });
    },
    // Mark uncertain durably BEFORE issuing the actual external request.
    // Even a crash before issuing it is conservatively uncertain afterwards.
    begin(id) {
      return transaction(() => {
        open();
        const result = db.prepare("UPDATE operations SET state = 'uncertain' WHERE id = ? AND state = 'ready'").run(id);
        if (result.changes !== 1) throw Error('NOT_READY');
        return db.prepare('SELECT id, generation, kind, state FROM operations WHERE id = ?').get(id);
      });
    },
    hold() { return transaction(() => db.prepare('UPDATE control SET held = 1 WHERE id = 1').run()); },
    // This models a trusted adapter seeing a successful response for precisely
    // the attempt it sent. It does not authenticate or prove provider evidence.
    recordSuccessfulResponse({ id, generation, kind, target: responseTarget }) {
      validate(id, generation, kind);
      if (responseTarget !== target) throw Error('TARGET_MISMATCH');
      return transaction(() => {
        const result = db.prepare("UPDATE operations SET state = 'completed' WHERE id = ? AND generation = ? AND kind = ? AND state = 'uncertain'").run(id, generation, kind);
        if (result.changes !== 1) throw Error('ATTEMPT_MISMATCH');
      });
    },
    audit() {
      const { held } = db.prepare('SELECT held FROM control WHERE id = 1').get();
      const rows = db.prepare('SELECT state, COUNT(*) AS count FROM operations GROUP BY state').all();
      const counts = { ready: 0, uncertain: 0, completed: 0 };
      for (const row of rows) counts[row.state] = row.count;
      // Never produce an admission decision: complete external inventory,
      // independent deployment and the availability of source bytes are not
      // established by this journal.
      return { held: Boolean(held), counts, admission: 'not-evaluated' };
    },
    close() { db.close(); },
  };
}

module.exports = { openJournal };
