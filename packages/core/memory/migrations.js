import fs from 'node:fs';
import { MemoryError } from './errors.js';

// Numbered migrations, applied in order; PRAGMA user_version holds the last applied number.
// Only append to this list. Never edit a released migration.
export const MIGRATIONS = [
  {
    version: 1,
    sql: `
CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  title TEXT,
  organization TEXT,
  start_date TEXT,
  end_date TEXT,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  last_confirmed TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  extra TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE facts (
  id TEXT PRIMARY KEY,
  entry_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  personal INTEGER CHECK (personal IN (0, 1)),
  metric TEXT,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  position INTEGER NOT NULL
);
CREATE INDEX facts_by_entry ON facts (entry_id, position);
CREATE TABLE links (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  type TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id, type)
);
CREATE INDEX links_by_target ON links (to_id);
CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  entry_id TEXT,
  fact_id TEXT,
  kind TEXT NOT NULL,
  supports TEXT NOT NULL,
  reference TEXT,
  shareable INTEGER NOT NULL DEFAULT 0 CHECK (shareable IN (0, 1))
);
CREATE TABLE skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  explicit INTEGER NOT NULL CHECK (explicit IN (0, 1)),
  proficiency TEXT,
  description TEXT,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private'))
);
CREATE TABLE preferences (
  id TEXT PRIMARY KEY,
  rule TEXT NOT NULL,
  scope TEXT NOT NULL,
  created_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
CREATE TABLE changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  op TEXT NOT NULL,
  target_id TEXT NOT NULL,
  before TEXT,
  after TEXT,
  note TEXT,
  proposal_id TEXT
);
CREATE INDEX changes_by_target ON changes (target_id);
CREATE TRIGGER changes_no_update BEFORE UPDATE ON changes
BEGIN SELECT RAISE(ABORT, 'history is append-only'); END;
CREATE TRIGGER changes_no_delete BEFORE DELETE ON changes
BEGIN SELECT RAISE(ABORT, 'history is append-only'); END;
CREATE TABLE proposals (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('open', 'committed', 'discarded')),
  base_change_id INTEGER NOT NULL,
  actor TEXT NOT NULL,
  note TEXT,
  ops TEXT NOT NULL,
  diff TEXT NOT NULL,
  warnings TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT
);
`,
  },
];

export const LATEST_VERSION = MIGRATIONS.length;

export function userVersion(db) {
  return db.prepare('PRAGMA user_version').get().user_version;
}

// Copies the database to <path>.bak-v<old>-<timestamp>. VACUUM INTO gives a consistent copy even
// when the file is in WAL mode.
export function backupFile(db, filePath, oldVersion, now) {
  const stamp = now().toISOString().replace(/[-:]/g, '').replace('.', '');
  let target = `${filePath}.bak-v${oldVersion}-${stamp}`;
  for (let n = 2; fs.existsSync(target); n += 1) {
    target = `${filePath}.bak-v${oldVersion}-${stamp}-${n}`;
  }
  try {
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } catch {
    throw new MemoryError(
      'backup_failed',
      'Could not back up the memory file before migrating; nothing was changed.',
    );
  }
  return target;
}

export function migrate(db) {
  db.exec('BEGIN IMMEDIATE');
  let version = 0;
  try {
    const current = userVersion(db);
    for (const m of MIGRATIONS) {
      if (m.version <= current) continue;
      version = m.version;
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    if (e instanceof MemoryError) throw e;
    const code = typeof e?.code === 'string' ? e.code : 'unknown';
    throw new MemoryError(
      'migration_failed',
      `The memory database migration to version ${version} failed (${code}); the file was left unchanged.`,
    );
  }
}
