import json
import os
import shutil
import subprocess
import sys
from contextlib import nullcontext
from dataclasses import replace
from pathlib import Path

import httpx
import pytest

from job_hub.config import Settings
from job_hub.models import Job, SearchResult
from job_hub.preview import PreviewError, dispatch
from job_hub.search.serper import SerperSearchClient

URL = "https://www.comeet.com/jobs/Fictional/AA.123/junior-devops/BB.456"


def settings_for(database, **changes):
    path = Path(database.connection.execute("PRAGMA database_list").fetchone()[2])
    return Settings(database=path, **changes)


def test_status_and_empty_saved_jobs_need_no_key_network_or_new_database(tmp_path, monkeypatch):
    settings = Settings(database=tmp_path / "uncreated.sqlite3")
    monkeypatch.setattr("job_hub.preview.PublicFetcher", lambda *_: pytest.fail("No source access"))
    assert dispatch("status", {}, settings) == {
        "has_api_key": False,
        "source": "comeet",
        "storage": "sqlite",
    }
    assert dispatch("saved", {}, settings)["jobs"] == []
    assert not settings.database.exists()


@pytest.mark.parametrize(
    "operation,payload",
    [
        ("submit", {}),
        ("search", {"keywords": "DevOps", "search_approved": False}),
        ("search", {"keywords": "DevOps", "search_approved": True, "api_key": "not-accepted"}),
        ("search", {"keywords": "DevOps", "search_approved": True, "pages": True}),
        ("search", {"keywords": "DevOps", "search_approved": True, "max_requests": 19}),
        ("search", {"keywords": "DevOps", "search_approved": True, "country": "Israel"}),
        ("saved", {"database": "/request-selected"}),
        ("saved", {"page": 0}),
        ("saved", {"seniority": []}),
        ("saved", {"sort": "arbitrary_sql"}),
        ("detail", {"identity": "../../private"}),
        ("remove", {"identity": "a" * 64}),
        ("remove", {"identity": "a" * 64, "removal_approved": "true"}),
        ("remove", {"identity": "../../private", "removal_approved": True}),
        ("remove", {"identity": "a" * 64, "removal_approved": True, "database": "/private"}),
    ],
)
def test_invalid_or_unapproved_operations_fail_before_io(operation, payload, tmp_path):
    with pytest.raises(PreviewError):
        dispatch(operation, payload, Settings(database=tmp_path / "uncreated.sqlite3"))
    assert not (tmp_path / "uncreated.sqlite3").exists()


def test_missing_key_prevents_search_but_not_saved_reads(database):
    settings = settings_for(database)
    with pytest.raises(PreviewError, match="SERPER_API_KEY"):
        dispatch("search", {"keywords": "DevOps", "search_approved": True}, settings)
    assert dispatch("saved", {}, settings)["total"] == 0


def test_remove_saved_job_is_offline_and_keeps_other_jobs_and_raw_history(database, monkeypatch):
    monkeypatch.setattr("job_hub.preview.httpx.Client", lambda **_: pytest.fail("No network"))
    run_id = database.begin_run("Synthetic")
    result_id = database.raw_result(
        run_id, SearchResult("Synthetic", URL, None, "Synthetic query", 1, 1), "job"
    )
    job = Job("comeet", "Synthetic DevOps", URL)
    key, _ = database.save_job(job, result_id)
    other_key, _ = database.save_job(replace(job, job_url=URL + "/other"), result_id)
    settings = settings_for(database)
    assert dispatch("remove", {"identity": key, "removal_approved": True}, settings) == {
        "removed": True,
        "identity": key,
    }
    assert [row["identity"] for row in database.jobs()] == [other_key]
    assert database.connection.execute("SELECT count(*) FROM job_discoveries").fetchone()[0] == 1
    assert database.connection.execute("SELECT count(*) FROM search_results").fetchone()[0] == 1
    assert database.connection.execute("SELECT count(*) FROM search_runs").fetchone()[0] == 1
    assert database.connection.execute("PRAGMA foreign_key_check").fetchall() == []
    with pytest.raises(PreviewError, match="no longer"):
        dispatch("detail", {"identity": key}, settings)
    with pytest.raises(PreviewError, match="no longer"):
        dispatch("remove", {"identity": key, "removal_approved": True}, settings)
    assert database.save_job(job)[1] is True  # A later search may save it again.


