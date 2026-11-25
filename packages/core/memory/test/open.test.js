import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MemoryError, openMemory, resolveMemoryPath } from '../index.js';
import { NOW, SEED, apply, open } from './fixtures.js';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cvs-memory-test-'));

test('resolveMemoryPath uses CV_STUDIO_DATA or the repo data folder', () => {
  const custom = resolveMemoryPath({ CV_STUDIO_DATA: path.join(os.tmpdir(), 'somewhere') });
  assert.equal(custom, path.join(os.tmpdir(), 'somewhere', 'memory.sqlite3'));
  const fallback = resolveMemoryPath({});
  assert.equal(path.basename(fallback), 'memory.sqlite3');
  assert.equal(path.basename(path.dirname(fallback)), 'data');
});

test('an in-memory database opens, migrates and is empty', () => {
  const memory = open();
  assert.deepEqual(memory.validate(), { errors: [], warnings: [] });
  assert.deepEqual(memory.history(), []);
  assert.equal(memory.backupPath, null);
  memory.close();
});

test('a file database is created in a new folder, uses WAL and persists', () => {
  const dir = tempDir();
  const file = path.join(dir, 'nested', 'memory.sqlite3');
  const memory = openMemory({ path: file, now: () => NOW });
  apply(memory, SEED);
  memory.close();

  const raw = new DatabaseSync(file);
  assert.equal(raw.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 1);
  raw.close();

  const again = openMemory({ path: file, now: () => NOW });
  assert.equal(again.get('acme-corp').type, 'entry');
  assert.equal(again.backupPath, null, 'no backup when the schema is current');
  again.close();
  assert.deepEqual(
    fs.readdirSync(path.join(dir, 'nested')).filter((f) => f.includes('.bak-')),
    [],
  );
});

test('migrating an older non-empty file writes a backup first and keeps its data', () => {
  const dir = tempDir();
  const file = path.join(dir, 'memory.sqlite3');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE legacy_notes (note TEXT); INSERT INTO legacy_notes VALUES ('kept')");
  assert.equal(old.prepare('PRAGMA user_version').get().user_version, 0);
  old.close();

  const memory = openMemory({ path: file, now: () => NOW });
  assert.ok(memory.backupPath, 'a backup path is reported');
  assert.match(path.basename(memory.backupPath), /^memory\.sqlite3\.bak-v0-\d{8}T\d{6}\d{3}Z$/);
  memory.close();

  const backup = new DatabaseSync(memory.backupPath);
  assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 0);
  assert.equal(backup.prepare('SELECT note FROM legacy_notes').get().note, 'kept');
  assert.equal(
    backup.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'entries'").get().n,
    0,
    'the backup is the file as it was before migrating',
  );
  backup.close();

  const migrated = new DatabaseSync(file);
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 1);
  assert.equal(migrated.prepare('SELECT note FROM legacy_notes').get().note, 'kept');
  migrated.close();
});

test('an empty or missing file is not backed up', () => {
  const dir = tempDir();
  const file = path.join(dir, 'memory.sqlite3');
  fs.writeFileSync(file, '');
  const memory = openMemory({ path: file, now: () => NOW });
  assert.equal(memory.backupPath, null);
  memory.close();
});

test('a file from a newer schema is refused with a coded error', () => {
  const dir = tempDir();
  const file = path.join(dir, 'memory.sqlite3');
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA user_version = 99');
  raw.close();
  assert.throws(
    () => openMemory({ path: file }),
    (e) => e instanceof MemoryError && e.code === 'schema_too_new',
  );
});

test('openMemory needs a path', () => {
  assert.throws(
    () => openMemory({}),
    (e) => e instanceof MemoryError && e.code === 'invalid_path',
  );
});

test('history is append-only at the database level', () => {
  const dir = tempDir();
  const file = path.join(dir, 'memory.sqlite3');
  const memory = openMemory({ path: file, now: () => NOW });
  apply(memory, SEED);
  const raw = new DatabaseSync(file);
  assert.throws(() => raw.exec("UPDATE changes SET actor = 'x'"));
  assert.throws(() => raw.exec('DELETE FROM changes'));
  raw.close();
  assert.ok(memory.history().length > 0);
  memory.close();
});

test('readOnly never creates, migrates or writes the file', () => {
  const dir = tempDir();
  const file = path.join(dir, 'memory.sqlite3');
  assert.throws(() => openMemory({ path: file, readOnly: true }), { code: 'not_found' });
  assert.equal(fs.existsSync(file), false);
  assert.throws(() => openMemory({ path: ':memory:', readOnly: true }), { code: 'invalid_path' });

  const writer = openMemory({ path: file, now: () => NOW });
  apply(writer, SEED);
  writer.close();
  const before = fs.readFileSync(file);

  const reader = openMemory({ path: file, readOnly: true, now: () => NOW });
  assert.equal(reader.readOnly, true);
  assert.ok(reader.list().entries.length > 0);
  assert.match(reader.snapshot(), /acme-corp/);
  for (const call of [
    () => reader.propose([]),
    () => reader.commit('x'),
    () => reader.discard('x'),
  ]) {
    assert.throws(call, (e) => e instanceof MemoryError && e.code === 'read_only');
  }
  reader.close();
  assert.deepEqual(fs.readFileSync(file), before);

  const old = path.join(dir, 'old.sqlite3');
  const raw = new DatabaseSync(old);
  raw.exec('CREATE TABLE x (y); PRAGMA user_version = 0;');
  raw.close();
  assert.throws(() => openMemory({ path: old, readOnly: true }), { code: 'schema_outdated' });
  assert.deepEqual(
    fs.readdirSync(dir).filter((n) => n.includes('.bak-')),
    [],
  );
});
