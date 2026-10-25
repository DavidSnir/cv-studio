"""Generate a sample search export with synthetic public data, no key/network/credits."""

import argparse
import json
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

import httpx

from job_hub.adapters.comeet import ComeetAdapter
from job_hub.database import Database
from job_hub.discovery import Discovery
from job_hub.main import emit
from job_hub.search.serper import SerperSearchClient
from job_hub.web import PublicFetcher

BOARD = "https://www.comeet.com/jobs/Fictional/AA.123"
URL = BOARD + "/junior-devops/BB.456"


def fixture(request):
    if request.url.host == "google.serper.dev":
        return httpx.Response(
            200,
            json={
                "credits": 1,
                "organic": [
                    {"title": "Fictional careers board", "link": BOARD, "position": 1},
                    {"title": "Junior DevOps Engineer", "link": URL, "position": 2},
                ],
            },
        )
    if request.url.path == "/robots.txt":
        return httpx.Response(404)
    if str(request.url) == BOARD:
        body = f'<a href="{URL}">Junior DevOps Engineer</a>'
    else:
        posting = {
            "@context": "https://schema.org",
            "@type": "JobPosting",
            "url": URL,
            "title": "Junior DevOps Engineer",
            "hiringOrganization": {"name": "Fictional Labs"},
            "jobLocation": {"address": {"addressLocality": "Haifa", "addressCountry": "IL"}},
            "description": "<p>Synthetic example: maintain cloud infrastructure. שלום.</p>",
            "qualifications": "<p>Synthetic example: Linux and Python.</p>",
            "employmentType": "FULL_TIME",
        }
        body = '<script type="application/ld+json">' + json.dumps(posting) + "</script>"
        body += '<a href="#apply">Apply now</a>'
    return httpx.Response(200, text=body, headers={"Content-Type": "text/html"})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--format", choices=["json", "csv"], default="json")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="jobhub-fixture-") as temporary:
        with closing(Database(Path(temporary) / "synthetic.sqlite3")) as database:
            with httpx.Client(transport=httpx.MockTransport(fixture)) as http:
                adapter = ComeetAdapter(["{keywords} site:comeet.com"])
                fetcher = PublicFetcher(
                    http,
                    adapter.allowed_hosts,
                    interval=0,
                    resolve=lambda _: None,
                    sleep=lambda _: None,
                )
                search = SerperSearchClient(
                    "synthetic-not-a-real-key", http, interval=0, sleep=lambda _: None
                )
                report = Discovery(database, fetcher, adapter).search(search, "Junior DevOps")
                report["sample_kind"] = "synthetic_fixture_not_live_serper_results"
                emit(report if args.format == "json" else report["jobs"], args.output, args.format)


if __name__ == "__main__":
    main()
