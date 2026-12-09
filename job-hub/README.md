# Job Hub — Serper + Comeet, Indeed and LinkedIn

A **fresh Python CLI**, built without the retired Job Hub implementation, schema,
tests, or configuration. Searches Google through Serper, separates
raw search results from validated postings, expands Comeet company boards, and stores extracted
jobs in a new SQLite database. No applications, accounts, uploads, CV access, or background monitoring.

CV Preview also offers a **Job search** tab connected to this backend. It shares the same SQLite
database and requires the same local `.env` configuration; the CLI still works independently.
See [UI setup and privacy](../cv-preview/README.md#job-search). Opening that tab reads saved data
without spending Serper credits; new searches require pressing Search Comeet.
CV Preview's separate [Comeet application flow](../cv-preview/README.md#comeet-applications) can submit
reviewed answers and an explicitly selected PDF. It does not use this CLI, crawler, or Python bridge
for form interaction; this backend's no-upload/no-submission boundary remains unchanged.

The optional [Telegram bot](../telegram/README.md) runs scheduled or confirmed Comeet searches through
CV Preview's local Job Hub bridge, sharing this database and `job-hub/.env`. It delivers each new saved
job once, and its application path uses CV Preview's separate reviewed-form controller. This backend
still performs no uploads or submissions and provides no employer-side status.

## Indeed and LinkedIn

CV Preview's **Search boards** uses [JobSpy](https://github.com/speedyapply/JobSpy) through
`boards.py`; there is no CLI command. The Telegram bot's [job board watch](../telegram/README.md#job-board-watch) runs the same search on a schedule. It needs no key and saves into the
same database with source `indeed` or `linkedin`. Both sites' terms prohibit automated access, and the
Comeet crawler's robots.txt, host and request-budget rules below do **not** apply to it; see
[ADR 005](../docs/adr/005-jobspy-boards.md).

## Setup

Requires Python 3.12+. The documented fast path uses [uv](https://docs.astral.sh/uv/). From `job-hub/`:

```sh
uv sync --extra dev
cp .env.example .env
# Edit .env locally: set SERPER_API_KEY to your Serper key. Do not commit or share it.
chmod 600 .env  # macOS/Linux; restrict file permissions on Windows too
uv run jobhub --help
```

If `uv` is not installed, create the same `job-hub/.venv` with Python and pip. CV Preview runs
`.venv/Scripts/python.exe` on Windows (`.venv/bin/python` elsewhere), so use that exact path.
From `job-hub/`:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"
Copy-Item .env.example .env
# Edit .env locally and set SERPER_API_KEY.
.\.venv\Scripts\python.exe -m job_hub.main --help
```

The CLI reads environment variables, not `.env` automatically. Use `uv run --env-file .env`, export
the variables in your terminal, or set them in the shell before a pip-installed command. CV Preview
reads `job-hub/.env` itself for the Job search tab. SQLite is built into Python. No API key is
bundled. Tests and the fixture demo need neither a key nor paid credits.

## Search

```sh
# First live check: at most one Serper request, one query, one page.
uv run --env-file .env jobhub search "Junior DevOps" --source comeet --country il \
  --pages 1 --query-limit 1 --max-requests 1 --max-jobs 5

# Wider search: up to three pages of the default query; retries share the request budget.
uv run --env-file .env jobhub search "Junior DevOps" --source comeet --country il \
  --pages 3 --max-requests 18 --output exports/junior-devops-search.json

# Customize query templates (or use JOBHUB_QUERY_TEMPLATES as a JSON environment variable).
uv run --env-file .env jobhub search "Junior DevOps" --queries-file examples/queries.json
```

Defaults: `gl=il`, `hl=en`, one page/query, ten results/page, thirty results/query, eighteen total
Serper request attempts, one-second request pacing, at most ten boards and one hundred posting
fetch attempts. All limits have CLI overrides; use `search --help`. The single default query for
`DevOps Junior` is `site:comeet.com/jobs/ intitle:DevOps intitle:Junior Israel`. Each input word
gets its own `intitle:` operator, in input order, for any role. There are no role-specific additions
or broader fallback queries. Whitespace and double quotes separate words; phrases are not quoted.
Custom templates override this default and support `{keywords}` (original keywords),
`{role}` (without Junior/Entry Level, with DevOps expanded to DevOps Engineer), and
`{title_keywords}` (each input word prefixed with `intitle:`).

**Country targeting is not a job-location filter.** Returned jobs may be outside Israel. Location,
remote type, requirements, and company names come only from published posting data. Missing fields
are `null`. Seniority uses explicit published levels, or explicit Junior/Senior title wording;
unknown seniority is retained. Relevance ranking never silently discards unknown or senior jobs.

Output is JSON; a concise summary goes to stderr. Reports include executed queries, page stop
reasons, Google result counts, discovered posting URLs, validated jobs, new/updated counts, failures,
request attempts, and credit accounting. **Company boards and Google snippets are not job records.**
`discovered_postings` can include URLs whose content could not be extracted; `jobs` contains only
validated postings with a title, source, and direct posting URL.

Exit code **0** means completed within the requested limits; **1** means partial/limited results or
a configuration/source failure; **2** means invalid CLI arguments. Intentional page/result/job caps
can produce a useful report with exit code 1. Successfully extracted jobs commit independently.
An empty Google result is not proof that no jobs exist; no result is exhaustive market coverage.

### Credits and retries

Serper uses `POST https://google.serper.dev/search` and `X-API-KEY`, read from `SERPER_API_KEY`.
The client supports arbitrary query strings; query construction is the adapter's responsibility.
It retries transient network failures, 429, and selected 5xx responses with bounded exponential
backoff. Retry guidance longer than sixty seconds defers the request instead of retrying early.
Authorization errors and redirects are not retried; the key never follows a redirect.

`request_attempts` includes retries. `reported_credits` sums only numeric provider-reported credit
values; responses without that field are counted separately. A timed-out POST may already have
spent credits, so `uncertain_requests` is explicit. These counters are **not an account balance or
guaranteed billing total**. Serper documents charging for successful responses; check its dashboard
for actual usage. Do not enable verbose HTTP logging with secrets in request headers.

## Public Comeet extraction

- Recognizes `.com`/`.co` boards and individual `/jobs/` or `/careers/` URLs, with either observed
  slug/ID ordering. Unsupported URLs are reported rather than guessed.
- Expands public links and published `COMPANY_POSITIONS_DATA` JSON in a board's HTML.
- Prefers matching JSON-LD `JobPosting`, then published `POSITION_DATA` JSON, then known semantic
  HTML fields. JSON assignments are decoded as JSON, **never evaluated as JavaScript**.
- Published company metadata contributes only the employer name; tokens/contact columns are not
  copied into normalized records. No Comeet API credential is inferred from an embedded token.
- `apply_url` is an explicitly published application link when available; otherwise `null`, not a
  guessed endpoint. The canonical `job_url` remains available. No form is submitted or uploaded to.
- Public presence is stored as **unverified**, not independently proven active. Refresh can record
  a 404/410 as **unavailable**, preserving its earlier snapshot.

HTTP requests check robots rules, public DNS, allowed hosts, redirects, response sizes, request
budgets, and pacing. Fetches are sequential. Robots errors fail closed. There is no CAPTCHA solving,
authentication/consent interaction, private endpoint discovery, or access-bypass configuration.
Robots permission alone is not permission under a site's terms; review applicable terms yourself.
This local CLI is not a hardened network crawler against DNS rebinding.

### Optional browser fallback

Normal extraction uses **httpx only**. If a page genuinely lacks readable data and reports
`board_requires_rendering` / `posting_requires_rendering`, explicitly opt into:

```sh
uv sync --extra dev --extra browser
uv run playwright install chromium
uv run --env-file .env jobhub search "Junior DevOps" --query-limit 1 --max-requests 1 --render
```

The optional fresh, nonpersistent browser is a read-only fallback, not the normal search engine.
Requests are fulfilled through the robots-checked fetcher with exact Comeet/static dependency hosts;
POSTs, WebSockets, login, application interaction, downloads, and unrelated hosts are blocked.
It never clicks consent or verification controls. Restricted or unsupported layouts can still fail.
No browser is downloaded during a search. Authorized Careers API integration is **not implemented**
in this first cut; the optional additional source is deferred rather than using harvested tokens.

## Saved jobs, refresh, and exports

```sh
uv run jobhub jobs --source comeet --query DevOps --location Israel
uv run jobhub jobs --company Elementor --seniority Junior --sort first_seen
uv run jobhub export --format json --output exports/jobs.json
uv run jobhub export --format csv --output exports/jobs.csv
uv run jobhub refresh --source comeet --max-jobs 20

# Direct public-page inspection for diagnostics; does not use Serper or pretend to be Google search.
uv run jobhub inspect-url https://www.comeet.com/jobs/Elementor/A3.00F --max-jobs 2

# Select a separate database; global --database precedes the command.
uv run jobhub --database data/experiment.sqlite3 jobs
```

Default database: `data/jobs.sqlite3`, configurable with `JOBHUB_DATABASE` or `--database`.
Existing unrelated SQLite databases are refused rather than migrated or modified.
`jobs`/`export` are offline. Output files refuse overwrite. JSON preserves Unicode and original text;
CSV prefixes spreadsheet-formula-like cells with an apostrophe for safety and encodes query lists
as JSON. Descriptions may retain original HTML markup; do not render exports as trusted HTML.

In CV Preview, select a saved job and use **Remove opportunity** to confirm deletion of that job
and its discovery links. Raw search history remains. Removal is local, uses no Serper credits,
and does not block the same posting from being saved by a later search.

Tables: `jobs`, `search_runs`, `search_results`, and `job_discoveries`. Stable identities use provider,
company scope, and published position ID, falling back to canonical URL. A later published ID can
enrich a URL-only record without duplicating it. Repeated discoveries preserve `first_seen`, update
`last_seen`, retain previously known fields when a new fetch omits them, and track all finding
queries. Same-title jobs are not silently merged. **Disappearance from Google never closes a job.**

## Checks and samples

```sh
uv run pytest -q
uv run ruff check src tests examples main.py
uv run ruff format --check src tests examples main.py
uv run python examples/fixture_demo.py
```

With the pip fallback, use `.\.venv\Scripts\python.exe` on Windows (or `.venv/bin/python` elsewhere)
instead of `uv run`; for example, `.\.venv\Scripts\python.exe -m pytest -q` and
`.\.venv\Scripts\python.exe examples\fixture_demo.py`.

[`examples/sample-search.json`](examples/sample-search.json) and
[`examples/sample-jobs.csv`](examples/sample-jobs.csv) are explicitly **synthetic, not live Serper
results**. Regenerate into a new destination with `examples/fixture_demo.py --output PATH`, adding
`--format csv` for job rows. The fixture drives the actual search → board expansion → extraction →
SQLite pipeline with mock HTTP. Tests reject real DNS and consume no credits.

The `JobSourceAdapter` interface owns queries, URL classification, board links, and extraction.
`Discovery` owns orchestration; `Database` owns persistence. Add another adapter and register it in
`main.py`; a synthetic second adapter tests the unchanged engine/storage seam.

### Live verification and limits

A bounded HTTP-only public Elementor board check on **2026-10-23** discovered four posting URLs,
fetched two (the requested cap), and saved company/location/descriptions as unverified. The two
descriptions contained 2,963 and 6,148 characters; one posting was in India and one in Israel.
No browser, Careers API credentials, candidate documents, or applications were used for that
successful check. An earlier optional-rendering check failed explicitly; it is not claimed as live
browser acceptance.

A subsequent live `Junior DevOps site:comeet.com` search with a locally configured Serper key used
**one request / one provider-reported credit**, returned ten Google results, and extracted/saved two
postings: **Cyolo — Junior DevOps Engineer (Israel)** and **Bulls Media — Junior DevOps (Ukraine,
Kyiv)**. Both had descriptions and requirements; both were read back successfully from SQLite.
The request/result/job/board caps made this a deliberately partial check. One other posting was
skipped because its redirect changed posting identity. Both saved postings remain unverified, and
neither exposed an explicit application destination (`apply_url` is null). No browser, candidate
documents, or applications were used. This verifies the bounded Serper → Comeet → SQLite path,
not exhaustive coverage, employer active status, or universal Comeet extraction.

The retired PostgreSQL data/private assets were not migrated or deleted. Legacy `.env`/Compose
configuration was archived outside the repository; this implementation never reads it.

References: [Serper](https://serper.dev/) ·
[Comeet Careers API documentation](https://developers.comeet.com/reference/careers-api-overview).