def test_remove_does_not_touch_other_sources_or_create_a_missing_database(database, tmp_path):
    key, _ = database.save_job(Job("synthetic-other", "Synthetic", URL))
    with pytest.raises(PreviewError, match="no longer"):
        dispatch("remove", {"identity": key, "removal_approved": True}, settings_for(database))
    assert len(database.jobs()) == 1
    missing = tmp_path / "uncreated.sqlite3"
    with pytest.raises(PreviewError, match="no longer"):
        dispatch("remove", {"identity": key, "removal_approved": True}, Settings(database=missing))
    assert not missing.exists()


def test_imported_resume_jobs_can_be_opened_and_removed(database):
    key, _ = database.save_job(Job("resume", "Synthetic Role", URL))
    settings = settings_for(database)
    assert dispatch("detail", {"identity": key}, settings)["source"] == "resume"
    assert dispatch("saved", {"source": "resume"}, settings)["total"] == 1
    assert dispatch("remove", {"identity": key, "removal_approved": True}, settings)["removed"]
    assert database.jobs() == []
    with pytest.raises(PreviewError, match="filter"):
        dispatch("saved", {"source": "synthetic-other"}, settings)


def test_saved_jobs_are_paginated_in_sql_and_details_are_loaded_separately(database):
    original = Job(
        "comeet",
        "DevOps Engineer",
        URL,
        company="Fictional Labs",
        location="Israel",
        description="<p>Original שלום description.</p>",
        requirements="Linux",
    )
    for index in range(21):
        database.save_job(replace(original, job_url=URL + str(index)))
    settings = settings_for(database)
    first = dispatch("saved", {"query": "DevOps", "location": "Israel"}, settings)
    second = dispatch("saved", {"page": 2}, settings)
    assert first["total"] == 21 and len(first["jobs"]) == 20 and len(second["jobs"]) == 1
    assert "description" not in first["jobs"][0]
    assert first["jobs"][0]["description_available"] == 1
    assert second["jobs"][0]["identity"] not in {job["identity"] for job in first["jobs"]}
    detail = dispatch("detail", {"identity": first["jobs"][0]["identity"]}, settings)
    assert detail["description"] == original.description and detail["requirements"] == "Linux"
    with pytest.raises(PreviewError, match="no longer"):
        dispatch("detail", {"identity": "f" * 64}, settings)


def test_ui_search_runs_same_engine_and_saved_records_as_cli_without_real_requests(
    database, posting, fetcher_factory, monkeypatch
):
    def search_response(request):
        assert json.loads(request.content)["q"] == (
            "site:comeet.com/jobs/ intitle:Junior intitle:DevOps Israel"
        )
        return httpx.Response(
            200, json={"credits": 1, "organic": [{"title": "Google fixture", "link": URL}]}
        )

    source = fetcher_factory(
        lambda request: (
            httpx.Response(404)
            if request.url.path == "/robots.txt"
            else httpx.Response(200, text=posting(), headers={"Content-Type": "text/html"})
        )
    )
    with httpx.Client(transport=httpx.MockTransport(search_response)) as http:
        client = SerperSearchClient("synthetic-secret", http, interval=0, sleep=lambda _: None)
        monkeypatch.setattr("job_hub.preview.httpx.Client", lambda **_: nullcontext(object()))
        monkeypatch.setattr("job_hub.preview.PublicFetcher", lambda *_, **__: source)

        def create_search(key, *_, **limits):
            assert key == "synthetic-secret" and limits["max_requests"] == 1
            return client

        monkeypatch.setattr("job_hub.preview.SerperSearchClient", create_search)
        settings = settings_for(database, api_key="synthetic-secret")
        found = dispatch(
            "search",
            {"keywords": "Junior DevOps", "max_requests": 1, "search_approved": True},
            settings,
        )
    assert found["summary"]["valid_jobs_extracted"] == 1
    assert "description" not in found["jobs"][0]
    assert found["jobs"][0]["description_available"] is True
    saved = dispatch("saved", {}, settings)
    assert saved["jobs"][0]["identity"] == found["jobs"][0]["identity"]
    assert "synthetic-secret" not in json.dumps(found)


