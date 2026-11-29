"""Import agent/resumes/* into the Job Hub database as trackable opportunities.

Run from the job-hub/ directory:
    .venv\\Scripts\\python import_resumes.py    (Windows)
    .venv/bin/python import_resumes.py         (macOS/Linux)

The database path defaults to data/jobs.sqlite3 (JOBHUB_DATABASE overrides it).
Resume folders already imported are updated silently; no duplicates are created.
"""

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent / "src"))

from job_hub.config import Settings
from job_hub.database import Database, job_identity
from job_hub.models import Job


def version_dirs(folder: Path) -> list[Path]:
    """Return version directories newest-first."""
    return sorted(
        (d for d in folder.iterdir() if d.is_dir() and re.fullmatch(r"v\d+", d.name)),
        key=lambda d: int(d.name[1:]),
        reverse=True,
    )


def parse_gaps(gaps_path: Path) -> tuple[str | None, str | None]:
    try:
        text = gaps_path.read_text(encoding="utf-8")
    except OSError:
        return None, None

    # Pipeline output has front matter with JSON-quoted values; older reports are free-form.
    front = re.match(r"---\n(.*?)\n---\n", text, re.DOTALL)
    if front:
        values = {}
        for line in front.group(1).splitlines():
            key, _, raw = line.partition(": ")
            if key in ("company", "role"):
                try:
                    values[key] = json.loads(raw)
                except ValueError:
                    pass
        return values.get("company"), values.get("role")

    # Combined "Company / role: X — Y[,;...]" format
    m = re.search(
        r"\*\*Company\s*/\s*role:\*\*\s*([^—–\n]+?)\s*[—–]\s*([^;,\n]+?)(?:[;,]|\s*$)",
        text, re.MULTILINE,
    )
    if m:
        return m.group(1).strip(), m.group(2).strip().rstrip(".")

    company = role = None

    # "Company:" or "Company label:"
    m = re.search(r"\*\*Company(?:\s+label)?:\*\*\s*([^;,\n]+?)(?:[;,]|\s*$)", text, re.MULTILINE)
    if m:
        raw = m.group(1).strip()
        if len(raw) <= 60 and not re.match(r"not |unknown", raw, re.IGNORECASE):
            company = raw

    # "Role:" — stop at semicolons too
    m = re.search(r"\*\*Role:\*\*\s*([^;,\n]+?)(?:[;,]|\s*$)", text, re.MULTILINE)
    if m:
        role = m.group(1).strip().rstrip(".")

    # Ex-Co style: "Target/version: Junior DevOps Engineer, Israeli applications; v1…"
    if not role:
        m = re.search(r"\*\*Target/version:\*\*\s*([^;,\n]+?)(?:[;,]|\s*$)", text, re.MULTILINE)
        if m:
            role = m.group(1).strip().rstrip(".")

    return company, role


def slug_to_title(slug: str) -> str:
    return " ".join(word.capitalize() for word in slug.split("-"))


def main():
    resumes_root = Path(__file__).parent.parent / "agent" / "resumes"
    if not resumes_root.exists():
        sys.exit(f"Resumes directory not found: {resumes_root}")

    settings = Settings()
    db = Database(settings.database)
    added = updated = 0

    for folder in sorted(resumes_root.iterdir()):
        if not folder.is_dir():
            continue
        company, role = None, None
        for version_dir in version_dirs(folder):
            company, role = parse_gaps(version_dir / "gaps.md")
            if company or role:
                break
        if not role:
            role = slug_to_title(folder.name)
        job = Job(
            source="resume",
            title=role,
            company=company,
            job_url=f"resume://agent/resumes/{folder.name}",
            status="active",
        )
        # Keep a title and company the user edited in CV Preview; re-import must not overwrite it.
        existing = db.connection.execute(
            "SELECT title,company FROM jobs WHERE identity=?", (job_identity(job),)
        ).fetchone()
        if existing and existing["title"]:
            job.title = role = existing["title"]
            if existing["company"]:
                job.company = company = existing["company"]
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
