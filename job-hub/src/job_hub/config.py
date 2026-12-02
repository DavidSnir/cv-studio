import json
import os
from dataclasses import dataclass, field
from pathlib import Path

from job_hub.models import DiscoveryError


@dataclass(frozen=True)
class Settings:
    api_key: str = field(default="", repr=False)
    database: Path = Path("data/jobs.sqlite3")
    studio: Path | None = None
    resumes: Path = Path("../agent/resumes")
    country: str = "il"
    language: str = "en"
    search_interval: float = 1
    fetch_interval: float = 1
    query_templates: tuple[str, ...] | None = None

    @classmethod
    def from_env(cls):
        try:
            templates = (
                json.loads(os.environ["JOBHUB_QUERY_TEMPLATES"])
                if os.environ.get("JOBHUB_QUERY_TEMPLATES")
                else None
            )
            if templates is not None and (
                not isinstance(templates, list)
                or not templates
                or not all(isinstance(item, str) for item in templates)
                or len(templates) > 20
            ):
                raise ValueError
            search_interval = float(os.getenv("SERPER_REQUEST_INTERVAL", "1"))
            fetch_interval = float(os.getenv("JOBHUB_FETCH_INTERVAL", "1"))
            if not 0.1 <= search_interval <= 60 or not 0.1 <= fetch_interval <= 60:
                raise ValueError
            return cls(
                api_key=os.getenv("SERPER_API_KEY", "").strip(),
                database=Path(os.getenv("JOBHUB_DATABASE", "data/jobs.sqlite3")),
                studio=Path(os.environ["JOBHUB_STUDIO"])
                if os.environ.get("JOBHUB_STUDIO")
                else None,
                resumes=Path(os.getenv("JOBHUB_RESUMES", "../agent/resumes")),
                country=os.getenv("SERPER_COUNTRY", "il"),
                language=os.getenv("SERPER_LANGUAGE", "en"),
                search_interval=search_interval,
                fetch_interval=fetch_interval,
                query_templates=tuple(templates) if templates else None,
            )
        except (ValueError, TypeError):
            raise DiscoveryError("invalid_environment_configuration") from None
