// Copy CV Studio's personal data folders into a new timestamped backup folder.
// Usage: node --experimental-sqlite scripts/backup-data.mjs [--dest <folder>]
// Destination: --dest, else CV_STUDIO_BACKUP_DIR, else <home>/cv-studio-backups.
import { copyFile, lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const dataFolders = [
  'agent/inventory',
  'agent/resumes',
  'agent/exports',
  'cv-preview/.local',
  'telegram/.local',
  'job-hub/data',
  'data', // memory.sqlite3 (CV_STUDIO_DATA elsewhere is not covered; back that folder up yourself)
];

const databaseFile = /\.(sqlite3?|db)$/i;
const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function stamp(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

export function defaultDestination(env = process.env) {
  return env.CV_STUDIO_BACKUP_DIR || join(env.USERPROFILE || env.HOME || homedir(), 'cv-studio-backups');
}

// Resolve through the nearest existing ancestor so symlinks cannot hide a path inside the repo.
async function realish(path) {
  const tail = [];
  let current = resolve(path);
  for (;;) {
    try { return join(await realpath(current), ...tail.reverse()); }
    catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      tail.push(current.slice(parent.length).replace(/^[\\/]+/, ''));
      current = parent;
    }
  }
}

async function hasSqliteHeader(path) {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(16);
    const { bytesRead } = await file.read(buffer, 0, 16, 0);
    return bytesRead === 16 && buffer.equals(Buffer.from('SQLite format 3\0'));
  } finally { await file.close(); }
}

async function loadSqlite() {
  try { return (await import('node:sqlite')).DatabaseSync; }
  catch { return null; }
}

// VACUUM INTO writes one consistent database file, including pending WAL content.
function copyDatabase(DatabaseSync, source, target) {
  const database = new DatabaseSync(source, { readOnly: true });
  try { database.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`); }
  finally { database.close(); }
}

async function copyFolder(source, target, context, counts) {
  await mkdir(target, { recursive: true });
  const entries = await readdir(source, { withFileTypes: true });
  // Only files with the SQLite header count as databases; anything else is copied as plain bytes.
  const databases = new Set();
  for (const entry of entries) {
    if (!entry.isFile() || !databaseFile.test(entry.name)) continue;
    try { if (await hasSqliteHeader(join(source, entry.name))) databases.add(entry.name); }
    catch (error) { counts.errors.push(`${join(source, entry.name)}: ${error.message}`); }
  }
  for (const entry of entries) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    try {
      if (entry.isSymbolicLink()) { counts.skipped.push(from); continue; }
      if (entry.isDirectory()) { await copyFolder(from, to, context, counts); continue; }
      if (!entry.isFile()) { counts.skipped.push(from); continue; }
      // With node:sqlite the consolidated copy replaces the -wal/-shm companions.
      const companion = /-(wal|shm)$/.exec(entry.name);
      if (context.DatabaseSync && companion && databases.has(entry.name.slice(0, -companion[0].length))) continue;
      if (context.DatabaseSync && databases.has(entry.name)) {
        // A real database that cannot be copied consistently is an error, never a partial copy.
        try { copyDatabase(context.DatabaseSync, from, to); counts.databases += 1; }
        catch (error) { counts.errors.push(`${from}: SQLite copy failed (${error.message}); is another program holding it locked?`); continue; }
      } else {
        if (databases.has(entry.name)) {
          counts.warnings.push(`${from}: WARNING node:sqlite is unavailable, so this database was copied as a plain file together with its -wal/-shm files. Copy it only while the studio is stopped (make off), or run Node 22.13+ / pass --experimental-sqlite.`);
        }
        await copyFile(from, to);
      }
      counts.files += 1;
    } catch (error) {
      counts.errors.push(`${from}: ${error.message}`);
    }
  }
}

export async function runBackup({ root = defaultRoot, dest = defaultDestination(), now = new Date(), log = console.log, sqlite } = {}) {
  const realRoot = await realish(root);
  const realDest = await realish(dest);
  const inside = relative(realRoot, realDest);
  if (inside === '' || (!inside.startsWith('..') && !isAbsolute(inside))) {
    throw new Error(`Refusing to back up inside the repository (${realDest}). Choose a folder outside ${realRoot}.`);
  }
  const DatabaseSync = sqlite === undefined ? await loadSqlite() : sqlite;
  const backup = join(realDest, stamp(now));
  await mkdir(realDest, { recursive: true });
  // Non-recursive mkdir fails if the folder exists, so a backup is never overwritten or merged.
  await mkdir(backup);
  const result = { path: backup, folders: {}, files: 0, errors: [], warnings: [], sqlite: DatabaseSync ? 'VACUUM INTO' : 'file copy' };
  for (const folder of dataFolders) {
    const source = join(root, ...folder.split('/'));
    let info;
    try { info = await lstat(source); } catch (error) {
      if (error.code === 'ENOENT') { log(`skipped  ${folder} (not present)`); continue; }
      result.errors.push(`${source}: ${error.message}`); continue;
    }
    if (!info.isDirectory()) { result.errors.push(`${source}: not a folder`); continue; }
    const counts = { files: 0, databases: 0, skipped: [], errors: [], warnings: [] };
    try { await copyFolder(source, join(backup, ...folder.split('/')), { DatabaseSync }, counts); }
    catch (error) { counts.errors.push(`${source}: ${error.message}`); }
    result.folders[folder] = counts.files;
    result.files += counts.files;
    result.errors.push(...counts.errors);
    result.warnings.push(...counts.warnings, ...counts.skipped.map((p) => `${p}: symbolic link skipped.`));
    log(`copied   ${folder}: ${counts.files} file${counts.files === 1 ? '' : 's'}${counts.databases ? ` (${counts.databases} SQLite via VACUUM INTO)` : ''}`);
  }
  return result;
}

function parseArguments(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--dest' || flag === '--root') {
      if (!argv[i + 1]) throw new Error(`${flag} needs a value.`);
      options[flag.slice(2)] = resolve(argv[++i]);
    } else throw new Error(`Unknown argument "${flag}". Usage: backup-data.mjs [--dest <folder>]`);
  }
  return options;
}

async function main() {
  let result;
  try { result = await runBackup(parseArguments(process.argv.slice(2))); }
  catch (error) { console.error(`Backup failed: ${error.message}`); process.exit(1); }
  for (const warning of result.warnings) console.warn(`warning: ${warning}`);
  for (const error of result.errors) console.error(`error: ${error}`);
  console.log(`\n${result.files} file${result.files === 1 ? '' : 's'} backed up (SQLite: ${result.sqlite}).\nBackup: ${result.path}`);
  if (result.errors.length) {
    console.error(`Backup INCOMPLETE: ${result.errors.length} error${result.errors.length === 1 ? '' : 's'}.`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
