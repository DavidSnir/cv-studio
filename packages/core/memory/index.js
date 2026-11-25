// Public entry point of @cv-studio/core/memory. See CONTRACT.md.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MemoryError, guard } from './errors.js';
import { LATEST_VERSION, backupFile, migrate, userVersion } from './migrations.js';
import * as proposals from './proposals.js';
import * as queries from './queries.js';
import { renderSnapshot } from './snapshot.js';
import { loadState } from './store.js';

export { MemoryError } from './errors.js';
export { resolveMemoryPath } from './paths.js';

export function openMemory({ path: filePath, now = () => new Date(), readOnly = false } = {}) {
  if (typeof filePath !== 'string' || filePath === '') {
    throw new MemoryError('invalid_path', 'openMemory needs a database path.');
  }
  const inMemory = filePath === ':memory:';
  if (readOnly) return openReadOnly(filePath, now, inMemory);
  let db;
  let backupPath = null;
  try {
    let existed = false;
    if (!inMemory) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      existed = fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
    }
    db = new DatabaseSync(filePath);
    db.exec('PRAGMA busy_timeout = 5000');
    const version = userVersion(db);
    if (version > LATEST_VERSION) {
      throw new MemoryError(
        'schema_too_new',
        `The memory file is schema version ${version}; this build supports up to ${LATEST_VERSION}.`,
      );
    }
    if (existed && version < LATEST_VERSION) backupPath = backupFile(db, filePath, version, now);
    if (!inMemory) db.exec('PRAGMA journal_mode = WAL');
    if (version < LATEST_VERSION) migrate(db);
  } catch (e) {
    try {
      db?.close();
    } catch {
      // already closed
    }
    if (e instanceof MemoryError) throw e;
    if (e && typeof e.code === 'string' && e.code.startsWith('ERR_SQLITE')) {
      throw new MemoryError('database_error', 'The memory database could not be opened.');
    }
    throw e;
  }

  const ctx = { db, now };
  return {
    backupPath,
    close: () => db.close(),
    snapshot: ({ includePrivate = true } = {}) =>
      guard(() => renderSnapshot(loadState(db), { includePrivate, now: now() })),
    list: (opts) => guard(() => queries.list(loadState(db), opts)),
    get: (id) => guard(() => queries.get(db, id)),
    search: (text, opts) => guard(() => queries.search(loadState(db), text, opts)),
    evidence: (skillIdOrName) => guard(() => queries.evidence(loadState(db), skillIdOrName)),
    validate: () => guard(() => queries.validate(loadState(db), now())),
    propose: (changes, opts) => guard(() => proposals.propose(ctx, changes, opts)),
    commit: (proposalId, opts) => guard(() => proposals.commit(ctx, proposalId, opts)),
    discard: (proposalId, opts) => guard(() => proposals.discard(ctx, proposalId, opts)),
    history: (opts) => guard(() => queries.history(db, opts)),
  };
}

// Opens an existing, current memory file without ever creating, migrating or writing it.
// Write methods throw 'read_only'.
function openReadOnly(filePath, now, inMemory) {
  if (inMemory) throw new MemoryError('invalid_path', 'A read-only memory needs a database file.');
  if (!fs.existsSync(filePath) || fs.statSync(filePath).size === 0) {
    throw new MemoryError('not_found', 'There is no memory database yet.');
  }
  let db;
  try {
    db = new DatabaseSync(filePath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 5000');
    const version = userVersion(db);
    if (version > LATEST_VERSION) {
      throw new MemoryError(
        'schema_too_new',
        `The memory file is schema version ${version}; this build supports up to ${LATEST_VERSION}.`,
      );
    }
    if (version < LATEST_VERSION) {
      throw new MemoryError(
        'schema_outdated',
        'The memory file needs an upgrade; open it for writing once to migrate it.',
      );
    }
  } catch (e) {
    try {
      db?.close();
    } catch {
      // already closed
    }
    if (e instanceof MemoryError) throw e;
    throw new MemoryError('database_error', 'The memory database could not be opened.');
  }
  const readOnlyError = () => {
    throw new MemoryError('read_only', 'This memory was opened read-only.');
  };
  return {
    backupPath: null,
    readOnly: true,
    close: () => db.close(),
    snapshot: ({ includePrivate = true } = {}) =>
      guard(() => renderSnapshot(loadState(db), { includePrivate, now: now() })),
    list: (opts) => guard(() => queries.list(loadState(db), opts)),
    get: (id) => guard(() => queries.get(db, id)),
    search: (text, opts) => guard(() => queries.search(loadState(db), text, opts)),
    evidence: (skillIdOrName) => guard(() => queries.evidence(loadState(db), skillIdOrName)),
    validate: () => guard(() => queries.validate(loadState(db), now())),
    propose: readOnlyError,
    commit: readOnlyError,
    discard: readOnlyError,
    history: (opts) => guard(() => queries.history(db, opts)),
  };
}
