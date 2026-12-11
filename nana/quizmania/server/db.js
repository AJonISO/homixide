'use strict';
// SQLite access layer (built into Node 22+ as node:sqlite). Every query in the application
// goes through prepared statements created here, so SQL injection is not possible through
// parameter values. Swapping to PostgreSQL later means replacing this module and the SQL files.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

let db = null;
const stmtCache = new Map();

function open(file) {
  if (db) return db;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  return db;
}

function close() {
  if (!db) return;
  stmtCache.clear();
  try { db.close(); } catch { /* already closed */ }
  db = null;
}

function prep(sql) {
  let s = stmtCache.get(sql);
  if (!s) { s = db.prepare(sql); stmtCache.set(sql, s); }
  return s;
}

const get = (sql, ...p) => prep(sql).get(...p);
const all = (sql, ...p) => prep(sql).all(...p);
const run = (sql, ...p) => prep(sql).run(...p);

let txDepth = 0;
// Runs fn inside a transaction. Nested calls use savepoints so they compose safely.
function tx(fn) {
  const sp = `sp${txDepth}`;
  if (txDepth === 0) db.exec('BEGIN IMMEDIATE'); else db.exec(`SAVEPOINT ${sp}`);
  txDepth++;
  try {
    const result = fn();
    txDepth--;
    if (txDepth === 0) db.exec('COMMIT'); else db.exec(`RELEASE ${sp}`);
    return result;
  } catch (err) {
    txDepth--;
    if (txDepth === 0) db.exec('ROLLBACK'); else db.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw err;
  }
}

function migrate(dir = path.join(__dirname, 'migrations')) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const done = new Set(all('SELECT name FROM schema_migrations').map(r => r.name));
  const files = fs.readdirSync(dir).filter(f => /^\d+_.+\.sql$/.test(f)).sort();
  const applied = [];
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    tx(() => {
      db.exec(sql);
      run('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)', f, new Date().toISOString());
    });
    applied.push(f);
  }
  return applied;
}

function ping() { return get('SELECT 1 AS ok').ok === 1; }

module.exports = { open, close, get, all, run, tx, migrate, ping, raw: () => db };
