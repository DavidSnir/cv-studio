"""Fixed JSON-over-stdio interface for CV Preview; no CLI execution or candidate-file access."""

import json
import re
import sqlite3
import sys
from contextlib import closing
from datetime import date

from job_hub.boards import (
    DEFAULT_RESULTS,
    FUNNEL_STAGES,
    MAX_HOURS,
    MAX_RESULTS,
    SITES,
    funnel,
    search_boards,
)
from job_hub.config import Settings
from job_hub.database import TRACK_STATUSES, Database
from job_hub.models import DiscoveryError
from job_hub.resumes import add_missing, folders


class PreviewError(Exception):
    def __init__(self, status, code, message):
        self.status, self.code, self.message = status, code, message
        super().__init__(message)


# Sources CV Preview may list, open and remove: searched jobs and imported resume folders.
PREVIEW_SOURCES = ("comeet", *SITES, "resume")


def validate(operation, payload):
    allowed = {
        "status": set(),
        "progress": set(),
        "funnel": {"source", "hours"},
        "applications": set(),
        "saved": {"query", "company", "location", "seniority", "sort", "page", "source"},
        "detail": {"identity"},
        "remove": {"identity", "removal_approved"},
        "tracker": set(),
        "rename": {"identity", "title", "company"},
        "track": {"identity", "status", "event_date", "note"},
        "untrack": {"identity", "event_id"},
        "search": {"keywords", "country", "pages", "max_requests", "search_approved"},
        "boards": {"keywords", "location", "sites", "results", "hours", "search_approved"},
    }
    if (
        not isinstance(operation, str)
        or operation not in allowed
        or not isinstance(payload, dict)
        or payload.keys() - allowed[operation]
    ):
        raise PreviewError(400, "invalid_request", "Unsupported job-search operation or option.")
    for name in ("query", "company", "location", "keywords"):
        if name in payload and (not isinstance(payload[name], str) or len(payload[name]) > 500):
            raise PreviewError(400, "invalid_input", "Use text fields of at most 500 characters.")
    if operation in {"detail", "remove", "rename", "track", "untrack"} and not re.fullmatch(
        r"[a-f0-9]{64}", str(payload.get("identity", ""))
    ):
        raise PreviewError(400, "invalid_identity", "Select a saved job from the list.")
    if operation == "track":
        if payload.get("status") not in TRACK_STATUSES:
            raise PreviewError(400, "invalid_status", "Choose an available tracking status.")
        event_date = payload.get("event_date")
        try:
            if not isinstance(event_date, str) or not re.fullmatch(r"\d{4}-\d\d-\d\d", event_date):
                raise ValueError
            date.fromisoformat(event_date)
        except ValueError:
            raise PreviewError(400, "invalid_date", "Use a valid date (YYYY-MM-DD).") from None
        note = payload.get("note", "")
        if not isinstance(note, str) or len(note) > 500:
            raise PreviewError(400, "invalid_input", "Use a note of at most 500 characters.")
    if operation == "rename":
        title = payload.get("title")
        if not isinstance(title, str) or not title.strip() or len(title.strip()) > 200:
            raise PreviewError(400, "invalid_title", "Use a job title of 1–200 characters.")
        company = payload.get("company", "")
        if not isinstance(company, str) or len(company.strip()) > 200:
            message = "Use a company name of up to 200 characters."
            raise PreviewError(400, "invalid_company", message)
    if (
        operation == "untrack"
        and "event_id" in payload
        and (type(payload["event_id"]) is not int or payload["event_id"] < 1)
    ):
        raise PreviewError(400, "invalid_event", "Select a tracker entry.")
    if operation == "remove" and payload.get("removal_approved") is not True:
        raise PreviewError(400, "approval_required", "Confirm removal of this saved opportunity.")
    if operation == "saved":
        sort, seniority = payload.get("sort", "last_seen"), payload.get("seniority", "")
        source = payload.get("source", "")
        if (
            not isinstance(sort, str)
            or sort not in {"first_seen", "last_seen"}
            or not isinstance(seniority, str)
            or seniority not in {"", "Junior", "Mid", "Senior"}
            or source not in {"", *PREVIEW_SOURCES}
        ):
            raise PreviewError(400, "invalid_filter", "Choose an available filter or sort order.")
        if type(payload.get("page", 1)) is not int or not 1 <= payload.get("page", 1) <= 100_000:
            raise PreviewError(400, "invalid_page", "Choose a valid saved-results page.")
    if operation == "funnel":
        if "source" in payload and payload["source"] not in SITES:
            raise PreviewError(400, "invalid_sites", "Choose Indeed or LinkedIn.")
        hours = payload.get("hours", 24)
        if type(hours) is not int or not 0 <= hours <= MAX_HOURS:
            raise PreviewError(400, "invalid_hours", f"Choose 0–{MAX_HOURS} hours.")
    if operation == "boards":
        if payload.get("search_approved") is not True:
            raise PreviewError(400, "approval_required", "Approve this public search first.")
        if not payload.get("keywords", "").strip():
            raise PreviewError(400, "keywords_required", "Enter job keywords.")
        sites = payload.get("sites")
        if (
            not isinstance(sites, list)
            or not sites
            or not all(isinstance(site, str) and site in SITES for site in sites)
            or len(set(sites)) != len(sites)
        ):
            raise PreviewError(400, "invalid_sites", "Choose Indeed, LinkedIn, or both.")
        results = payload.get("results", DEFAULT_RESULTS)
        if type(results) is not int or not 1 <= results <= MAX_RESULTS:
            raise PreviewError(400, "invalid_limit", f"Choose 1–{MAX_RESULTS} results per site.")
        hours = payload.get("hours")
        if hours is not None and (type(hours) is not int or not 1 <= hours <= MAX_HOURS):
            raise PreviewError(400, "invalid_hours", f"Choose 1–{MAX_HOURS} hours.")
    if operation == "search":
        if payload.get("search_approved") is not True:
            raise PreviewError(
                400, "approval_required", "Approve this credit-using public search first."
            )
        if not payload.get("keywords", "").strip():
            raise PreviewError(400, "keywords_required", "Enter job keywords.")
        country = payload.get("country", "il")
        if not isinstance(country, str) or not re.fullmatch("[a-zA-Z]{2}", country):
            raise PreviewError(
                400, "invalid_country", "Use a two-letter country target such as il."
            )
        for name, default, maximum in (("pages", 1, 3), ("max_requests", 6, 18)):
            value = payload.get(name, default)
            if type(value) is not int or not 1 <= value <= maximum:
                raise PreviewError(
                    400, "invalid_limit", "Choose 1–3 pages and 1–18 request attempts."
                )


