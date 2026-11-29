import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { recordTelegramApplication, studioExists, withStudio } from '../../packages/core/apps/index.js';

const applicationColumns = new Set([
  'slug', 'version', 'session_id', 'title', 'company', 'job_url', 'apply_url',
  'resume_path', 'gaps_path', 'pdf_path', 'pdf_hash', 'approved_at', 'state',
  'message', 'application_session_id',
]);

function nowIso() {
  return new Date().toISOString();
}

function requireIdentity(identity) {
  if (typeof identity !== 'string' || !/^[a-f0-9]{64}$/.test(identity)) throw new Error('Invalid job identity.');
  return identity;
}

export function openStore(path, { studioPath = null, logger = console } = {}) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS delivered_jobs (
      identity TEXT PRIMARY KEY,
      digest_run_id INTEGER,
      delivered_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS digest_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trigger TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL,
      new_jobs INTEGER NOT NULL DEFAULT 0,
      delivered INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT,
      error TEXT
    );
    CREATE TABLE IF NOT EXISTS pending_deliveries (
      identity TEXT PRIMARY KEY,
      queued_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_identity TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL,
      version INTEGER NOT NULL,
      session_id TEXT,
      title TEXT NOT NULL,
      company TEXT NOT NULL,
      job_url TEXT NOT NULL,
      apply_url TEXT,
      resume_path TEXT,
      gaps_path TEXT,
      pdf_path TEXT,
      pdf_hash TEXT,
      approved_at TEXT,
      state TEXT NOT NULL,
      message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_turns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL REFERENCES applications(id),
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      state TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      last_message_id TEXT,
      note TEXT
    );
    CREATE TABLE IF NOT EXISTS callback_tokens (
      token TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(kind, ref)
    );
  `);
  if (!db.prepare('PRAGMA table_info(applications)').all().some((column) => column.name === 'application_session_id')) {
    db.exec('ALTER TABLE applications ADD COLUMN application_session_id TEXT');
  }

  const setting = db.prepare('SELECT value FROM settings WHERE key = ?');
  const putSetting = db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const deleteSetting = db.prepare('DELETE FROM settings WHERE key = ?');
  const delivered = db.prepare('SELECT 1 FROM delivered_jobs WHERE identity = ?');
  const insertDelivered = db.prepare('INSERT OR IGNORE INTO delivered_jobs(identity,digest_run_id,delivered_at) VALUES(?,?,?)');
  const applicationForJob = db.prepare('SELECT * FROM applications WHERE job_identity = ?');
  const applicationById = db.prepare('SELECT * FROM applications WHERE id = ?');
  const insertApplication = db.prepare(`INSERT INTO applications
    (job_identity,slug,version,session_id,title,company,job_url,apply_url,resume_path,gaps_path,
     pdf_path,pdf_hash,approved_at,state,message,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const turnById = db.prepare('SELECT * FROM agent_turns WHERE id = ?');
  const insertTurn = db.prepare(`INSERT INTO agent_turns
    (application_id,session_id,kind,state,started_at,last_message_id,note) VALUES (?,?,?,?,?,?,?)`);
  const tokenLookup = db.prepare('SELECT kind,ref FROM callback_tokens WHERE token = ?');
  const tokenByReference = db.prepare('SELECT token FROM callback_tokens WHERE kind = ? AND ref = ?');
  const insertToken = db.prepare('INSERT INTO callback_tokens(token,kind,ref,created_at) VALUES (?,?,?,?)');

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

  // Applications are copied to studio.sqlite3 so the tracker shows them. The bot's own table drives its
  // flows, so a failed copy is reported and never stops one. recover() repairs a gap at the next start.
  function share(rows) {
    if (!rows.length || !studioExists(studioPath)) return;
    try {
      withStudio(studioPath, (studio) => studio.transaction(() => {
        for (const row of rows) recordTelegramApplication(studio, row);
      }));
    } catch (error) {
      logger.warn?.(`The application database was not updated: ${error.message}`);
    }
  }
  const shared = (row) => {
    if (row) share([row]);
    return row;
  };

  return {
    close() { db.close(); },

    getSetting(key) {
      const row = setting.get(key);
      return row ? row.value : null;
    },
    setSetting(key, value) {
      putSetting.run(key, String(value));
    },
    clearSetting(key) { deleteSetting.run(key); },

    startDigestRun(trigger, startedAt = nowIso()) {
      const result = db.prepare('INSERT INTO digest_runs(trigger,started_at,status) VALUES (?,?,?)').run(trigger, startedAt, 'running');
      return Number(result.lastInsertRowid);
    },
    finishDigestRun(id, { status, newJobs = 0, delivered: deliveredCount = 0, summary = null, error = null, finishedAt = nowIso() }) {
      db.prepare(`UPDATE digest_runs SET finished_at=?,status=?,new_jobs=?,delivered=?,summary_json=?,error=?
        WHERE id=?`).run(finishedAt, status, newJobs, deliveredCount, summary ? JSON.stringify(summary) : null, error, id);
    },
    digestRun(id) {
      return db.prepare('SELECT * FROM digest_runs WHERE id = ?').get(id) || null;
    },
    lastDigestRun() {
      return db.prepare('SELECT * FROM digest_runs ORDER BY id DESC LIMIT 1').get() || null;
    },
    lastDigestStartedAt() {
      const row = db.prepare('SELECT max(started_at) AS started FROM digest_runs').get();
      return row?.started || null;
    },
    isDelivered(identity) {
      return !!delivered.get(requireIdentity(identity));
    },
    filterUndelivered(jobs) {
      return jobs.filter((job) => !delivered.get(requireIdentity(job.identity)));
    },
    enqueueDeliveries(jobs, queuedAt = nowIso()) {
      return transaction(() => {
        const insert = db.prepare('INSERT OR IGNORE INTO pending_deliveries(identity,queued_at) VALUES(?,?)');
        for (const job of jobs) {
          const identity = requireIdentity(job.identity);
          if (!delivered.get(identity)) insert.run(identity, queuedAt);
        }
      });
    },
    pendingDeliveries() {
      return db.prepare('SELECT identity FROM pending_deliveries ORDER BY queued_at, rowid').all();
    },
    removePendingDelivery(identity) {
      db.prepare('DELETE FROM pending_deliveries WHERE identity=?').run(requireIdentity(identity));
    },
    markDelivered(identities, digestRunId, deliveredAt = nowIso()) {
      const unique = [...new Set(identities.map(requireIdentity))];
      if (!unique.length) return 0;
      return transaction(() => {
        let count = 0;
        for (const identity of unique) {
          count += insertDelivered.run(identity, digestRunId, deliveredAt).changes;
          db.prepare('DELETE FROM pending_deliveries WHERE identity=?').run(identity);
        }
        return count;
      });
    },

    applicationForJob(identity) {
      return applicationForJob.get(requireIdentity(identity)) || null;
    },
    application(id) {
      if (!Number.isInteger(Number(id)) || Number(id) < 1) return null;
      return applicationById.get(Number(id)) || null;
    },
    createApplication({ jobIdentity, slug, version, title, company, jobUrl, applyUrl = null, sessionId = null, state = 'drafting' }) {
      const stamp = nowIso();
      insertApplication.run(requireIdentity(jobIdentity), slug, version, sessionId, title, company, jobUrl,
        applyUrl, null, null, null, null, null, state, null, stamp, stamp);
      return shared(applicationForJob.get(jobIdentity));
    },
    updateApplication(id, patch, updatedAt = nowIso()) {
      const entries = Object.entries(patch).filter(([key]) => applicationColumns.has(key));
      if (!entries.length) return applicationById.get(Number(id)) || null;
      const assignments = entries.map(([key]) => `${key}=?`).join(',');
      db.prepare(`UPDATE applications SET ${assignments},updated_at=? WHERE id=?`)
        .run(...entries.map(([, value]) => value), updatedAt, Number(id));
      return shared(applicationById.get(Number(id)) || null);
    },
    applicationSlugs() {
      return db.prepare('SELECT slug,job_identity FROM applications').all();
    },
    applications() {
      return db.prepare('SELECT * FROM applications ORDER BY id DESC').all();
    },
    unfinishedApplications() {
      return db.prepare("SELECT * FROM applications WHERE state NOT IN ('submitted','manual','cancelled') ORDER BY id DESC").all();
    },

    startTurn({ applicationId, sessionId, kind, startedAt = nowIso() }) {
      const result = insertTurn.run(Number(applicationId), sessionId, kind, 'running', startedAt, null, null);
      return turnById.get(Number(result.lastInsertRowid));
    },
    finishTurn(id, { state, finishedAt = nowIso(), lastMessageId = null, note = null }) {
      db.prepare('UPDATE agent_turns SET state=?,finished_at=?,last_message_id=?,note=? WHERE id=?')
        .run(state, finishedAt, lastMessageId, note, Number(id));
      return turnById.get(Number(id)) || null;
    },
    turn(id) {
      return turnById.get(Number(id)) || null;
    },
    activeTurn() {
      return db.prepare("SELECT * FROM agent_turns WHERE state='running' ORDER BY id DESC LIMIT 1").get() || null;
    },
    activeTurnForApplication(applicationId) {
      return db.prepare("SELECT * FROM agent_turns WHERE application_id=? AND state='running' ORDER BY id DESC LIMIT 1")
        .get(Number(applicationId)) || null;
    },
    recentTurns(applicationId, limit = 5) {
      return db.prepare('SELECT * FROM agent_turns WHERE application_id=? ORDER BY id DESC LIMIT ?')
        .all(Number(applicationId), Number(limit));
    },

    tokenFor(kind, ref) {
      const existing = tokenByReference.get(kind, ref);
      if (existing) return existing.token;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const token = randomBytes(8).toString('hex');
        try {
          insertToken.run(token, kind, ref, nowIso());
          return token;
        } catch (error) {
          if (!String(error.message).includes('UNIQUE')) throw error;
        }
      }
      throw new Error('Could not allocate a callback token.');
    },
    resolveToken(token) {
      if (typeof token !== 'string' || !/^[a-f0-9]{16}$/.test(token)) return null;
      return tokenLookup.get(token) || null;
    },
    consumeToken(token, kind) {
      if (typeof token !== 'string' || !/^[a-f0-9]{16}$/.test(token)) return null;
      return transaction(() => {
        const record = tokenLookup.get(token);
        if (!record || record.kind !== kind) return null;
        db.prepare('DELETE FROM callback_tokens WHERE token=?').run(token);
        return record;
      });
    },

    recover(now = nowIso()) {
      const report = { digests: 0, turns: 0, applications: 0 };
      report.digests = db.prepare("UPDATE digest_runs SET status='failed',finished_at=?,error=? WHERE status='running'")
        .run(now, 'The bot stopped before this run finished.').changes;
      report.turns = db.prepare("UPDATE agent_turns SET state='interrupted',finished_at=?,note=? WHERE state='running'")
        .run(now, 'The bot stopped before this agent turn finished.').changes;
      report.applications = db.prepare(`UPDATE applications SET state='needs_check',message=?,updated_at=?
        WHERE state='applying'`).run('The bot stopped during application submission. Verify the attempt with the employer; do not resubmit.', now).changes;
      // A change request the bot is still waiting for survives; approvals never do.
      let waiting = 0;
      try { waiting = JSON.parse(setting.get('flow:pendingRevision')?.value ?? 'null')?.value?.appId ?? 0; } catch {}
      report.applications += db.prepare(`UPDATE applications SET state='pdf_ready',message=?,updated_at=?
        WHERE state IN ('approved','awaiting_profile','revision_requested') AND NOT (state='revision_requested' AND id=?)`)
        .run('The bot restarted before submission. Approve the PDF again to apply.', now, waiting).changes;
      report.applications += db.prepare(`UPDATE applications SET state='drafting_failed',message=?,updated_at=?
        WHERE state='drafting'`).run('The bot restarted before this draft finished. Use Draft a Resume for a new version.', now).changes;
      share(db.prepare('SELECT * FROM applications').all());
      return report;
    },
  };
}
