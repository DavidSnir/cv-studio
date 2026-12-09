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
    monkeypatch.setattr("job_hub.web.PublicFetcher", lambda *_: pytest.fail("No source access"))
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
    monkeypatch.setattr("httpx.Client", lambda **_: pytest.fail("No network"))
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
        monkeypatch.setattr("httpx.Client", lambda **_: nullcontext(object()))
        monkeypatch.setattr("job_hub.web.PublicFetcher", lambda *_, **__: source)

        def create_search(key, *_, **limits):
            assert key == "synthetic-secret" and limits["max_requests"] == 1
            return client

        monkeypatch.setattr("job_hub.search.serper.SerperSearchClient", create_search)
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
            return [
                JobPost(id="in-1", title="Fictional Engineer", job_url="https://il.indeed.com/x")
            ]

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


def test_output_is_ascii_so_hebrew_postings_survive_a_windows_console(monkeypatch, capsys):
    import io
    import sys

    from job_hub import preview

    request = {"operation": "status", "payload": {}}
    body = io.BytesIO(json.dumps(request).encode())
    monkeypatch.setattr(sys, "stdin", type("Stdin", (), {"buffer": body})())
    monkeypatch.setattr(preview.Settings, "from_env", classmethod(lambda cls: None))
    monkeypatch.setattr(preview, "dispatch", lambda *_: {"title": "Junior מפתח תוכנה"})
    preview.main()
    output = capsys.readouterr().out
    assert output.isascii()
    assert json.loads(output)["data"]["title"] == "Junior מפתח תוכנה"


@pytest.mark.parametrize(
    ("title", "description", "expected"),
    [
        ("Junior Fictional Engineer", "", "Junior"),
        ("Fictional Intern", "", "Junior"),
        ("Fictional Engineer", "", None),  # no level word and no experience information
        ("Fictional Engineer", "We need 4+ years of experience.", None),
        ("Fictional Engineer", "1-2 years of hands-on experience with Python.", "Junior"),
        ("Fictional Engineer", "Requires 0-2 years experience", "Junior"),
        ("Fictional Engineer", "1 to 3 years of experience", "Junior"),
        ("Fictional Engineer", "3 years of Python experience and 1 year of Docker", None),
        ("Fictional Engineer", "Founded 30 years ago, we are growing.", None),
        ("Fictional Engineer", "An entry-level position on our team.", "Junior"),
        ("Fictional Engineer", "New grads welcome. No prior experience required.", "Junior"),
        ("Fictional Engineer", "You will mentor junior engineers.", None),
        ("Fictional Engineer", "ניסיון של 1-2 שנים בפיתוח", "Junior"),
        ("Fictional Engineer", "דרושים 4 שנות ניסיון", None),
        ("Fictional Engineer", "ללא ניסיון קודם", "Junior"),
        ("Senior Fictional Engineer", "entry level, 0-1 years experience", "Senior"),
        ("Fictional Team Lead", "1 year of experience", "Senior"),
        ("Junior Fictional Lead", "", None),
        ("Fictional Engineer III, Labs", "2 years of experience", None),
        ("Fictional Engineer II", "1 year of experience", None),
        ("Junior Fictional Engineer II", "", "Junior"),
    ],
)
def test_junior_needs_a_positive_signal(title, description, expected):
    from job_hub.boards import seniority_of

    assert seniority_of(title, description) == expected


@pytest.mark.parametrize(
    ("description", "label"),
    [
        ("3+ years of experience in Python", "3 years"),
        ("<li>1-2 years of hands-on experience</li>", "1–2 years"),
        ("<p>2-3 years</p><p>experience in Go</p>", "2–3 years"),
        ("Two years of relevant experience", "2 years"),
        ("a year of experience", "1 year"),
        ("experience: five years", "5 years"),
        ("3 years of Python experience and 1 year of Docker", "3 years"),
        ("ניסיון של 1-2 שנים", "1–2 years"),
        ("3 שנות ניסיון", "3 years"),
        ("שנתיים ניסיון", "2 years"),
        ("ניסיון של שנתיים", "2 years"),
        ("לפחות שלוש שנות ניסיון בפיתוח", "3 years"),
        ("שנה אחת של ניסיון", "1 year"),
        ("ניסיון של שנה", "1 year"),
        ("5+ שנות ניסיון", "5 years"),
        ("Founded 30 years ago", None),
        (
            "What We Are Looking For 3+ years of software engineering and at least 1-2 years of "
            "hands-on production AI/LLM engineering.",
            "3 years",
        ),
        ("1-3 years of experience in Python", "1–3 years"),
        ("Minimum 4 years in backend development", "4 years"),
        ("1-2 years of hands-on Python", "1–2 years"),
        ("Join us: 5+ years", "5 years"),
        ("דרוש 3+ שנים בפיתוח", "3 years"),
        ("לפחות 2 שנים בפיתוח", "2 years"),
        ("We grew 10 years in a row", None),
        ("We have a year-end party", None),
        ("", None),
    ],
)
def test_years_of_experience_in_english_and_hebrew(description, label):
    from job_hub.boards import experience_label

    assert experience_label(description) == label


def test_board_search_reports_the_years_each_posting_asks_for(database, monkeypatch):
    def scraper(site, keywords, location, results, hours):
        return [board_row(description="<p>1-2 שנות ניסיון</p>")], False, 0

    monkeypatch.setattr("job_hub.boards.scrape", scraper)
    payload = {"keywords": "x", "sites": ["indeed"], "search_approved": True}
    found = dispatch("boards", payload, settings_for(database))
    assert found["jobs"][0]["experience"] == "1–2 years"
    assert "experience" not in found["summary"]


