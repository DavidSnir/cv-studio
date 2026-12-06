"""Contract with packages/core/apps: the tracker on the schema Node's migration creates."""

import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from job_hub.config import Settings
from job_hub.database import Database
from job_hub.models import DiscoveryError, Job
from job_hub.preview import dispatch

MIGRATIONS = Path(__file__).parents[2] / "packages" / "core" / "apps" / "migrations"
URL = "https://www.comeet.com/jobs/Fictional/AA.123/junior-devops/BB.456"


@pytest.fixture
def studio(tmp_path):
    path = tmp_path / "studio.sqlite3"
    with closing(sqlite3.connect(path)) as connection:
        for name in ("001.sql", "002.sql"):
            connection.executescript((MIGRATIONS / name).read_text(encoding="utf-8"))
        connection.execute("PRAGMA user_version=2")
    return path


def rows(path, sql):
    with closing(sqlite3.connect(path)) as connection:
        return connection.execute(sql).fetchall()


def test_tracker_is_kept_in_the_studio_database(tmp_path, studio):
    settings = Settings(database=tmp_path / "jobs.sqlite3", studio=studio)
    with closing(Database(settings.database)) as database:
        key, _ = database.save_job(Job("resume", "Old Title", "resume://synthetic/one"))
    day = {"identity": key, "status": "applied", "event_date": "2026-01-02"}
    dispatch("track", day, settings)
    dispatch("track", {**day, "note": "again"}, settings)
    data = dispatch(
        "track", {"identity": key, "status": "interview", "event_date": "2026-01-09"}, settings
    )
    (item,) = data["items"]
    assert (item["status"], item["status_date"], item["title"]) == (
        "interview", "2026-01-09", "Old Title",
    )
    assert [(e["status"], e["note"]) for e in item["events"]] == [
        ("applied", "again"), ("interview", None), ("created", None),
    ]
    assert rows(tmp_path / "jobs.sqlite3", "SELECT count(*) FROM tracking_events") == [(0,)]
    for status in ("rejected", "interview"):
        again = dispatch(
            "track", {**day, "status": status, "event_date": "2026-01-09"}, settings
        )
    assert again["items"][0]["status"] == "interview"
    rejected = [e for e in again["items"][0]["events"] if e["status"] == "rejected"]
    now = dispatch("untrack", {"identity": key, "event_id": rejected[0]["id"]}, settings)
    (item,) = now["items"]

    dispatch("rename", {"identity": key, "title": "New", "company": "Acme"}, settings)
    assert dispatch("tracker", {}, settings)["items"][0]["title"] == "New"
    assert rows(studio, "SELECT role,company FROM applications") == [("New", "Acme")]

    after = dispatch("untrack", {"identity": key, "event_id": item["events"][1]["id"]}, settings)
    assert after["items"][0]["status"] == "applied"
    left = dispatch("untrack", {"identity": key}, settings)["items"]
    assert [(i["status"], len(i["events"])) for i in left] == [("created", 1)]
    assert rows(studio, "SELECT count(*) FROM applications") == [(1,)]


def test_other_events_are_neither_shown_nor_removed(tmp_path, studio):
    with closing(sqlite3.connect(studio)) as connection, connection:
        connection.execute("INSERT INTO jobs(identity,title) VALUES('j','Dev')")
        connection.execute(
            "INSERT INTO applications(id,job_identity,role,created_at) VALUES(1,'j','Dev','x')"
        )
        connection.execute(
            "INSERT INTO application_events(id,application_id,status,at,source) "
            "VALUES(99,1,'pdf_ready','2026-01-01T00:00:00Z','telegram')"
        )
    with closing(Database(tmp_path / "jobs.sqlite3", studio=studio)) as database:
        (item,) = database.tracker()
        assert [e["status"] for e in item["events"]] == ["created"]
        assert not database.remove_event(99)
        assert not database.remove_event(item["events"][0]["id"])
        assert not database.untrack("j")


def test_missing_studio_file_keeps_the_old_tracker_and_unknown_version_is_refused(tmp_path):
    missing = tmp_path / "studio.sqlite3"
    with closing(Database(tmp_path / "jobs.sqlite3", studio=missing)) as database:
        assert database.studio is None
    assert not missing.exists()
    with closing(sqlite3.connect(missing)) as connection:
        connection.execute("PRAGMA user_version=3")
    with pytest.raises(DiscoveryError):
        Database(tmp_path / "jobs.sqlite3", studio=missing)
