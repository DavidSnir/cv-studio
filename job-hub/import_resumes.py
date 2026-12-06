"""Import agent/resumes/* into the Job Hub database as trackable opportunities.

Run from any directory with Job Hub's environment, for example from job-hub/:
    .venv\\Scripts\\python import_resumes.py    (Windows)
    .venv/bin/python import_resumes.py         (macOS/Linux)

The database path defaults to job-hub/data/jobs.sqlite3. The JOBHUB_DATABASE environment
variable overrides it (a relative value also starts at job-hub/); .env is not read.
Resume folders already imported are updated silently; no duplicates are created.
"""

import sys
from dataclasses import replace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent / "src"))

from job_hub.config import Settings
from job_hub.database import Database, job_identity
from job_hub.resumes import folder_job, folders, parse_gaps  # noqa: F401


def database_path() -> Path:
    """The database CV Preview reads: relative paths start at job-hub/, not the caller's folder."""
    return Path(__file__).resolve().parent / Settings.from_env().database


def main():
    sys.stdout.reconfigure(encoding="utf-8")  # Windows consoles default to cp1252
    resumes_root = Path(__file__).parent.parent / "agent" / "resumes"
    if not resumes_root.exists():
        sys.exit(f"Resumes directory not found: {resumes_root}")

    db = Database(database_path())
    added = updated = 0

    for folder in folders(resumes_root):
        job = folder_job(folder)
        company, role = job.company, job.title
        # Keep a title and company the user edited in CV Preview; re-import must not overwrite it.
        existing = db.connection.execute(
            "SELECT title,company FROM jobs WHERE identity=?", (job_identity(job),)
        ).fetchone()
        if existing and existing["title"]:
            role = existing["title"]
            job = replace(job, title=role)
            if existing["company"]:
                company = existing["company"]
                job = replace(job, company=company)
        _, is_new = db.save_job(job)
        label = "added" if is_new else "updated"
        print(f"[{label}] {company or '(unknown company)'} — {role}")
        if is_new:
            added += 1
        else:
            updated += 1

    db.close()
    print(f"\n{added} added, {updated} already existed.")


if __name__ == "__main__":
    main()
