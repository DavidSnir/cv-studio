// Operational database and importers, on synthetic stores only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { importAttempts, importJobHub, importResumes, importTelegram, openStudio, recordTelegramApplication } from '../index.js';

// Databases must close before the folder is removed (Windows).
const open_ = new Map();

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-apps-'));
  t.after(() => {
    open_.get(dir)?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function open(dir) {
  const studio = openStudio({ path: path.join(dir, 'studio.sqlite3') });
  open_.set(dir, studio);
  return studio;
}

const KEY = 'a'.repeat(64);

function sources(dir) {
  const hub = new DatabaseSync(path.join(dir, 'jobs.sqlite3'));
  hub.exec(`
    CREATE TABLE jobs (identity TEXT, source TEXT, company TEXT, title TEXT, job_url TEXT, apply_url TEXT, first_seen TEXT, last_seen TEXT);
    CREATE TABLE tracked_jobs (identity TEXT, title TEXT, company TEXT, job_url TEXT, apply_url TEXT, created_at TEXT);
    CREATE TABLE tracking_events (id INTEGER PRIMARY KEY, identity TEXT, status TEXT, event_date TEXT, note TEXT, created_at TEXT);
    INSERT INTO jobs VALUES('j1','comeet','Acme','Dev','https://example.com/1',NULL,'2026-01-01','2026-01-02');
    INSERT INTO tracked_jobs VALUES('j1','Dev','Acme',NULL,NULL,'2026-01-03');
    INSERT INTO tracking_events(identity,status,event_date) VALUES('j1','applied','2026-01-04'),('j1','interview','2026-01-09');
  `);
  hub.close();
  const bot = new DatabaseSync(path.join(dir, 'telegram.sqlite3'));
  bot.exec(`
    CREATE TABLE applications (job_identity TEXT, slug TEXT, version INTEGER, title TEXT, company TEXT, job_url TEXT, apply_url TEXT,
      resume_path TEXT, gaps_path TEXT, pdf_path TEXT, pdf_hash TEXT, state TEXT, message TEXT, created_at TEXT, updated_at TEXT);
    INSERT INTO applications VALUES('j1','acme-dev',2,'Dev','Acme','',NULL,'r.md','g.md','p.pdf','h','submitted',NULL,'2026-01-03','2026-01-05');
  `);
  bot.close();
  fs.writeFileSync(path.join(dir, `application-attempt-${KEY}.json`), JSON.stringify({ key: KEY, id: 'x', state: 'unknown', url: 'u' }));
}

test('the three stores merge into one application, and importing twice changes nothing', (t) => {
  const dir = temp(t);
  sources(dir);
  const studio = open(dir);
  const load = () => {
    importJobHub(studio, path.join(dir, 'jobs.sqlite3'));
    importTelegram(studio, path.join(dir, 'telegram.sqlite3'));
    importAttempts(studio, dir);
  };
  load();
  const first = studio.counts();
  load();
  assert.deepEqual(studio.counts(), first);
  assert.deepEqual(first, { jobs: 1, applications: 1, resume_versions: 1, application_events: 4, submission_attempts: 1 });
  const [application] = studio.listApplications();
  assert.equal(application.slug, 'acme-dev');
  assert.equal(application.version, 2);
  assert.equal(application.status, 'interview');
  assert.equal(studio.findSubmission(KEY).state, 'needs_check');
});

test('a posting can be reserved once, and a submitted attempt is final', (t) => {
  const studio = open(temp(t));
  assert.equal(studio.reserveSubmission({ key: KEY, attempt_id: 'one' }), true);
  assert.equal(studio.reserveSubmission({ key: KEY, attempt_id: 'two' }), false);
  assert.equal(studio.finishSubmission({ key: KEY, attempt_id: 'two', state: 'submitted' }), false);
  assert.equal(studio.finishSubmission({ key: KEY, attempt_id: 'one', state: 'submitted' }), true);
  assert.equal(studio.finishSubmission({ key: KEY, attempt_id: 'one', state: 'failed' }), false);
});

test('an unreadable attempt record stops the import', (t) => {
  const dir = temp(t);
  fs.writeFileSync(path.join(dir, `application-attempt-${KEY}.json`), 'not json');
  assert.throws(() => importAttempts(open(dir), dir), /unreadable/);
});

test('resume folders attach to the application with the same slug; incomplete versions are skipped', (t) => {
  const dir = temp(t);
  sources(dir);
  const studio = open(dir);
  importTelegram(studio, path.join(dir, 'telegram.sqlite3'));
  const write = (folder, files) => {
    fs.mkdirSync(path.join(dir, 'resumes', folder), { recursive: true });
    for (const file of files) fs.writeFileSync(path.join(dir, 'resumes', folder, file), '---\nrole: "Dev"\nengine: "m"\n---\n');
  };
  write('acme-dev/v1', ['resume.md', 'gaps.md']);
  write('other-role/v1', ['resume.md']);
  write('solo-job/v3', ['resume.md', 'gaps.md']);
  importResumes(studio, path.join(dir, 'resumes'));
  importResumes(studio, path.join(dir, 'resumes'));
  assert.equal(studio.counts().applications, 2);
  assert.equal(studio.counts().resume_versions, 3);
  assert.equal(studio.listApplications().find((a) => a.slug === 'solo-job').version, 3);
});

test('a folder tracked in Job Hub joins that application instead of making a second one', (t) => {
  const dir = temp(t);
  const studio = open(dir);
  studio.upsertJob({ identity: 'r1', source: 'resume', title: 'Edited title', url: 'resume://agent/resumes/acme-dev' });
  const id = studio.ensureApplication({ job_identity: 'r1', role: 'Edited title' });
  fs.mkdirSync(path.join(dir, 'resumes', 'acme-dev', 'v1'), { recursive: true });
  for (const file of ['resume.md', 'gaps.md']) fs.writeFileSync(path.join(dir, 'resumes', 'acme-dev', 'v1', file), 'x');
  importResumes(studio, path.join(dir, 'resumes'));
  assert.equal(studio.counts().applications, 1);
  assert.equal(studio.listApplications()[0].id, id);
  assert.equal(studio.listApplications()[0].slug, 'acme-dev');
});

test('Telegram rows are recorded once per state change, and a submission counts as applied', (t) => {
  const studio = open(temp(t));
  const row = { job_identity: 'b'.repeat(64), slug: 's', title: 'Dev', company: 'Acme', state: 'drafting', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', version: 1 };
  const id = recordTelegramApplication(studio, row);
  recordTelegramApplication(studio, { ...row, updated_at: '2026-01-02T00:00:00.000Z' });
  assert.equal(studio.events(id).length, 2); // created + drafting
  const done = { ...row, state: 'submitted', updated_at: '2026-01-03T10:00:00.000Z' };
  recordTelegramApplication(studio, done);
  recordTelegramApplication(studio, { ...done, updated_at: '2026-01-04T10:00:00.000Z' });
  assert.deepEqual(studio.events(id).map((e) => e.status).sort(), ['applied', 'created', 'drafting', 'submitted']);
});

test('the same folder name for two different jobs stays two applications', (t) => {
  const studio = open(temp(t));
  studio.upsertJob({ identity: 'one', title: 'Dev' });
  studio.upsertJob({ identity: 'two', title: 'Dev' });
  const first = studio.ensureApplication({ job_identity: 'one', slug: 'acme-dev', role: 'Dev' });
  const second = studio.ensureApplication({ job_identity: 'two', slug: 'acme-dev', role: 'Dev' });
  assert.notEqual(first, second);
  assert.equal(studio.ensureApplication({ slug: 'acme-dev', role: 'Dev' }), first);
});

test('repeated same-day tracker entries import with the last one current', (t) => {
  const dir = temp(t);
  sources(dir);
  const hub = new DatabaseSync(path.join(dir, 'jobs.sqlite3'));
  hub.exec("INSERT INTO tracking_events(identity,status,event_date) VALUES('j1','rejected','2026-02-01'),('j1','interview','2026-02-01'),('j1','rejected','2026-02-01')");
  hub.close();
  const studio = open(dir);
  importJobHub(studio, path.join(dir, 'jobs.sqlite3'));
  assert.equal(studio.listApplications()[0].status, 'rejected');
});

test('a real company replaces the "unknown" a direct draft started with, never the reverse', (t) => {
  const studio = open(temp(t));
  const row = { job_identity: 'c'.repeat(64), slug: '', title: 'resume', company: 'unknown', state: 'drafting', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', version: 1 };
  const id = recordTelegramApplication(studio, row);
  recordTelegramApplication(studio, { ...row, slug: 'abra-dev', title: 'Dev', company: 'Abra' });
  let app = studio.listApplications().find((a) => a.id === id);
  assert.equal(app.company, 'Abra');
  assert.equal(app.role, 'Dev');
  recordTelegramApplication(studio, { ...row, slug: 'abra-dev', title: 'Dev', company: 'unknown' });
  app = studio.listApplications().find((a) => a.id === id);
  assert.equal(app.company, 'Abra');
});

test('several drafts without a folder name yet are all recorded', (t) => {
  const studio = open(temp(t));
  const row = { slug: '', title: 'resume', company: 'unknown', state: 'drafting_failed', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', version: 1 };
  const first = recordTelegramApplication(studio, { ...row, job_identity: 'd'.repeat(64) });
  const second = recordTelegramApplication(studio, { ...row, job_identity: 'e'.repeat(64) });
  assert.notEqual(first, second);
  assert.deepEqual(studio.listApplications().map((a) => a.slug), [null, null]);
});
