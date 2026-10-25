import json
import sqlite3
from dataclasses import asdict, replace

import httpx
import pytest

from job_hub.adapters.comeet import ComeetAdapter
from job_hub.database import Database
from job_hub.discovery import Discovery
from job_hub.models import Candidate, DiscoveryError, Job
from job_hub.search.serper import SerperSearchClient

BOARD = "https://www.comeet.com/jobs/Fictional/AA.123"
URL = BOARD + "/junior-devops/BB.456"


def search_client(results, *, status=200, max_requests=18):
    def handler(request):
        body = json.loads(request.content)
        rows = results(body) if callable(results) else results
        return httpx.Response(status, json={"organic": rows, "credits": 1})

    return SerperSearchClient(
        "synthetic-key",
        httpx.Client(transport=httpx.MockTransport(handler)),
        interval=0,
        sleep=lambda _: None,
        max_requests=max_requests,
    )


def public_handler(posting, paths, *, unavailable=False):
    def handler(request):
        paths.append(request.url.path)
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        if str(request.url) == BOARD:
            return httpx.Response(
                200, text=f'<a href="{URL}">DevOps</a>', headers={"Content-Type": "text/html"}
            )
        if unavailable:
            return httpx.Response(404)
        return httpx.Response(200, text=posting(), headers={"Content-Type": "text/html"})

    return handler


def test_full_search_expands_board_deduplicates_queries_and_keeps_raw_results(
    database, fetcher_factory, posting
):
    paths = []
    fetcher = fetcher_factory(public_handler(posting, paths))
    adapter = ComeetAdapter(["{keywords} site:comeet.com", "{role} site:comeet.co"])
    engine = Discovery(database, fetcher, adapter)
    client = search_client(
        [
            {"title": "Company careers", "link": BOARD},
            {"title": "Unverified Google title", "link": URL},
        ]
    )
    report = engine.search(client, "Junior DevOps")
    assert report["summary"]["queries_executed"] == 2
    assert report["summary"]["google_results_retrieved"] == 4
    assert report["summary"]["valid_jobs_extracted"] == 1
    assert report["summary"]["new_jobs_added"] == 1
    assert report["summary"]["company_boards_checked"] == 1
    assert report["summary"]["complete_market"] is False
    assert report["jobs"][0]["title"] == "Junior DevOps Engineer"
    assert len(report["jobs"][0]["queries"]) == 2
    assert paths.count("/jobs/Fictional/AA.123/junior-devops/BB.456") == 1
    assert database.connection.execute("SELECT count(*) FROM search_results").fetchone()[0] == 4
    first_seen = report["jobs"][0]["first_seen"]
    repeated = engine.search(search_client([{"title": "Same", "link": URL}]), "Junior DevOps")
    assert repeated["summary"]["new_jobs_added"] == 0
    assert repeated["summary"]["existing_jobs_updated"] == 1
    assert repeated["jobs"][0]["first_seen"] == first_seen


def test_failed_extraction_is_not_a_google_snippet_job(database, fetcher_factory, posting):
    fetcher = fetcher_factory(public_handler(posting, [], unavailable=True))
    report = Discovery(database, fetcher, ComeetAdapter()).search(
        search_client([{"title": "Junior DevOps at Fictional", "link": URL}]),
        "Junior DevOps",
        query_limit=1,
    )
    assert report["jobs"] == []
    assert report["discovered_postings"][0]["url"] == URL
    assert report["failures"][0]["code"] == "posting_unavailable"
    assert database.jobs() == []
    assert report["summary"]["status"] == "partial"


def test_zero_results_still_counts_executed_paid_queries(database, fetcher_factory):
    fetcher = fetcher_factory(lambda _: httpx.Response(500))
    report = Discovery(database, fetcher, ComeetAdapter()).search(
        search_client([]), "DevOps", query_limit=1
    )
    assert report["summary"]["queries_executed"] == 1
    assert report["summary"]["serper"]["request_attempts"] == 1
    assert report["summary"]["status"] == "completed"
    assert fetcher.request_count == 0


def test_budget_exhaustion_preserves_earlier_results(database, fetcher_factory, posting):
    fetcher = fetcher_factory(public_handler(posting, []))
    adapter = ComeetAdapter(["{keywords} site:comeet.com", "{keywords} site:comeet.co"])
    report = Discovery(database, fetcher, adapter).search(
        search_client([{"title": "Role", "link": URL}], max_requests=1), "DevOps"
    )
    assert len(report["jobs"]) == 1
    assert report["summary"]["queries_executed"] == 1
    assert report["summary"]["status"] == "partial"
    assert any(row["code"] == "serper_request_budget_exhausted" for row in report["failures"])


def test_disappearance_from_google_never_marks_a_saved_job_unavailable(
    database, fetcher_factory, posting
):
    fetcher = fetcher_factory(public_handler(posting, []))
    engine = Discovery(database, fetcher, ComeetAdapter())
    engine.inspect(URL)
    report = engine.search(search_client([]), "DevOps", query_limit=1)
    assert not report["jobs"]
    assert database.jobs()[0]["status"] == "unverified"


