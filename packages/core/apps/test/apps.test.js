// Operational database and importers, on synthetic stores only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { importAttempts, importJobHub, importResumes, importTelegram, openStudio } from '../index.js';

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
  assert.deepEqual(first, { jobs: 1, applications: 1, resume_versions: 1, application_events: 3, submission_attempts: 1 });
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
