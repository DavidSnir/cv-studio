// The operational database (data/studio.sqlite3): jobs, applications, resume versions, status events and
// submission attempts (docs/improvement-plan.md §3.6). Career facts stay in memory.sqlite3.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');

export function resolveStudioPath(env = process.env) {
  const dir = env.CV_STUDIO_DATA ? path.resolve(env.CV_STUDIO_DATA) : path.join(REPO_ROOT, 'data');
  return path.join(dir, 'studio.sqlite3');
}

// Numbered migrations; PRAGMA user_version holds how many have run. Never edit one that shipped.
// Job Hub (Python) writes the same schema and refuses any other user_version: change both together.
const MIGRATIONS = ['001.sql', '002.sql'].map((name) => fs.readFileSync(path.join(HERE, 'migrations', name), 'utf8'));

/** Apps switch to the studio database only once the migration has created it. */
export const studioExists = (filePath) => Boolean(filePath) && fs.existsSync(filePath);

/** Opens, runs one piece of work and closes: other processes write the same file. */
export function withStudio(filePath, work) {
  const studio = openStudio({ path: filePath });
  try {
    return work(studio);
  } finally {
    studio.close();
  }
}

export function openStudio({ path: filePath = resolveStudioPath(), now = () => new Date(), readOnly = false } = {}) {
  if (!readOnly) fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath, { readOnly });
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > MIGRATIONS.length) throw new Error('The studio database is newer than this version of CV Studio.');
    if (!readOnly) {
      db.exec('PRAGMA journal_mode=WAL');
      for (let n = version; n < MIGRATIONS.length; n += 1) {
        db.exec(`BEGIN IMMEDIATE; ${MIGRATIONS[n]}; PRAGMA user_version=${n + 1}; COMMIT;`);
      }
    }
  } catch (error) {
    db.close();
    throw error;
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
      source=coalesce(excluded.source, source), company=CASE WHEN excluded.company IS NULL OR lower(trim(excluded.company)) IN ('','unknown','unknown company') THEN coalesce(company, excluded.company) ELSE excluded.company END, title=excluded.title,
      url=coalesce(excluded.url, url), apply_url=coalesce(excluded.apply_url, apply_url),
      first_seen=coalesce(first_seen, excluded.first_seen), last_seen=coalesce(excluded.last_seen, last_seen)`,
    identity, source, company, title, url, apply_url, first_seen, last_seen);
  }

  const findJobByUrl = (url) => get('SELECT * FROM jobs WHERE url=?', url) ?? null;

  /** Stand-ins the bot and importers write when the real name is not known yet. */
  const missing = (value) => !value || /^(unknown( company)?|unspecified role|resume)$/i.test(String(value).trim());

  /** One application per job; an existing row only gains a job identity or slug it was missing. */
  function ensureApplication({ job_identity = null, slug = null, company = null, role, created_at = stamp() }) {
    // Telegram sends '' until the agent names a folder. Stored as text it would collide on the unique column.
    slug ||= null;
    const slugged = slug ? get('SELECT * FROM applications WHERE slug=?', slug) : undefined;
    // A shared slug only means the same application when the two do not name different jobs.
    const found = (job_identity && get('SELECT * FROM applications WHERE job_identity=?', job_identity))
      || (slugged && (!job_identity || !slugged.job_identity) ? slugged : undefined);
    if (found) {
      if (slug && !found.slug && !slugged) run('UPDATE applications SET slug=? WHERE id=?', slug, found.id);
      if (job_identity && !found.job_identity) run('UPDATE applications SET job_identity=? WHERE id=?', job_identity, found.id);
      // A real company or role replaces a stand-in, never the other way round.
      if (missing(found.company) && !missing(company)) run('UPDATE applications SET company=? WHERE id=?', company, found.id);
      if (missing(found.role) && !missing(role)) run('UPDATE applications SET role=? WHERE id=?', role, found.id);
      return found.id;
    }
    return Number(run('INSERT INTO applications(job_identity,slug,company,role,created_at) VALUES(?,?,?,?,?)',
      job_identity, slugged ? null : slug, company, role, created_at).lastInsertRowid);
  }

  /** Status history is append-only; recording the same event twice is a no-op. */
  function addEvent(applicationId, { status, at = stamp(), note = null, source }) {
    return run('INSERT OR IGNORE INTO application_events(application_id,status,at,note,source) VALUES(?,?,?,?,?)',
      applicationId, status, at, note, source).changes > 0;
  }

  /** For the user's own tracker entries: repeating one makes it the newest, keeping an earlier note. */
  function replaceEvent(applicationId, { status, at, note = null, source }) {
    const old = get('SELECT id,note FROM application_events WHERE application_id=? AND status=? AND at=? AND source=?',
      applicationId, status, at, source);
    if (old) run('DELETE FROM application_events WHERE id=?', old.id);
    addEvent(applicationId, { status, at, note: note ?? old?.note ?? null, source });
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
      (SELECT status FROM application_events e WHERE e.application_id=a.id ORDER BY e.status='created', at DESC, e.id DESC LIMIT 1) AS status,
      (SELECT max(version) FROM resume_versions v WHERE v.application_id=a.id) AS version
      FROM applications a ORDER BY a.created_at DESC, a.id DESC`);
  }

  const events = (applicationId) => all('SELECT * FROM application_events WHERE application_id=? ORDER BY at, id', applicationId);

  function counts() {
    return Object.fromEntries(['jobs', 'applications', 'resume_versions', 'application_events', 'submission_attempts']
      .map((table) => [table, get(`SELECT count(*) AS n FROM ${table}`).n]));
  }

  return {
    transaction, upsertJob, findJobByUrl, ensureApplication, addEvent, replaceEvent, addVersion, reserveSubmission, finishSubmission,
    findSubmission, listApplications, events, counts, close: () => db.close(),
  };
}

export * from './import.js';