def test_refresh_404_preserves_snapshot_first_seen_and_last_seen(
    database, fetcher_factory, posting
):
    fetched = Discovery(
        database, fetcher_factory(public_handler(posting, [])), ComeetAdapter()
    ).inspect(URL)
    original = fetched["jobs"][0]
    engine = Discovery(
        database, fetcher_factory(public_handler(posting, [], unavailable=True)), ComeetAdapter()
    )
    assert engine.refresh()["results"][0]["code"] == "posting_unavailable"
    saved = database.jobs()[0]
    assert saved["status"] == "unavailable"
    assert saved["description"] == original["description"]
    assert (
        saved["first_seen"] == original["first_seen"]
        and saved["last_seen"] == original["last_seen"]
    )


def test_job_and_board_limits_are_reported(database, fetcher_factory, posting):
    fetcher = fetcher_factory(public_handler(posting, []))
    report = Discovery(database, fetcher, ComeetAdapter(), max_boards=0).inspect(BOARD)
    assert report["summary"]["limits"] == ["board_limit_reached"]
    assert fetcher.request_count == 0


def test_second_adapter_uses_unchanged_engine_and_storage(database, fetcher_factory):
    class FictionalAdapter:
        source = "fictional"
        allowed_hosts = frozenset({"www.comeet.com"})

        def queries(self, keywords):
            return [keywords + " source:fictional"]

        def classify(self, url):
            return Candidate("job", url, "published-1", "fictional-company")

        def extract(self, html, candidate):
            return Job(
                self.source,
                "Generic Platform Engineer",
                candidate.url,
                candidate.external_id,
                candidate.company_scope,
            )

        def board_links(self, html, url):
            raise AssertionError("Not a board")

    fetcher = fetcher_factory(
        lambda req: (
            httpx.Response(404)
            if req.url.path == "/robots.txt"
            else httpx.Response(200, text="Fictional", headers={"Content-Type": "text/html"})
        )
    )
    report = Discovery(database, fetcher, FictionalAdapter()).search(
        search_client([{"title": "Fixture", "link": URL}]), "Junior DevOps"
    )
    assert report["jobs"][0]["source"] == "fictional"
    assert report["jobs"][0]["seniority"] is None


def test_repeated_id_across_domain_and_slug_changes_is_one_job(database):
    job = Job("comeet", "DevOps", URL, "BB.456", "AA.123", description="original")
    key, created = database.save_job(job)
    assert created
    same = replace(
        job, job_url=URL.replace("comeet.com", "comeet.co") + "/updated-slug", description=None
    )
    assert database.save_job(same) == (key, False)
    saved = database.jobs()[0]
    assert saved["description"] == "original"
    assert len(database.jobs()) == 1
    # A position ID can be reused by another company, so company scope matters.
    database.save_job(replace(job, company_scope="XX.999"))
    assert len(database.jobs()) == 2


def test_late_published_id_promotes_url_fallback_without_a_duplicate(database):
    job = Job("comeet", "DevOps", URL)
    key, _ = database.save_job(job)
    assert database.save_job(replace(job, external_id="BB.456", company_scope="AA.123")) == (
        key,
        False,
    )
    assert len(database.jobs()) == 1


def test_filters_literal_wildcards_and_unicode(database):
    database.save_job(
        Job(
            "comeet",
            "Junior DevOps שלום",
            URL,
            company="Fictional_100%",
            location="Haifa",
            seniority="Junior",
        )
    )
    database.save_job(
        Job("comeet", "Senior DevOps", URL + "/other", company="Other", seniority="Senior")
    )
    assert len(database.jobs(query="DevOps שלום", company="100%", seniority="Junior")) == 1
    assert len(database.jobs(company="_")) == 1
    assert database.jobs(location="Tel Aviv") == []


def test_published_json_discovers_board_without_browser_and_discards_contact_tokens(adapter):
    public = [
        {"uid": "BB.456", "url_comeet_hosted_page": URL, "email": "recruiter@fictional.example"}
    ]
    html = "<script>COMPANY_POSITIONS_DATA = " + json.dumps(public) + ";</script>"
    assert adapter.board_links(html, BOARD)[0].url == URL
    position = {
        "uid": "BB.456",
        "name": "DevOps Engineer",
        "experience_level": "Mid",
        "location": {"name": "Haifa, Israel", "is_remote": False},
        "custom_fields": {
            "details": [
                {"name": "Description", "value": "<p>שלום cloud</p>"},
                {"name": "Requirements", "value": "<p>Linux</p>"},
            ]
        },
    }
    html = (
        "<script>POSITION_DATA = "
        + json.dumps(position)
        + "; COMPANY_DATA = "
        + json.dumps({"name": "Fictional Labs", "token": "never-store-token"})
        + ";</script>"
    )
    job = adapter.extract(html, adapter.classify(URL))
    assert job.company == "Fictional Labs" and job.seniority == "Mid"
    assert job.description == "<p>שלום cloud</p>" and job.requirements == "<p>Linux</p>"
    assert "never-store-token" not in json.dumps(asdict(job))


def test_unrelated_existing_sqlite_database_is_refused_without_mutation(tmp_path):
    path = tmp_path / "unrelated.sqlite3"
    with sqlite3.connect(path) as connection:
        connection.execute("CREATE TABLE user_data (value TEXT)")
        connection.execute("INSERT INTO user_data VALUES('preserve me')")
    original = path.read_bytes()
    with pytest.raises(DiscoveryError, match="unrelated_or_unsupported_database"):
        Database(path)
    assert path.read_bytes() == original