def test_stdio_never_returns_environment_credentials(tmp_path):
    environment = {
        **os.environ,
        "SERPER_API_KEY": "synthetic-secret-never-return",
        "JOBHUB_DATABASE": str(tmp_path / "uncreated.sqlite3"),
    }
    result = subprocess.run(
        [sys.executable, "-m", "job_hub.preview"],
        input=json.dumps({"operation": "status", "payload": {}}),
        env=environment,
        text=True,
        capture_output=True,
        check=True,
    )
    response = json.loads(result.stdout)
    assert response["ok"] and response["data"]["has_api_key"]
    assert "synthetic-secret" not in result.stdout + result.stderr


def test_real_cv_preview_http_runner_to_python_uses_synthetic_db_and_filters_dotenv(
    database, tmp_path
):
    if not shutil.which("node") or os.name == "nt":
        pytest.skip("Optional local runner integration requires Node and symlink support")
    key, _ = database.save_job(Job("comeet", "Synthetic DevOps", URL, description="Fictional only"))
    project = Path(__file__).resolve().parents[1]
    root = tmp_path / "runner"
    root.mkdir()
    (root / ".venv").symlink_to(project / ".venv", target_is_directory=True)
    (root / ".env").write_text("SERPER_API_KEY=synthetic-key\nPYTHONPATH=/must-not-be-loaded\n")
    module = (project.parent / "cv-preview/server/job-search.js").as_uri()
    script = (
        """
        import assert from 'node:assert/strict';
        import { createServer } from 'node:http';
        import { once } from 'node:events';
        import { createJobSearchLibrary } from MODULE;
        const middleware = createJobSearchLibrary(ROOT);
        const server = createServer((req,res) => middleware(req,res,()=>{
            res.writeHead(404);res.end();
        }));
        server.listen(0,'127.0.0.1'); await once(server,'listening');
        const base = `http://127.0.0.1:${server.address().port}/__cv-preview/jobs`;
        try {
            const headers = {'X-CV-Studio':'job-search'};
            const state = await (await fetch(base+'/status',{headers})).json();
            assert.equal(state.has_api_key,true,JSON.stringify(state));
            assert.equal(JSON.stringify(state).includes('synthetic-key'),false);
            const saved = await (await fetch(base+'/saved',{headers})).json();
            assert.equal(saved.total,1);
            assert.equal(saved.jobs[0].identity,KEY);
            const detail = await (await fetch(base+'/detail/'+KEY,{headers})).json();
            assert.equal(detail.description,'Fictional only');
            const removal = await fetch(base+'/remove', {
                method:'POST', headers:{...headers,Origin:new URL(base).origin,
                    'Content-Type':'application/json'},
                body:JSON.stringify({identity:KEY,removal_approved:true})
            });
            assert.equal(removal.status,200);
            assert.equal((await removal.json()).removed,true);
            assert.equal((await (await fetch(base+'/saved',{headers})).json()).total,0);
            console.log('Synthetic HTTP → Python → SQLite verified; no search requests.');
        } finally {server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));}
    """.replace("MODULE", json.dumps(module))
        .replace("ROOT", json.dumps(str(root)))
        .replace("KEY", json.dumps(key))
    )
    environment = {
        **os.environ,
        "PYTHONPATH": str(project / "src"),
        "JOBHUB_DATABASE": str(settings_for(database).database),
    }
    environment.pop("SERPER_API_KEY", None)
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        env=environment,
        text=True,
        capture_output=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr


