import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { runBackup } from './backup-data.mjs';

const script = fileURLToPath(new URL('./backup-data.mjs', import.meta.url));
const run = promisify(execFile);
const quiet = () => {};

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'cv-backup-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'repo');
  await mkdir(root);
  return { base, root, dest: join(base, 'backups') };
}

async function put(root, path, text) {
  const file = join(root, ...path.split('/'));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}

test('copies every present folder with the same relative paths and skips missing ones', async (t) => {
  const { root, dest } = await fixture(t);
  await put(root, 'agent/inventory/projects.yaml', '- id: synthetic-project');
  await put(root, 'agent/resumes/example/v1/resume.md', '# Synthetic');
  await put(root, 'telegram/.local/state.json', '{}');
  const result = await runBackup({ root, dest, now: new Date(2026, 10, 25, 9, 8, 7), log: quiet });
  assert.equal(result.errors.length, 0);
  assert.equal(result.files, 3);
  assert.deepEqual(result.folders, { 'agent/inventory': 1, 'agent/resumes': 1, 'telegram/.local': 1 });
  assert(result.path.endsWith('2026-11-25-090807'));
  assert.equal(await readFile(join(result.path, 'agent/resumes/example/v1/resume.md'), 'utf8'), '# Synthetic');
  assert(!existsSync(join(result.path, 'agent', 'exports')));
  assert(!existsSync(join(result.path, 'job-hub')));
});

test('refuses a destination inside the repository', async (t) => {
  const { root } = await fixture(t);
  await put(root, 'agent/inventory/a.yaml', '- id: a');
  await assert.rejects(runBackup({ root, dest: join(root, 'backups'), log: quiet }), /inside the repository/);
  await assert.rejects(runBackup({ root, dest: root, log: quiet }), /inside the repository/);
  assert(!existsSync(join(root, 'backups')));
});

test('never overwrites an existing backup folder', async (t) => {
  const { root, dest } = await fixture(t);
  await put(root, 'agent/inventory/a.yaml', 'first');
  const now = new Date(2026, 0, 2, 3, 4, 5);
  const first = await runBackup({ root, dest, now, log: quiet });
  await put(root, 'agent/inventory/a.yaml', 'second');
  await assert.rejects(runBackup({ root, dest, now, log: quiet }), { code: 'EEXIST' });
  assert.equal(await readFile(join(first.path, 'agent/inventory/a.yaml'), 'utf8'), 'first');
  assert.equal((await readdir(dest)).length, 1);
});

test('copies a SQLite database as one consistent file', async (t) => {
  const { root, dest } = await fixture(t);
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { return t.skip('node:sqlite needs --experimental-sqlite.'); }
  await mkdir(join(root, 'job-hub', 'data'), { recursive: true });
  const database = new DatabaseSync(join(root, 'job-hub', 'data', 'jobs.sqlite3'));
  database.exec("PRAGMA journal_mode=WAL; CREATE TABLE jobs (id TEXT); INSERT INTO jobs VALUES ('synthetic');");
  // The database stays open, so its data may still be in the -wal file.
  const result = await runBackup({ root, dest, log: quiet });
  database.close();
  assert.equal(result.errors.length, 0);
  assert.equal(result.sqlite, 'VACUUM INTO');
  const copy = new DatabaseSync(join(result.path, 'job-hub', 'data', 'jobs.sqlite3'), { readOnly: true });
  assert.deepEqual(copy.prepare('SELECT id FROM jobs').all().map((row) => ({ ...row })), [{ id: 'synthetic' }]);
  copy.close();
  assert.deepEqual(await readdir(join(result.path, 'job-hub', 'data')), ['jobs.sqlite3']);
});

test('exits zero on success and non-zero on a copy error or unsafe destination', async (t) => {
  const { root, dest } = await fixture(t);
  await put(root, 'agent/inventory/a.yaml', '- id: a');
  const base = ['--experimental-sqlite', '--no-warnings', script, '--root', root];
  const ok = await run(process.execPath, [...base, '--dest', dest]);
  assert.match(ok.stdout, /1 file backed up/);
  // A file where a folder is expected cannot be backed up.
  await put(root, 'agent/exports', 'not a folder');
  await assert.rejects(run(process.execPath, [...base, '--dest', join(dest, 'second')]), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /INCOMPLETE/);
    return true;
  });
  await assert.rejects(run(process.execPath, [...base, '--dest', join(root, 'inside')]), (error) => error.code === 1 && /inside the repository/.test(error.stderr));
});
