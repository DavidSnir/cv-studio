import hashlib
import json
import sqlite3
from dataclasses import asdict, fields
from datetime import UTC, datetime
from pathlib import Path

from job_hub.models import DiscoveryError, Job, SearchResult
from job_hub.studio import StudioTracker

JOB_FIELDS = tuple(field.name for field in fields(Job))
APPLICATION_ID = 0x434A4801
TRACK_STATUSES = ("created", "interested", "applied", "interview", "offer", "rejected", "withdrawn")


def timestamp():
    return datetime.now(UTC).isoformat()


def job_identity(job: Job):
    # Comeet position identifiers are company-scoped; never merge on titles.
    parts = (
        (job.source, job.company_scope or "", job.external_id)
        if job.external_id
        else (job.source, job.job_url)
    )
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()


class Database:
    def __init__(self, path: Path | str, *, studio: Path | None = None):
        """studio: tracking moves to studio.sqlite3 once the migration has created that file."""
        self.studio = None
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        self.connection = sqlite3.connect(path)
        self.connection.row_factory = sqlite3.Row
        application_id = self.connection.execute("PRAGMA application_id").fetchone()[0]
        tables = self.connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ).fetchall()
        version = self.connection.execute("PRAGMA user_version").fetchone()[0]
        if (
            application_id not in {0, APPLICATION_ID}
            or (tables and application_id != APPLICATION_ID)
            or version not in {0, 1}
        ):
            self.connection.close()
            raise DiscoveryError("unrelated_or_unsupported_database_choose_a_new_file")
        self.connection.execute("PRAGMA foreign_keys=ON")
        self.connection.create_function("casefold", 1, lambda value: (value or "").casefold())
        columns = ",".join(f"{name} TEXT" for name in JOB_FIELDS)
        self.connection.executescript(f"""
            CREATE TABLE IF NOT EXISTS jobs (
                identity TEXT PRIMARY KEY, {columns},
                first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, last_checked TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS search_runs (
                id INTEGER PRIMARY KEY, keywords TEXT NOT NULL, started_at TEXT NOT NULL,
                finished_at TEXT, summary_json TEXT, kind TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS search_results (
                id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES search_runs(id),
                title TEXT NOT NULL, url TEXT NOT NULL, snippet TEXT,
                query TEXT NOT NULL, page INTEGER NOT NULL, position INTEGER NOT NULL,
                classification TEXT, error_code TEXT
            );
            CREATE TABLE IF NOT EXISTS job_discoveries (
                identity TEXT NOT NULL REFERENCES jobs(identity),
                result_id INTEGER NOT NULL REFERENCES search_results(id),
                PRIMARY KEY(identity,result_id)
            );
            CREATE TABLE IF NOT EXISTS tracked_jobs (
                identity TEXT PRIMARY KEY, title TEXT NOT NULL, company TEXT,
                job_url TEXT, apply_url TEXT, created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS tracking_events (
                id INTEGER PRIMARY KEY, identity TEXT NOT NULL REFERENCES tracked_jobs(identity),
                status TEXT NOT NULL, event_date TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS job_source_seen ON jobs(source,last_seen);
            CREATE UNIQUE INDEX IF NOT EXISTS published_identity
                ON jobs(source,coalesce(company_scope,''),external_id)
                WHERE external_id IS NOT NULL;
        """)
        self.connection.execute(f"PRAGMA application_id={APPLICATION_ID}")
        self.connection.execute("PRAGMA user_version=1")
        if studio is not None and Path(studio).is_file():
            self.studio = StudioTracker(studio, TRACK_STATUSES)

    def close(self):
        if self.studio:
            self.studio.close()
        self.connection.close()

    def begin_run(self, keywords, kind="search"):
        cursor = self.connection.execute(
            "INSERT INTO search_runs(keywords,started_at,kind) VALUES(?,?,?)",
            (keywords, timestamp(), kind),
        )
        self.connection.commit()
        return cursor.lastrowid

    def finish_run(self, run_id, summary):
        self.connection.execute(
            "UPDATE search_runs SET finished_at=?,summary_json=? WHERE id=?",
            (timestamp(), json.dumps(summary, ensure_ascii=False), run_id),
        )
        self.connection.commit()

    def progress(self):
        """Counts of the newest search run: Google results seen and jobs extracted so far."""
        row = self.connection.execute(
            "SELECT (SELECT count(*) FROM search_results r WHERE r.run_id=s.id) AS results,"
            "(SELECT count(DISTINCT d.identity) FROM job_discoveries d JOIN search_results r "
            "ON r.id=d.result_id WHERE r.run_id=s.id) AS jobs "
            "FROM search_runs s ORDER BY s.id DESC LIMIT 1"
        ).fetchone()
        return dict(row) if row else {"results": 0, "jobs": 0}

    def raw_result(self, run_id: int, result: SearchResult, classification: str):
        cursor = self.connection.execute(
            "INSERT INTO search_results"
            "(run_id,title,url,snippet,query,page,position,classification) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (
                run_id,
                result.title,
                result.url,
                result.snippet,
                result.query,
                result.page,
                result.position,
                classification,
            ),
        )
        self.connection.commit()
        return cursor.lastrowid

    def result_failure(self, result_id, code):
        self.connection.execute(
            "UPDATE search_results SET error_code=? WHERE id=?", (code, result_id)
        )
        self.connection.commit()

    def save_job(self, job: Job, result_id=None):
        key, now = job_identity(job), timestamp()
        previous = self.connection.execute("SELECT * FROM jobs WHERE identity=?", (key,)).fetchone()
        if previous is None and job.external_id:
            previous = self.connection.execute(
                "SELECT * FROM jobs WHERE source=? "
                "AND coalesce(company_scope,'')=? AND external_id=?",
                (job.source, job.company_scope or "", job.external_id),
            ).fetchone()
        if previous is None:
            previous = self.connection.execute(
                "SELECT * FROM jobs WHERE source=? AND job_url=? AND external_id IS NULL",
                (job.source, job.job_url),
            ).fetchone()
        if previous:
            key = previous["identity"]
        values = asdict(job)
        if previous:
            values = {
                name: value if value is not None else previous[name]
                for name, value in values.items()
            }
        names = ("identity", *JOB_FIELDS, "first_seen", "last_seen", "last_checked")
        data = (
            key,
            *(values[name] for name in JOB_FIELDS),
            previous["first_seen"] if previous else now,
            now,
            now,
        )
        self.connection.execute(
            f"INSERT INTO jobs({','.join(names)}) VALUES({','.join('?' for _ in names)}) "
            "ON CONFLICT(identity) DO UPDATE SET "
            + ",".join(
                f"{name}=excluded.{name}"
                for name in names
                if name not in {"identity", "first_seen"}
            ),
            data,
        )
        if result_id is not None:
            self.connection.execute(
                "INSERT OR IGNORE INTO job_discoveries VALUES(?,?)", (key, result_id)
            )
        self.connection.commit()
        return key, previous is None

    def mark_unavailable(self, identity):
        self.connection.execute(
            "UPDATE jobs SET status='unavailable',last_checked=? WHERE identity=?",
            (timestamp(), identity),
        )
        self.connection.commit()

    def remove_job(self, identity, *, source):
        with self.connection:
            self.connection.execute(
                "DELETE FROM job_discoveries WHERE identity=? AND EXISTS "
                "(SELECT 1 FROM jobs WHERE identity=? AND source=?)",
                (identity, identity, source),
            )
            cursor = self.connection.execute(
                "DELETE FROM jobs WHERE identity=? AND source=?", (identity, source)
            )
        return cursor.rowcount == 1

    def rename_job(self, identity, title, company, *, source):
        """Change a saved job's title and company, and its tracker entry's copies if any."""
        with self.connection:
            cursor = self.connection.execute(
                "UPDATE jobs SET title=?,company=? WHERE identity=? AND source=?",
                (title, company, identity, source),
            )
            if cursor.rowcount == 1:
                self.connection.execute(
                    "UPDATE tracked_jobs SET title=?,company=? WHERE identity=?",
                    (title, company, identity),
                )
        if cursor.rowcount == 1 and self.studio:
            self.studio.rename(identity, title, company)
        return cursor.rowcount == 1

    def mark_checked(self, identity):
        self.connection.execute(
            "UPDATE jobs SET last_checked=? WHERE identity=?", (timestamp(), identity)
        )
        self.connection.commit()

    def jobs(
        self,
        *,
        query="",
        source=None,
        company=None,
        location=None,
        seniority=None,
        sort="last_seen",
        run_id=None,
        identity=None,
        page=None,
        page_size=20,
        include_content=True,
    ):
        if sort not in {"last_seen", "first_seen"}:
            raise ValueError("Unsupported sort")
        where, values = job_filters(
            query=query,
            source=source,
            company=company,
            location=location,
            seniority=seniority,
            run_id=run_id,
            identity=identity,
        )
        selection = (
            "j.*"
            if include_content
            else (
                "j.identity,j.source,j.title,j.company,j.location,j.seniority,j.remote_type,"
                "j.employment_type,j.job_url,j.apply_url,j.status,j.first_seen,j.last_seen,"
                "j.extraction_method,"
                "(length(coalesce(j.description,''))>0) AS description_available"
            )
        )
        sql = f"SELECT {selection} FROM jobs j{where} ORDER BY j.{sort} DESC,j.identity"
        if page is not None:
            if (
                type(page) is not int
                or page < 1
                or type(page_size) is not int
                or not 1 <= page_size <= 50
            ):
                raise ValueError("Invalid pagination")
            sql += " LIMIT ? OFFSET ?"
            values += [page_size, (page - 1) * page_size]
        rows = self.connection.execute(sql, values).fetchall()
        result = []
        for row in rows:
            item = dict(row)
            if include_content:
                item["queries"] = [
                    entry[0]
                    for entry in self.connection.execute(
                        "SELECT DISTINCT r.query FROM job_discoveries d JOIN search_results r "
                        "ON r.id=d.result_id WHERE d.identity=? ORDER BY r.query",
                        (row["identity"],),
                    )
                ]
            result.append(item)
        return result

    def track(self, identity, status, event_date, note=None):
        """Record a dated status change; tracking rows keep a snapshot so they survive removal."""
        if status not in TRACK_STATUSES:
            raise ValueError("Unsupported tracking status")
        if self.studio:
            job = self.connection.execute(
                "SELECT title,company,job_url,apply_url FROM jobs WHERE identity=?",
                (identity,),
            ).fetchone()
            return self.studio.track(identity, job, status, event_date, note)
        with self.connection:
            if not self.connection.execute(
                "SELECT 1 FROM tracked_jobs WHERE identity=?", (identity,)
            ).fetchone():
                job = self.connection.execute(
                    "SELECT title,company,job_url,apply_url FROM jobs WHERE identity=?",
                    (identity,),
                ).fetchone()
                if job is None:
                    return False
                self.connection.execute(
                    "INSERT INTO tracked_jobs VALUES(?,?,?,?,?,?)",
                    (identity, job["title"], job["company"], job["job_url"],
                     job["apply_url"], timestamp()),
                )
            self.connection.execute(
                "INSERT INTO tracking_events(identity,status,event_date,note,created_at) "
                "VALUES(?,?,?,?,?)",
                (identity, status, event_date, note or None, timestamp()),
            )
        return True

    def untrack(self, identity):
        if self.studio:
            return self.studio.untrack(identity)
        with self.connection:
            self.connection.execute("DELETE FROM tracking_events WHERE identity=?", (identity,))
            cursor = self.connection.execute(
                "DELETE FROM tracked_jobs WHERE identity=?", (identity,)
            )
        return cursor.rowcount == 1

    def remove_event(self, event_id):
        if self.studio:
            return self.studio.remove_event(event_id)
        with self.connection:
            row = self.connection.execute(
                "SELECT identity FROM tracking_events WHERE id=?", (event_id,)
            ).fetchone()
            if row is None:
                return False
            self.connection.execute("DELETE FROM tracking_events WHERE id=?", (event_id,))
            if not self.connection.execute(
                "SELECT 1 FROM tracking_events WHERE identity=?", (row["identity"],)
            ).fetchone():
                self.connection.execute(
                    "DELETE FROM tracked_jobs WHERE identity=?", (row["identity"],)
                )
        return True

    def tracker(self):
        """Tracked jobs with their dated history; current status is the latest event."""
        if self.studio:
            return self.studio.tracker()
        items = {}
        for row in self.connection.execute("SELECT * FROM tracked_jobs"):
            items[row["identity"]] = {**dict(row), "events": []}
        for event in self.connection.execute(
            "SELECT id,identity,status,event_date,note FROM tracking_events "
            "ORDER BY event_date,id"
        ):
            if event["identity"] in items:
                items[event["identity"]]["events"].append(
                    {k: event[k] for k in ("id", "status", "event_date", "note")}
                )
        result = []
        for item in items.values():
            if not item["events"]:
                continue
            latest = item["events"][-1]
            item["status"], item["status_date"] = latest["status"], latest["event_date"]
            result.append(item)
        result.sort(key=lambda item: (item["status_date"], item["created_at"]), reverse=True)
        return result

    def job_page(self, *, page=1, page_size=20, sort="last_seen", **filters):
        jobs = self.jobs(
            **filters, sort=sort, page=page, page_size=page_size, include_content=False
        )
        where, values = job_filters(**filters)
        total = self.connection.execute(f"SELECT count(*) FROM jobs j{where}", values).fetchone()[0]
        return {"jobs": jobs, "total": total, "page": page, "page_size": page_size}


def job_filters(
    *,
    query="",
    source=None,
    company=None,
    location=None,
    seniority=None,
    run_id=None,
    identity=None,
):
    clauses, values = [], []
    for name, value in (
        ("source", source),
        ("company", company),
        ("location", location),
        ("seniority", seniority),
    ):
        if value:
            clauses.append(f"casefold(j.{name}) LIKE ? ESCAPE '\\'")
            values.append("%" + escape(value.casefold()) + "%")
    for term in query.split():
        clauses.append(
            "casefold(j.title||' '||coalesce(j.description,'')||' '||"
            "coalesce(j.company,'')||' '||coalesce(j.requirements,'')) LIKE ? ESCAPE '\\'"
        )
        values.append("%" + escape(term.casefold()) + "%")
    if run_id is not None:
        clauses.append(
            "EXISTS (SELECT 1 FROM job_discoveries d JOIN search_results r "
            "ON r.id=d.result_id WHERE d.identity=j.identity AND r.run_id=?)"
        )
        values.append(run_id)
    if identity is not None:
        clauses.append("j.identity=?")
        values.append(identity)
    where = " WHERE " + " AND ".join(clauses) if clauses else ""
    return where, values


def escape(value):
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
