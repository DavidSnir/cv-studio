"""agent/resumes/<slug> folders as saved Job Hub rows (source "resume")."""

import json
import re
from pathlib import Path

from job_hub.database import job_identity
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


def folder_job(folder: Path) -> Job:
    company, role = None, None
    for version_dir in version_dirs(folder):
        company, role = parse_gaps(version_dir / "gaps.md")
        if company or role:
            break
    return Job(
        source="resume",
        title=role or slug_to_title(folder.name),
        company=company,
        job_url=f"resume://agent/resumes/{folder.name}",
        status="active",
    )


def folders(root: Path) -> list[Path]:
    if not root.is_dir():
        return []
    return sorted(f for f in root.iterdir() if f.is_dir() and not f.name.startswith("."))


def add_missing(database, root: Path) -> int:
    """Save folders that have no row yet. Existing rows, with any user edits, are left alone."""
    added = 0
    for folder in folders(root):
        job = folder_job(folder)
        known = database.connection.execute(
            "SELECT 1 FROM jobs WHERE identity=?", (job_identity(job),)
        ).fetchone()
        if not known:
            database.save_job(job)
            added += 1
    return added
