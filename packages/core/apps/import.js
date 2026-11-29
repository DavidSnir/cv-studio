// One-time, repeatable import from the three older stores. The sources are only ever read.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function readSource(file, work) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
    const rows = (table) => (tables.has(table) ? db.prepare(`SELECT * FROM ${table}`).all() : []);
    return work(rows);
  } finally {
    db.close();
  }
}

/** Job Hub: saved jobs, tracked jobs and their dated history. */
export function importJobHub(studio, file) {
  readSource(file, (rows) => studio.transaction(() => {
    for (const j of rows('jobs')) {
      studio.upsertJob({
        identity: j.identity, source: j.source, company: j.company, title: j.title ?? 'unspecified role',
        url: j.job_url, apply_url: j.apply_url, first_seen: j.first_seen, last_seen: j.last_seen,
      });
    }
    const events = rows('tracking_events');
    for (const t of rows('tracked_jobs')) {
      // A tracked job keeps its own copy, so it may outlive the saved job.
      studio.upsertJob({ identity: t.identity, company: t.company, title: t.title, url: t.job_url, apply_url: t.apply_url });
      const id = studio.ensureApplication({ job_identity: t.identity, company: t.company, role: t.title, created_at: t.created_at });
      for (const e of events.filter((e) => e.identity === t.identity)) {
        studio.addEvent(id, { status: e.status, at: e.event_date, note: e.note, source: 'tracker' });
      }
    }
  }));
}

/** Telegram: applications with their slug, current version, PDF and state. */
export function importTelegram(studio, file) {
  readSource(file, (rows) => studio.transaction(() => {
    for (const a of rows('applications')) {
      studio.upsertJob({ identity: a.job_identity, company: a.company, title: a.title, url: a.job_url || null, apply_url: a.apply_url });
      const id = studio.ensureApplication({
        job_identity: a.job_identity, slug: a.slug, company: a.company, role: a.title, created_at: a.created_at,
      });
      if (a.resume_path || a.pdf_path) {
        studio.addVersion(id, {
          version: a.version, resume_path: a.resume_path, gaps_path: a.gaps_path, pdf_path: a.pdf_path,
          pdf_sha256: a.pdf_hash, created_at: a.updated_at,
        });
      }
      studio.addEvent(id, { status: a.state, at: a.updated_at, note: a.message, source: 'telegram' });
    }
  }));
}

/**
 * CV Preview attempt files. 'unknown' means the outcome was never confirmed, so it becomes needs_check.
 * An unreadable record throws: silently skipping it could allow a second submission.
 */
export function importAttempts(studio, directory) {
  if (!fs.existsSync(directory)) return;
  const names = fs.readdirSync(directory);
  for (const name of names) {
    const key = /^application-attempt-([a-f0-9]{64})\.json$/.exec(name)?.[1];
    if (!key) continue;
    let record;
    try { record = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')); } catch { record = null; }
    if (record?.key !== key || typeof record.id !== 'string' || !['unknown', 'submitted'].includes(record.state)) {
      throw new Error(`Attempt record ${name} is unreadable; resolve it before importing.`);
    }
    studio.reserveSubmission({ key, attempt_id: record.id, url: record.url ?? null });
    studio.finishSubmission({ key, attempt_id: record.id, state: record.state === 'submitted' ? 'submitted' : 'needs_check' });
  }
}
