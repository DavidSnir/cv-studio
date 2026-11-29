// The operational database (data/studio.sqlite3): jobs, applications, resume versions, status events and
// submission attempts (docs/improvement-plan.md §3.6). Career facts stay in memory.sqlite3.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export function resolveStudioPath(env = process.env) {
  const dir = env.CV_STUDIO_DATA ? path.resolve(env.CV_STUDIO_DATA) : path.join(REPO_ROOT, 'data');
  return path.join(dir, 'studio.sqlite3');
}

// Numbered migrations; PRAGMA user_version holds how many have run. Never edit one that shipped.
const MIGRATIONS = [`
  CREATE TABLE jobs (
    identity TEXT PRIMARY KEY, source TEXT, company TEXT, title TEXT NOT NULL,
    url TEXT, apply_url TEXT, first_seen TEXT, last_seen TEXT
  );
  CREATE TABLE applications (
    id INTEGER PRIMARY KEY, job_identity TEXT UNIQUE REFERENCES jobs(identity), slug TEXT UNIQUE,
    company TEXT, role TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE resume_versions (
    id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id),
    version INTEGER NOT NULL, resume_path TEXT, gaps_path TEXT, engine TEXT,
    pdf_path TEXT, pdf_sha256 TEXT, created_at TEXT NOT NULL,
    UNIQUE (application_id, version)
  );
  CREATE TABLE application_events (
    id INTEGER PRIMARY KEY, application_id INTEGER NOT NULL REFERENCES applications(id),
    status TEXT NOT NULL, at TEXT NOT NULL, note TEXT, source TEXT NOT NULL,
    UNIQUE (application_id, status, at, source)
  );
  CREATE TABLE submission_attempts (
    key TEXT PRIMARY KEY, application_id INTEGER REFERENCES applications(id),
    resume_version_id INTEGER REFERENCES resume_versions(id), url TEXT, attempt_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('reserved','submitted','failed','needs_check')),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
`];

export function openStudio({ path: filePath = resolveStudioPath(), now = () => new Date(), readOnly = false } = {}) {
  if (!readOnly) fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath, { readOnly });
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > MIGRATIONS.length) {
    db.close();
    throw new Error('The studio database is newer than this version of CV Studio.');
  }
  if (!readOnly) {
    db.exec('PRAGMA journal_mode=WAL');
    for (let n = version; n < MIGRATIONS.length; n += 1) {
      db.exec(`BEGIN IMMEDIATE; ${MIGRATIONS[n]}; PRAGMA user_version=${n + 1}; COMMIT;`);
    }
  }

  const stamp = () => now().toISOString();
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function upsertJob({ identity, source = null, company = null, title, url = null, apply_url = null, first_seen = null, last_seen = null }) {
    run(`INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(identity) DO UPDATE SET
      source=coalesce(excluded.source, source), company=coalesce(excluded.company, company), title=excluded.title,
      url=coalesce(excluded.url, url), apply_url=coalesce(excluded.apply_url, apply_url),
      first_seen=coalesce(first_seen, excluded.first_seen), last_seen=coalesce(excluded.last_seen, last_seen)`,
    identity, source, company, title, url, apply_url, first_seen, last_seen);
  }

  const findJobByUrl = (url) => get('SELECT * FROM jobs WHERE url=?', url) ?? null;

  /** One application per job; the existing row is returned unchanged except for a missing slug. */
  function ensureApplication({ job_identity = null, slug = null, company = null, role, created_at = stamp() }) {
    const found = (job_identity && get('SELECT * FROM applications WHERE job_identity=?', job_identity))
      || (slug && get('SELECT * FROM applications WHERE slug=?', slug));
    if (found) {
      if (slug && !found.slug && !get('SELECT 1 FROM applications WHERE slug=?', slug)) {
        run('UPDATE applications SET slug=? WHERE id=?', slug, found.id);
      }
      return found.id;
    }
    return Number(run('INSERT INTO applications(job_identity,slug,company,role,created_at) VALUES(?,?,?,?,?)',
      job_identity, slug, company, role, created_at).lastInsertRowid);
  }

  /** Status history is append-only; recording the same event twice is a no-op. */
  function addEvent(applicationId, { status, at = stamp(), note = null, source }) {
    return run('INSERT OR IGNORE INTO application_events(application_id,status,at,note,source) VALUES(?,?,?,?,?)',
      applicationId, status, at, note, source).changes > 0;
  }

  function addVersion(applicationId, { version, resume_path = null, gaps_path = null, engine = null, pdf_path = null, pdf_sha256 = null, created_at = stamp() }) {
    run(`INSERT INTO resume_versions(application_id,version,resume_path,gaps_path,engine,pdf_path,pdf_sha256,created_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(application_id,version) DO UPDATE SET
      resume_path=coalesce(excluded.resume_path, resume_path), gaps_path=coalesce(excluded.gaps_path, gaps_path),
      engine=coalesce(excluded.engine, engine), pdf_path=coalesce(excluded.pdf_path, pdf_path),
      pdf_sha256=coalesce(excluded.pdf_sha256, pdf_sha256)`,
    applicationId, version, resume_path, gaps_path, engine, pdf_path, pdf_sha256, created_at);
    return get('SELECT id FROM resume_versions WHERE application_id=? AND version=?', applicationId, version).id;
  }

  /** Claims the right to submit. Returns false when any attempt for this posting already exists. */
  function reserveSubmission({ key, attempt_id, url = null, application_id = null, resume_version_id = null }) {
    const at = stamp();
    return run(`INSERT OR IGNORE INTO submission_attempts VALUES(?,?,?,?,?,'reserved',?,?)`,
      key, application_id, resume_version_id, url, attempt_id, at, at).changes === 1;
  }

  /** Only the holder of the reservation may finish it, and a submitted attempt is final. */
  function finishSubmission({ key, attempt_id, state }) {
    return run(`UPDATE submission_attempts SET state=?, updated_at=? WHERE key=? AND attempt_id=? AND state!='submitted'`,
      state, stamp(), key, attempt_id).changes === 1;
  }

  const findSubmission = (key) => get('SELECT * FROM submission_attempts WHERE key=?', key) ?? null;

  /** Applications with their newest status and version. */
  function listApplications() {
    return all(`SELECT a.*,
      (SELECT status FROM application_events e WHERE e.application_id=a.id ORDER BY at DESC, e.id DESC LIMIT 1) AS status,
      (SELECT max(version) FROM resume_versions v WHERE v.application_id=a.id) AS version
      FROM applications a ORDER BY a.created_at DESC, a.id DESC`);
  }

  const events = (applicationId) => all('SELECT * FROM application_events WHERE application_id=? ORDER BY at, id', applicationId);

  function counts() {
    return Object.fromEntries(['jobs', 'applications', 'resume_versions', 'application_events', 'submission_attempts']
      .map((table) => [table, get(`SELECT count(*) AS n FROM ${table}`).n]));
  }

  return {
    transaction, upsertJob, findJobByUrl, ensureApplication, addEvent, addVersion, reserveSubmission, finishSubmission,
    findSubmission, listApplications, events, counts, close: () => db.close(),
  };
}

export * from './import.js';