def test_tracker_records_dated_history_and_survives_job_removal(database):
    key, _ = database.save_job(Job("comeet", "Synthetic DevOps", URL, company="Fictional Labs"))
    settings = settings_for(database)
    assert dispatch("tracker", {}, settings)["items"] == []
    dispatch("track", {"identity": key, "status": "applied", "event_date": "2026-11-03"}, settings)
    data = dispatch(
        "track",
        {"identity": key, "status": "interview", "event_date": "2026-11-20", "note": "Phone"},
        settings,
    )
    (item,) = data["items"]
    assert (item["status"], item["status_date"], item["company"]) == (
        "interview",
        "2026-11-20",
        "Fictional Labs",
    )
    assert [e["status"] for e in item["events"]] == ["applied", "interview"]
    dispatch("remove", {"identity": key, "removal_approved": True}, settings)
    assert dispatch("tracker", {}, settings)["items"][0]["title"] == "Synthetic DevOps"
    event_id = item["events"][1]["id"]
    after = dispatch("untrack", {"identity": key, "event_id": event_id}, settings)
    assert after["items"][0]["status"] == "applied"
    assert dispatch("untrack", {"identity": key}, settings)["items"] == []


@pytest.mark.parametrize(
    "payload",
    [
        {"identity": "a" * 64, "status": "hired", "event_date": "2026-11-03"},
        {"identity": "a" * 64, "status": "applied", "event_date": "2026-13-45"},
        {"identity": "a" * 64, "status": "applied", "event_date": "yesterday"},
        {"identity": "a" * 64, "status": "applied", "event_date": "2026-11-03", "note": 5},
    ],
)
def test_track_validates_status_date_and_note_before_io(payload, tmp_path):
    with pytest.raises(PreviewError):
        dispatch("track", payload, Settings(database=tmp_path / "uncreated.sqlite3"))
    assert not (tmp_path / "uncreated.sqlite3").exists()


def test_rename_changes_resume_title_and_tracker_snapshot_only_for_resume_jobs(database):
    key, _ = database.save_job(Job("resume", "Old Title", "resume://synthetic/one"))
    other, _ = database.save_job(Job("comeet", "Comeet Role", URL))
    settings = settings_for(database)
    dispatch("track", {"identity": key, "status": "applied", "event_date": "2026-01-02"}, settings)
    change = {"identity": key, "title": "  New Title  ", "company": " Acme "}
    result = dispatch("rename", change, settings)
    assert result == {"identity": key, "title": "New Title", "company": "Acme"}
    row = database.jobs(identity=key, include_content=False)[0]
    assert (row["title"], row["company"]) == ("New Title", "Acme")
    tracked = dispatch("tracker", {}, settings)["items"][0]
    assert (tracked["title"], tracked["company"]) == ("New Title", "Acme")
    assert dispatch("rename", {"identity": key, "title": "T"}, settings)["company"] is None
    with pytest.raises(PreviewError, match="no longer"):
        dispatch("rename", {"identity": other, "title": "Hijacked"}, settings)
    for bad in ("", "   ", "x" * 201, 5):
        with pytest.raises(PreviewError, match="title"):
            dispatch("rename", {"identity": key, "title": bad}, settings)
    with pytest.raises(PreviewError, match="company"):
        dispatch("rename", {"identity": key, "title": "T", "company": "x" * 201}, settings)


def test_progress_counts_the_newest_search_run(database):
    settings = settings_for(database)
    assert dispatch("progress", {}, settings) == {"results": 0, "jobs": 0}
    run_id = database.begin_run("x")
    result = database.raw_result(run_id, SearchResult("t", URL, "", "q", 1, 1), "job")
    database.save_job(Job("comeet", "Role", URL), result)
    assert dispatch("progress", {}, settings) == {"results": 1, "jobs": 1}


def board_row(**changes):
    return {
        "id": "in-synthetic1",
        "title": "Junior Fictional Engineer",
        "company": "Fictional Labs",
        "location": "Haifa, Israel",
        "job_url": "https://il.indeed.com/viewjob?jk=synthetic1",
        "job_url_direct": None,
        "job_type": "fulltime",
        "job_level": None,
        "is_remote": False,
        "description": "<p>Fictional only.</p>",
        **changes,
    }


