import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "import_resumes", Path(__file__).parent.parent / "import_resumes.py"
)
import_resumes = importlib.util.module_from_spec(spec)
spec.loader.exec_module(import_resumes)


def test_database_path_ignores_the_current_directory(tmp_path, monkeypatch):
    job_hub = Path(__file__).resolve().parent.parent
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("JOBHUB_DATABASE", raising=False)
    assert import_resumes.database_path() == job_hub / "data" / "jobs.sqlite3"

    monkeypatch.setenv("JOBHUB_DATABASE", "data/other.sqlite3")
    assert import_resumes.database_path() == job_hub / "data" / "other.sqlite3"

    monkeypatch.setenv("JOBHUB_DATABASE", str(tmp_path / "elsewhere.sqlite3"))
    assert import_resumes.database_path() == tmp_path / "elsewhere.sqlite3"


def test_reads_pipeline_front_matter(tmp_path):
    gaps = tmp_path / "gaps.md"
    gaps.write_text(
        '---\ncompany: "Acme: Labs"\nrole: "Junior Dev"\nversion: 1\n---\n\n## Gaps\n',
        encoding="utf-8",
    )
    assert import_resumes.parse_gaps(gaps) == ("Acme: Labs", "Junior Dev")
