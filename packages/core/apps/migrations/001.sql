-- studio.sqlite3 schema 1. Used by core/apps and by Job Hub's tests. Never edit a shipped migration.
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
