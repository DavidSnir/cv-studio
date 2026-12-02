import subprocess
import sys

from job_hub.config import Settings
from job_hub.preview import dispatch


def test_applications_adds_new_folders_once_and_keeps_user_edits(tmp_path):
    (tmp_path / "resumes" / "sample-co" / "v1").mkdir(parents=True)
    settings = Settings(database=tmp_path / "jobs.sqlite3", resumes=tmp_path / "resumes")

    [job] = dispatch("applications", {}, settings)["jobs"]
    assert job["title"] == "Sample Co"
    assert job["job_url"] == "resume://agent/resumes/sample-co"
    dispatch("rename", {"identity": job["identity"], "title": "Mine", "company": "Co"}, settings)
    dispatch(
        "track",
        {"identity": job["identity"], "status": "applied", "event_date": "2026-01-05"},
        settings,
    )

    result = dispatch("applications", {}, settings)
    assert [row["title"] for row in result["jobs"]] == ["Mine"]
    assert [item["status"] for item in result["items"]] == ["applied"]


def test_applications_without_folders_creates_no_database(tmp_path):
    settings = Settings(database=tmp_path / "jobs.sqlite3", resumes=tmp_path / "absent")
    assert dispatch("applications", {}, settings) == {"jobs": [], "items": []}
    assert not settings.database.exists()


def test_only_a_search_loads_the_web_stack():
    code = "import sys, job_hub.preview; print({'httpx', 'bs4'} & set(sys.modules))"
    command = [sys.executable, "-c", code]
    output = subprocess.run(command, capture_output=True, text=True, check=True)
    assert output.stdout.strip() == "set()"