def listing(job):
    fields = (
        "identity",
        "source",
        "title",
        "company",
        "location",
        "seniority",
        "remote_type",
        "employment_type",
        "job_url",
        "apply_url",
        "status",
        "first_seen",
        "last_seen",
        "extraction_method",
    )
    return {
        **{key: job.get(key) for key in fields},
        "description_available": bool(job.get("description")),
    }


def applications(settings):
    """Everything My resumes and the resume picker show, after adding rows for new folders."""
    if not folders(settings.resumes) and not settings.database.exists():
        return {"jobs": [], "items": []}
    with closing(Database(settings.database, studio=settings.studio)) as database:
        try:
            add_missing(database, settings.resumes)
        except (OSError, sqlite3.Error):
            pass  # The saved rows are still worth showing.
        jobs = database.jobs(source="resume", include_content=False)
        return {"jobs": jobs, "items": database.tracker()}


def dispatch(operation, payload, settings):
    validate(operation, payload)
    if operation == "status":
        return {"has_api_key": bool(settings.api_key), "source": "comeet", "storage": "sqlite"}
    if operation == "progress":
        if not settings.database.exists():
            return {"results": 0, "jobs": 0}
        with closing(Database(settings.database)) as database:
            return database.progress()
    if operation == "applications":
        return applications(settings)
    if operation == "funnel":
        source, hours = payload.get("source"), payload.get("hours", 24)
        if not settings.database.exists():
            empty = dict.fromkeys(FUNNEL_STAGES, 0)
            return {
                "source": source,
                "hours": hours,
                "total": 0,
                "newest_seen": None,
                "counts": empty,
                "samples": {stage: [] for stage in FUNNEL_STAGES},
                "limit": 2,
            }
        with closing(Database(settings.database)) as database:
            return funnel(database, source, hours)
    if operation == "search" and not settings.api_key:
        raise PreviewError(
            503, "key_missing", "Set SERPER_API_KEY locally in job-hub/.env, then retry."
        )
    if operation in {"saved", "detail", "remove", "rename", "tracker", "track", "untrack"} and (
        not settings.database.exists()
    ):
        if operation == "tracker":
            return {"items": [], "statuses": list(TRACK_STATUSES)}
        if operation != "saved":
            raise PreviewError(404, "job_not_found", "This job is no longer in the saved database.")
        return {"jobs": [], "total": 0, "page": payload.get("page", 1), "page_size": 20}
    with closing(Database(settings.database, studio=settings.studio)) as database:
        if operation == "tracker":
            return {"items": database.tracker(), "statuses": list(TRACK_STATUSES)}
        if operation == "track":
            if not database.track(
                payload["identity"], payload["status"], payload["event_date"], payload.get("note")
            ):
                raise PreviewError(
                    404, "job_not_found", "This job is no longer in the saved database."
                )
            return {"items": database.tracker(), "statuses": list(TRACK_STATUSES)}
        if operation == "untrack":
            if "event_id" in payload:
                found = database.remove_event(payload["event_id"])
            else:
                found = database.untrack(payload["identity"])
            if not found:
                raise PreviewError(404, "tracker_not_found", "That tracker entry no longer exists.")
            return {"items": database.tracker(), "statuses": list(TRACK_STATUSES)}
        if operation == "saved":
            return database.job_page(**payload)
        if operation == "boards":
            result = search_boards(
                database,
                payload["keywords"].strip(),
                location=payload.get("location", "").strip() or "Israel",
                sites=payload["sites"],
                results=payload.get("results", DEFAULT_RESULTS),
                hours=payload.get("hours"),
            )
            jobs = []
            experience = result.pop("experience")
            relevant = result.pop("relevant")
            for key in result.pop("identities"):
                row = database.jobs(identity=key, include_content=False)[0]
                available = bool(row["description_available"])
                jobs.append(
                    {
                        **listing(row),
                        "description_available": available,
                        "experience": experience.get(key),
                        "relevant": relevant.get(key, False),
                    }
                )
            return {**result, "jobs": jobs}
        if operation == "remove":
            rows = database.jobs(identity=payload["identity"], include_content=False)
            if (
                not rows
                or rows[0]["source"] not in PREVIEW_SOURCES
                or not database.remove_job(payload["identity"], source=rows[0]["source"])
            ):
                raise PreviewError(
                    404, "job_not_found", "This job is no longer in the saved database."
                )
            return {"removed": True, "identity": payload["identity"]}
        if operation == "rename":
            title = payload["title"].strip()
            company = payload.get("company", "").strip() or None
            rows = database.jobs(identity=payload["identity"], include_content=False)
            if (
                not rows
                or rows[0]["source"] != "resume"
                or not database.rename_job(payload["identity"], title, company, source="resume")
            ):
                raise PreviewError(
                    404, "job_not_found", "This job is no longer in the saved database."
                )
            return {"identity": payload["identity"], "title": title, "company": company}
        if operation == "detail":
            rows = database.jobs(identity=payload["identity"])
            if not rows or rows[0]["source"] not in PREVIEW_SOURCES:
                raise PreviewError(
                    404, "job_not_found", "This job is no longer in the saved database."
                )
            return rows[0]
        # Only a search needs the web stack. Importing it costs every other request half a second.
        import httpx

        from job_hub.adapters.comeet import ComeetAdapter
        from job_hub.discovery import Discovery
        from job_hub.search.serper import SerperSearchClient
        from job_hub.web import PublicFetcher

        adapter = ComeetAdapter(settings.query_templates)
        with (
            httpx.Client(trust_env=False) as source_http,
            httpx.Client(trust_env=False) as search_http,
        ):
            fetcher = PublicFetcher(
                source_http,
                adapter.allowed_hosts,
                interval=settings.fetch_interval,
                max_requests=100,
            )
            search = SerperSearchClient(
                settings.api_key,
                search_http,
                max_requests=payload.get("max_requests", 6),
                interval=settings.search_interval,
            )
            result = Discovery(database, fetcher, adapter, max_jobs=50, max_boards=5).search(
                search,
                payload["keywords"],
                country=payload.get("country", "il").lower(),
                language=settings.language,
                pages=payload.get("pages", 1),
                max_results=30,
            )
            return {
                "summary": result["summary"],
                "jobs": [listing(job) for job in result["jobs"]],
                "failures": result["failures"],
            }


