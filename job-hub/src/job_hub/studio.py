"""The tracker kept in studio.sqlite3, shared with CV Preview and the Telegram bot.

The schema belongs to packages/core/apps/migrations (Node); this module never migrates it.
"""

import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from job_hub.models import DiscoveryError

SCHEMA_VERSION = 2


def timestamp():
    return datetime.now(UTC).isoformat()


class StudioTracker:
    def __init__(self, path: Path, statuses):
        self.statuses = tuple(statuses)
        self.in_statuses = f"status IN ({','.join('?' for _ in self.statuses)})"
        self.connection = sqlite3.connect(path)
        self.connection.row_factory = sqlite3.Row
        try:
            version = self.connection.execute("PRAGMA user_version").fetchone()[0]
            if version != SCHEMA_VERSION:
                raise DiscoveryError("unsupported_application_database_version")
            self.connection.execute("PRAGMA foreign_keys=ON")
        except Exception:
            self.connection.close()
            raise

    def close(self):
        self.connection.close()

    def _application(self, identity):
        row = self.connection.execute(
            "SELECT id FROM applications WHERE job_identity=?", (identity,)
        ).fetchone()
        return row["id"] if row else None

    def track(self, identity, job, status, event_date, note=None):
        """job is Job Hub's saved row, or None when only the studio still knows this application."""
        with self.connection:
            application = self._application(identity)
            if application is None:
                if job is None:
                    return False
                self.connection.execute(
                    "INSERT INTO jobs(identity,company,title,url,apply_url) VALUES(?,?,?,?,?) "
                    "ON CONFLICT(identity) DO NOTHING",
                    (identity, job["company"], job["title"], job["job_url"], job["apply_url"]),
                )
                application = self.connection.execute(
                    "INSERT INTO applications(job_identity,company,role,created_at) "
                    "VALUES(?,?,?,?)",
                    (identity, job["company"], job["title"], timestamp()),
                ).lastrowid
            # Repeating an entry makes it the newest of its day, keeping an earlier note.
            key = (application, status, event_date)
            same = "application_id=? AND status=? AND at=? AND source='tracker'"
            old = self.connection.execute(
                f"SELECT note FROM application_events WHERE {same}", key
            ).fetchone()
            self.connection.execute(f"DELETE FROM application_events WHERE {same}", key)
            self.connection.execute(
                "INSERT INTO application_events(application_id,status,at,note,source) "
                "VALUES(?,?,?,?,'tracker')",
                (*key, note or (old["note"] if old else None)),
            )
        return True

    def untrack(self, identity):
        """Removes the tracker history only; the application and its resume versions remain."""
        with self.connection:
            cursor = self.connection.execute(
                f"DELETE FROM application_events WHERE application_id=? AND {self.in_statuses} AND status!='created'",
                (self._application(identity), *self.statuses),
            )
        return cursor.rowcount > 0

    def remove_event(self, event_id):
        with self.connection:
            cursor = self.connection.execute(
                f"DELETE FROM application_events WHERE id=? AND {self.in_statuses} AND status!='created'",
                (event_id, *self.statuses),
            )
        return cursor.rowcount == 1

    def rename(self, identity, title, company):
        with self.connection:
            self.connection.execute(
                "UPDATE jobs SET title=?,company=? WHERE identity=?", (title, company, identity)
            )
            self.connection.execute(
                "UPDATE applications SET role=?,company=? WHERE job_identity=?",
                (title, company, identity),
            )

    def tracker(self):
        rows = self.connection.execute(
            "SELECT e.id,e.status,e.at,e.note,a.job_identity AS identity,a.role AS title,"
            "a.company,a.created_at,j.url AS job_url,j.apply_url FROM application_events e "
            "JOIN applications a ON a.id=e.application_id "
            "JOIN jobs j ON j.identity=a.job_identity "
            f"WHERE e.{self.in_statuses} ORDER BY e.at,e.id",
            self.statuses,
        )
        items = {}
        fields = ("identity", "title", "company", "job_url", "apply_url", "created_at")
        for row in rows:
            item = items.setdefault(
                row["identity"], {**{k: row[k] for k in fields}, "events": []}
            )
            item["events"].append(
                {"id": row["id"], "status": row["status"], "event_date": row["at"][:10],
                 "note": row["note"]}
            )
            # "created" is only the current status until something else is logged, even a backdated entry.
            if row["status"] != "created" or "status" not in item:
                item["status"], item["status_date"] = row["status"], row["at"][:10]
        return sorted(
            items.values(),
            key=lambda item: (item["status_date"], item["created_at"]),
            reverse=True,
        )
