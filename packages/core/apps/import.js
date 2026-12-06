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
    const events = rows('tracking_events').sort((a, b) => a.id - b.id);
    for (const t of rows('tracked_jobs')) {
      // A tracked job keeps its own copy, so it may outlive the saved job.
      studio.upsertJob({ identity: t.identity, company: t.company, title: t.title, url: t.job_url, apply_url: t.apply_url });
      const id = studio.ensureApplication({ job_identity: t.identity, company: t.company, role: t.title, created_at: t.created_at });
      for (const e of events.filter((e) => e.identity === t.identity)) {
        studio.replaceEvent(id, { status: e.status, at: e.event_date, note: e.note, source: 'tracker' });
      }
    }
  }));
}

/**
 * Records one row of Telegram's applications table. Safe to repeat: an event is added only when the
 * state differs from the last one Telegram recorded. A confirmed submission also counts as applied.
 */
export function recordTelegramApplication(studio, a) {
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
  // Only on a change of state, so an event the user removed from the tracker is not added back.
  const events = studio.events(id);
  if (events.filter((e) => e.source === 'telegram' && e.status !== 'applied').at(-1)?.status !== a.state) {
    studio.addEvent(id, { status: a.state, at: a.updated_at, note: a.message, source: 'telegram' });
    if (a.state === 'submitted' && !events.some((e) => e.status === 'applied')) {
      studio.addEvent(id, { status: 'applied', at: a.updated_at.slice(0, 10), note: 'Submitted from Telegram', source: 'telegram' });
    }
  }
  return id;
}

/** Telegram: applications with their slug, current version, PDF and state. */
export function importTelegram(studio, file) {
  readSource(file, (rows) => studio.transaction(() => {
    for (const a of rows('applications')) recordTelegramApplication(studio, a);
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

const titleCase = (slug) => slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

// company and role from the pipeline's front matter; older reports have none.
export function frontMatter(file) {
  const values = {};
  if (!fs.existsSync(file)) return values;
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  for (const line of /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1].split('\n') ?? []) {
    const at = line.indexOf(': ');
    try { values[line.slice(0, at)] = JSON.parse(line.slice(at + 2)); } catch { /* not a JSON value */ }
  }
  return values;
}

/** Version folders under agent/resumes. Only complete versions (both files) are recorded. */
export function importResumes(studio, root) {
  if (!fs.existsSync(root)) return;
  const folders = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  studio.transaction(() => {
    for (const slug of folders(root)) {
      const versions = folders(path.join(root, slug))
        .map((name) => ({ n: Number(/^v(\d+)$/.exec(name)?.[1]), dir: path.join(root, slug, name) }))
        .filter(({ n, dir }) => n && fs.existsSync(path.join(dir, 'resume.md')) && fs.existsSync(path.join(dir, 'gaps.md')))
        .sort((a, b) => a.n - b.n);
      if (!versions.length) continue;
      const latest = frontMatter(path.join(versions.at(-1).dir, 'gaps.md'));
      const created = (dir) => fs.statSync(path.join(dir, 'resume.md')).mtime.toISOString();
      // Job Hub's importer records each folder as a job under this URL, with the title the user may have edited.
      const job = studio.findJobByUrl(`resume://agent/resumes/${slug}`);
      const id = studio.ensureApplication({
        job_identity: job?.identity ?? null, slug, company: job?.company ?? latest.company ?? null,
        role: job?.title ?? latest.role ?? titleCase(slug), created_at: created(versions[0].dir),
      });
      for (const { n, dir } of versions) {
        studio.addVersion(id, {
          version: n, resume_path: path.join(dir, 'resume.md'), gaps_path: path.join(dir, 'gaps.md'),
          engine: frontMatter(path.join(dir, 'gaps.md')).engine ?? null, created_at: created(dir),
        });
      }
    }
  });
}