def main():
    try:
        raw = sys.stdin.buffer.read(8001)
        if len(raw) > 8000:
            raise PreviewError(
                413, "request_too_large", "Job-search options exceed the size limit."
            )
        request = json.loads(raw)
        if not isinstance(request, dict) or set(request) != {"operation", "payload"}:
            raise PreviewError(400, "invalid_request", "Send a job-search request.")
        # Validate before reading settings or opening the database/network.
        validate(request["operation"], request["payload"])
        data = dispatch(request["operation"], request["payload"], Settings.from_env())
        result = {"ok": True, "data": data}
    except PreviewError as error:
        result = {"ok": False, "status": error.status, "code": error.code, "error": error.message}
    except DiscoveryError as error:
        messages = {
            "unrelated_or_unsupported_database_choose_a_new_file": (
                "The configured file is not a compatible Job Hub database."
            ),
            "invalid_environment_configuration": "Check the local Job Hub configuration.",
            "invalid_query_templates": "Check the local Job Hub query templates.",
        }
        result = {
            "ok": False,
            "status": 503,
            "code": "backend_configuration",
            "error": messages.get(
                str(error), "Job discovery could not start. Check local settings."
            ),
        }
    except (ValueError, TypeError, OSError, sqlite3.Error):
        result = {
            "ok": False,
            "status": 503,
            "code": "backend_unavailable",
            "error": "Job search is unavailable. Check the local SQLite/database setup.",
        }
    except Exception:
        # Never expose raw exceptions, stderr, request headers, API keys, or candidate data.
        result = {
            "ok": False,
            "status": 500,
            "code": "search_failed",
            "error": "Search ended without a final report. Reload saved jobs before retrying.",
        }
    # ASCII-only: a Windows console encoding such as cp1252 cannot print Hebrew postings.
    print(json.dumps(result))


if __name__ == "__main__":
    main()
