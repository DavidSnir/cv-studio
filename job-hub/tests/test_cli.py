import csv
import io
import json

import pytest

from job_hub.config import Settings
from job_hub.main import emit, main, serialize
from job_hub.models import Job


def test_help_needs_no_key_and_excludes_legacy_application_commands(capsys):
    with pytest.raises(SystemExit) as status:
        main(["--help"])
    assert status.value.code == 0
    output = capsys.readouterr().out
    assert "inspect-url" in output and "search" in output
    assert "apply" not in output and "profile" not in output


def test_missing_key_fails_before_creating_database(tmp_path, capsys):
    path = tmp_path / "missing.sqlite3"
    with pytest.raises(SystemExit) as status:
        main(["--database", str(path), "search", "Junior DevOps"])
    assert status.value.code == 1 and not path.exists()
    assert "serper_key_missing" in capsys.readouterr().err


def test_jobs_and_exports_work_offline_with_unicode(database, capsys, tmp_path):
    database.save_job(Job("comeet", "DevOps שלום", "https://www.comeet.com/jobs/A/AA.123/BB.456"))
    path = str(database.connection.execute("PRAGMA database_list").fetchone()[2])
    with pytest.raises(SystemExit) as status:
        main(["--database", path, "jobs", "--query", "שלום"])
    assert status.value.code == 0
    assert json.loads(capsys.readouterr().out)[0]["title"] == "DevOps שלום"
    output = tmp_path / "jobs.csv"
    with pytest.raises(SystemExit) as status:
        main(["--database", path, "export", "--format", "csv", "--output", str(output)])
    assert status.value.code == 0
    assert (
        list(csv.DictReader(io.StringIO(output.read_text(encoding="utf-8"))))[0]["title"]
        == "DevOps שלום"
    )


def test_exports_never_overwrite_existing_files(tmp_path):
    target = tmp_path / "existing.json"
    target.write_text("user-owned")
    with pytest.raises(FileExistsError):
        emit([], target)
    assert target.read_text() == "user-owned"


def test_csv_neutralizes_spreadsheet_formulas_but_json_preserves_original_text():
    rows = [{"title": "=dangerous()", "description": " @formula", "requirements": "Normal text"}]
    exported = list(csv.DictReader(io.StringIO(serialize(rows, "csv"))))[0]
    assert exported["title"].startswith("'") and exported["description"].startswith("'")
    assert json.loads(serialize(rows))[0]["title"] == "=dangerous()"


def test_settings_do_not_include_the_key_in_repr(monkeypatch):
    monkeypatch.setenv("SERPER_API_KEY", "secret-value")
    assert "secret-value" not in repr(Settings.from_env())


def test_invalid_limits_fail_before_network(capsys):
    with pytest.raises(SystemExit) as status:
        main(["search", "Junior DevOps", "--max-requests", "0"])
    assert status.value.code == 2
