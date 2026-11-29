import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "import_resumes", Path(__file__).parent.parent / "import_resumes.py"
)
import_resumes = importlib.util.module_from_spec(spec)
spec.loader.exec_module(import_resumes)


def test_reads_pipeline_front_matter(tmp_path):
    gaps = tmp_path / "gaps.md"
    gaps.write_text(
        '---\ncompany: "Acme: Labs"\nrole: "Junior Dev"\nversion: 1\n---\n\n## Gaps\n',
        encoding="utf-8",
    )
    assert import_resumes.parse_gaps(gaps) == ("Acme: Labs", "Junior Dev")