def test_funnel_counts_which_filter_removes_each_saved_posting(database, monkeypatch):
    rows = [
        ("1", "Junior Software Developer", ""),
        ("2", "Senior Software Engineer", "5 years of experience"),
        ("3", "Software Engineer III, Fictional Labs", "2 years of experience"),
        ("4", "Software Engineer", "4+ years of experience"),
        ("5", "Software Engineer", "A team that builds things."),
        ("6", "Junior Sales Representative", ""),
        ("7", "Backend Developer", "1-2 שנות ניסיון"),
        ("8", "Machine Learning Engineer", "Qualifications: PhD in Computer Science."),
    ]

    def scraper(site, keywords, location, results, hours):
        found = [
            board_row(id=i, title=t, description=d, job_url=f"https://il.indeed.com/viewjob?jk={i}")
            for i, t, d in rows
        ]
        return found, False, 0

    monkeypatch.setattr("job_hub.boards.scrape", scraper)
    settings = settings_for(database)
    payload = {"keywords": "x", "sites": ["indeed"], "search_approved": True}
    searched = dispatch("boards", payload, settings)
    assert [job["relevant"] for job in searched["jobs"]].count(True) == 3

    result = dispatch("funnel", {"hours": 24}, settings)
    assert result["total"] == 8
    assert result["counts"] == {
        "senior": 1,
        "graded": 1,
        "years": 1,
        "degree": 1,
        "off_topic": 1,
        "match": 3,
    }
    assert {job["title"] for job in result["samples"]["match"]} == {
        "Junior Software Developer",
        "Software Engineer",
        "Backend Developer",
    }
    assert {job["experience"] for job in result["samples"]["match"]} == {None, "1–2 years"}
    assert dispatch("funnel", {"hours": 0}, settings)["total"] == 8
    assert dispatch("funnel", {"source": "linkedin"}, settings)["total"] == 0

    rows[:] = [("9", "Junior DevOps Engineer", "")]
    dispatch("boards", {**payload, "sites": ["linkedin"]}, settings)
    both = dispatch("funnel", {"hours": 24}, settings)
    assert both["total"] == 9
    assert {job["source"] for job in both["samples"]["match"]} == {"indeed", "linkedin"}
    assert dispatch("funnel", {"source": "indeed"}, settings)["total"] == 8


def test_funnel_without_a_database_is_empty_and_rejects_bad_options(tmp_path):
    settings = Settings(database=tmp_path / "uncreated.sqlite3")
    empty = dispatch("funnel", {}, settings)
    assert empty["total"] == 0
    assert set(empty["counts"].values()) == {0}
    assert not (tmp_path / "uncreated.sqlite3").exists()
    for bad in ({"hours": -1}, {"hours": 721}, {"hours": "24"}, {"source": "glassdoor"}, {"x": 1}):
        with pytest.raises(PreviewError):
            dispatch("funnel", bad, settings)


NESS_LIKE = (
    "לנס דרוש/ה מנתח/ת מערכות דיגיטל. עבודה בסביבה טכנולוגית מתקדמת. דרישות: ניסיון מעשי "
    "בפיתוח תוכנה, אפיון מערכות Microservices, תכנון API, מסדי נתונים SQL ו-NoSQL, ענן GCP, "
    "פתרונות AI ו-LLM, Backend ו-Client."
)


@pytest.mark.parametrize(
    ("title", "description", "expected"),
    [
        ("מנתח/ת מערכות דיגיטל", NESS_LIKE, "match"),  # no level, no years, topic from the text
        ("מנתח/ת מערכות דיגיטל", "ניהול תהליכי רכש.", "off_topic"),
        ("Fictional Engineer", "We build things.", "off_topic"),
        ("Software Engineer", "We build things.", "match"),  # no level stated still passes
        ("Software Engineer", "4+ years of experience", "years"),
        ("Software Engineer", "1-2 years of experience", "match"),
        ("מפתח/ת Full Stack", "", "match"),
        ("מהנדס/ת תוכנה", "", "match"),
        ("מפתחת בק אנד", "", "match"),
        ("דבאופס", "", "match"),
        ("מהנדס/ת בינה מלאכותית", "", "match"),
        ("בודק/ת תוכנה", NESS_LIKE, "off_topic"),  # testers are blocked whatever the text says
        ("SAP Developer", NESS_LIKE, "off_topic"),
        ("SoC Power Analysis Student", NESS_LIKE, "off_topic"),
        ("QA Engineer", NESS_LIKE, "off_topic"),
        ("AI Transformation Leader", "", "senior"),
        ("מנהל/ת פיתוח תוכנה", "", "senior"),
        ("Senior Software Engineer", "", "senior"),
        ("Software Engineer III", "", "graded"),
        ("Junior Fictional Engineer", "5 years of experience", "off_topic"),  # junior title wins
        ("Junior Software Developer", "5 years of experience", "match"),
        ("Junior Fictional Lead", "", "senior"),
        ("Machine Learning Scientist", "Qualifications: PhD or Master's degree in AI.", "degree"),
        ("Machine Learning Scientist", "Ph.D. in Computer Science required.", "degree"),
        ("Machine Learning Scientist", "דרוש דוקטורט בלמידת מכונה.", "degree"),
        ("Software Engineer", "A PhD is a plus. We build software.", "match"),
        ("Software Engineer", "Preferred qualifications: Master's degree or PhD.", "match"),
        ("Software Engineer", "PhD in CS, or equivalent practical experience.", "match"),
        ("Software Engineer", "דוקטורט הוא יתרון.", "match"),
        ("Junior Software Developer", "Requires a PhD.", "degree"),
    ],
)
def test_classify_sends_postings_without_a_stated_level_to_the_topic_check(
    title, description, expected
):
    from job_hub.boards import classify

    assert classify(title, description) == expected