def test_board_search_needs_no_key_saves_jobs_and_survives_a_blocked_site(database, monkeypatch):
    def scraper(site, keywords, location, results, hours):
        assert (keywords, location, results, hours) == ("Junior", "Israel", 15, None)
        if site == "linkedin":
            raise RuntimeError("synthetic-detail-must-not-leak")
        return [board_row(), board_row(id="in-2", job_url="javascript:alert(1)")], False, 0

    monkeypatch.setattr("job_hub.boards.scrape", scraper)
    settings = settings_for(database)
    payload = {"keywords": " Junior ", "sites": ["linkedin", "indeed"], "search_approved": True}
    found = dispatch("boards", payload, settings)
    assert [job["source"] for job in found["jobs"]] == ["indeed"]
    assert found["jobs"][0]["seniority"] == "Junior"
    assert found["jobs"][0]["employment_type"] == "Full-time"
    assert found["jobs"][0]["description_available"] is True
    assert found["summary"]["status"] == "partial"
    assert found["summary"]["new_jobs_added"] == 1
    assert {f["code"] for f in found["failures"]} == {
        "site_search_failed_or_blocked",
        "incomplete_posting",
    }
    assert "synthetic-detail" not in json.dumps(found)
    identity = found["jobs"][0]["identity"]
    assert dispatch("saved", {"source": "indeed"}, settings)["total"] == 1
    assert dispatch("detail", {"identity": identity}, settings)["queries"] == [
        "indeed: Junior · Israel"
    ]
    again = dispatch("boards", {**payload, "sites": ["indeed"]}, settings)
    assert again["summary"]["existing_jobs_updated"] == 1
    assert dispatch("remove", {"identity": identity, "removal_approved": True}, settings)["removed"]


@pytest.mark.parametrize(
    "changes",
    [
        {"search_approved": False},
        {"sites": []},
        {"sites": ["glassdoor"]},
        {"sites": ["indeed", "indeed"]},
        {"sites": "indeed"},
        {"results": 26},
        {"results": True},
        {"hours": 0},
        {"hours": 721},
        {"hours": "24"},
        {"keywords": "  "},
        {"proxies": ["synthetic"]},
    ],
)
def test_invalid_board_searches_fail_before_io(changes, tmp_path):
    payload = {"keywords": "DevOps", "sites": ["indeed"], "search_approved": True, **changes}
    with pytest.raises(PreviewError):
        dispatch("boards", payload, Settings(database=tmp_path / "uncreated.sqlite3"))
    assert not (tmp_path / "uncreated.sqlite3").exists()


def test_real_jobspy_frame_becomes_plain_rows_without_network(monkeypatch):
    """Runs the installed library; only its site scraper is replaced."""
    import jobspy
    from jobspy.model import JobPost, Scraper

    from job_hub.boards import scrape, to_job

    class Synthetic(Scraper):
        def scrape(self, scraper_input):
            assert scraper_input.country_indeed.value == "israel"
            self.warn("synthetic warning")
            return [JobPost(id="in-1", title="Fictional Engineer", job_url="https://il.indeed.com/x")]

    monkeypatch.setitem(jobspy.SCRAPER_MAPPING, jobspy.Site.INDEED, Synthetic)
    seen = []
    original = jobspy.scrape_jobs
    monkeypatch.setattr(
        jobspy, "scrape_jobs", lambda **kw: seen.append(kw["hours_old"]) or original(**kw)
    )
    rows, failed, warnings = scrape("indeed", "Engineer", "Israel", 5, 24)
    assert seen == [24]
    assert (failed, warnings) == (False, 1)
    job = to_job("indeed", rows[0])
    assert (job.external_id, job.title) == ("in-1", "Fictional Engineer")
    assert (job.company, job.location, job.employment_type, job.remote_type) == (None,) * 4
    assert (job.description, job.apply_url) == (None, None)
