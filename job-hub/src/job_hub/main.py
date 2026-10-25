import argparse
import csv
import io
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

import httpx

from job_hub.adapters.comeet import ComeetAdapter
from job_hub.config import Settings
from job_hub.database import Database
from job_hub.discovery import Discovery
from job_hub.models import DiscoveryError
from job_hub.render import renderer
from job_hub.search.serper import SerperSearchClient
from job_hub.web import PublicFetcher

# Adding an ATS registers an adapter here; orchestration/storage need no provider edits.
ADAPTERS = {"comeet": ComeetAdapter}


def bounded(minimum, maximum):
    def parse(value):
        try:
            result = int(value)
            if not minimum <= result <= maximum:
                raise ValueError
            return result
        except ValueError:
            raise argparse.ArgumentTypeError(f"Choose {minimum}–{maximum}.") from None

    return parse


def parser():
    root = argparse.ArgumentParser(
        description="Serper + Comeet discovery; never submits applications."
    )
    root.add_argument(
        "--database", type=Path, help="Fresh SQLite database (never the retired database)."
    )
    commands = root.add_subparsers(dest="command", required=True)
    search = commands.add_parser(
        "search", help="Discover public jobs through Serper (uses credits)."
    )
    search.add_argument("keywords")
    search.add_argument("--country")
    search.add_argument("--language")
    search.add_argument("--pages", type=bounded(1, 10), default=1)
    search.add_argument("--results-per-page", type=bounded(1, 100), default=10)
    search.add_argument("--max-results", type=bounded(1, 1000), default=30, help="Per query.")
    search.add_argument(
        "--max-requests", type=bounded(1, 200), default=18, help="Includes retries."
    )
    search.add_argument(
        "--query-limit", type=bounded(1, 20), help="Useful for a bounded live smoke test."
    )
    search.add_argument("--queries-file", type=Path, help="JSON array of query templates.")
    inspect = commands.add_parser(
        "inspect-url", help="Check one public job/board without Serper credits."
    )
    inspect.add_argument("url")
    refresh = commands.add_parser("refresh", help="Recheck saved jobs; no Google requests.")
    for command in (search, inspect, refresh):
        command.add_argument("--source", choices=ADAPTERS, default="comeet")
        command.add_argument("--max-jobs", type=bounded(1, 1000), default=100)
        command.add_argument("--max-boards", type=bounded(0, 100), default=10)
        command.add_argument("--max-fetches", type=bounded(1, 1000), default=100)
        command.add_argument(
            "--render", action="store_true", help="Optional read-only browser fallback."
        )
        command.add_argument(
            "--output", type=Path, help="Write the JSON report; refuses overwrite."
        )
    jobs = commands.add_parser(
        "jobs", help="Search the local SQLite jobs, without network requests."
    )
    export = commands.add_parser(
        "export", help="Export saved job records, without network requests."
    )
    for command in (jobs, export):
        command.add_argument("--query", default="")
        command.add_argument("--source", choices=ADAPTERS)
        command.add_argument("--company")
        command.add_argument("--location")
        command.add_argument("--seniority", choices=["Junior", "Mid", "Senior"])
        command.add_argument("--sort", choices=["first_seen", "last_seen"], default="last_seen")
    export.add_argument("--format", choices=["json", "csv"], default="json")
    export.add_argument("--output", type=Path)
    return root


def serialize(data, format="json"):
    if format == "json":
        return json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    stream = io.StringIO(newline="")
    columns = list(data[0]) if data else ["source", "title", "job_url", "company", "location"]
    writer = csv.DictWriter(stream, fieldnames=columns)
    writer.writeheader()
    for row in data:
        prepared = {
            key: json.dumps(value, ensure_ascii=False) if isinstance(value, (list, dict)) else value
            for key, value in row.items()
        }
        # CSV exports are often opened in spreadsheets. Prevent formula execution in public text.
        prepared = {
            key: "'" + value
            if isinstance(value, str)
            and value.lstrip().startswith(("=", "+", "-", "@", "\t", "\r"))
            else value
            for key, value in prepared.items()
        }
        writer.writerow(prepared)
    return stream.getvalue()


def emit(data, output=None, format="json"):
    body = serialize(data, format)
    if output:
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("x", encoding="utf-8", newline="") as stream:
            stream.write(body)
    else:
        print(body, end="")


def run(args):
    settings = Settings.from_env()
    if getattr(args, "output", None) and args.output.exists():
        raise DiscoveryError("output_already_exists")
    if args.command == "search" and not settings.api_key:
        raise DiscoveryError(
            "serper_key_missing: set SERPER_API_KEY locally; never paste it into chat"
        )
    templates = settings.query_templates
    if getattr(args, "queries_file", None):
        try:
            templates = json.loads(args.queries_file.read_text(encoding="utf-8"))
            if not isinstance(templates, list):
                raise ValueError
        except (ValueError, OSError):
            raise DiscoveryError("invalid_query_template_file") from None
    # Validate provider configuration before any network access or database mutation.
    adapter = ADAPTERS[args.source or "comeet"](templates)
    if args.command == "search":
        adapter.queries(args.keywords)
    with closing(Database(args.database or settings.database)) as database:
        if args.command in {"jobs", "export"}:
            rows = database.jobs(
                query=args.query,
                source=args.source,
                company=args.company,
                location=args.location,
                seniority=args.seniority,
                sort=args.sort,
            )
            emit(rows, getattr(args, "output", None), getattr(args, "format", "json"))
            return 0
        with (
            httpx.Client(trust_env=False) as public_client,
            httpx.Client(trust_env=False) as serper_http,
        ):
            fetcher = PublicFetcher(
                public_client,
                adapter.allowed_hosts,
                interval=settings.fetch_interval,
                max_requests=args.max_fetches,
            )
            discovery = Discovery(
                database,
                fetcher,
                adapter,
                renderer=renderer(fetcher) if args.render else None,
                max_jobs=args.max_jobs,
                max_boards=args.max_boards,
            )
            if args.command == "search":
                client = SerperSearchClient(
                    settings.api_key,
                    serper_http,
                    max_requests=args.max_requests,
                    interval=settings.search_interval,
                )
                result = discovery.search(
                    client,
                    args.keywords,
                    country=args.country or settings.country,
                    language=args.language or settings.language,
                    pages=args.pages,
                    results_per_page=args.results_per_page,
                    max_results=args.max_results,
                    query_limit=args.query_limit,
                )
            elif args.command == "inspect-url":
                result = discovery.inspect(args.url)
            else:
                result = discovery.refresh()
            emit(result, args.output)
            if "summary" in result:
                summary = result["summary"]
                print(
                    f"{summary['queries_executed']} queries · "
                    f"{summary['google_results_retrieved']} Google results · "
                    f"{summary['valid_jobs_extracted']} valid jobs · "
                    f"{summary['new_jobs_added']} new · "
                    f"{summary['existing_jobs_updated']} updated · "
                    f"{summary['failed_extractions']} extraction failures · "
                    f"{summary['serper'].get('request_attempts', 0)} Serper requests. "
                    "Not exhaustive coverage.",
                    file=sys.stderr,
                )
                return 1 if summary["status"] == "partial" else 0
            return 1 if result["limits"] or any("code" in item for item in result["results"]) else 0


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        status = run(args)
    except DiscoveryError as error:
        print(json.dumps({"error": str(error)}), file=sys.stderr)
        status = 1
    except (OSError, ValueError, sqlite3.Error):
        print(json.dumps({"error": "local_configuration_or_output_error"}), file=sys.stderr)
        status = 1
    raise SystemExit(status)


if __name__ == "__main__":
    main()
