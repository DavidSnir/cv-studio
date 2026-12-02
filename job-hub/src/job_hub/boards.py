"""Indeed and LinkedIn search through JobSpy (docs/adr/005-jobspy-boards.md).

JobSpy makes its own requests: they do not go through PublicFetcher, so no robots.txt
check or host allow-list applies. No login, proxies, or retries are configured here.
"""

import re

from job_hub.models import Job, SearchResult

SITES = ("indeed", "linkedin")
DEFAULT_RESULTS = 15
MAX_RESULTS = 25
MAX_HOURS = 720
COUNTRY = "israel"
JOB_TYPES = {
    "fulltime": "Full-time",
    "parttime": "Part-time",
    "contract": "Contract",
    "temporary": "Temporary",
    "internship": "Internship",
}


def scrape(site, keywords, location, results, hours=None):
    """One site per call, so a blocked site cannot lose the other's results."""
    # Imported here: pandas is slow to load and every other preview operation starts without it.
    from jobspy import scrape_jobs

    frame = scrape_jobs(
        site_name=site,
        search_term=keywords,
        location=location,
        country_indeed=COUNTRY,
        results_wanted=results,
        hours_old=hours,
        description_format="html",
        fetch_description=True,  # LinkedIn needs one extra request per job for this.
        verbose=0,
    )
    rows = frame.astype(object).where(frame.notna(), None).to_dict("records")
    failed = site in frame.attrs.get("errors", {})
    return rows, failed, len(frame.attrs.get("warnings", {}).get(site, []))


def text(value):
    value = str(value).strip() if value is not None else ""
    return value or None


def web_url(value):
    value = text(value)
    return value if value and value.startswith("https://") else None


def to_job(site, row):
    """None when the row lacks a title or a posting link; missing fields stay unknown."""
    title, url = text(row.get("title")), web_url(row.get("job_url"))
    if not title or not url:
        return None
    junior = bool(re.search(r"\b(junior|entry[ -]level)\b", title, re.I))
    senior = bool(re.search(r"\b(senior|principal|staff|lead)\b", title, re.I))
    level = text(row.get("job_level"))
    if level and level.casefold() == "entry level":
        junior = True
    types = [JOB_TYPES.get(part.strip()) for part in str(row.get("job_type") or "").split(",")]
    seniority = "Junior" if junior and not senior else "Senior" if senior and not junior else None
    return Job(
        source=site,
        title=title,
        job_url=url,
        external_id=text(row.get("id")),
        company=text(row.get("company")),
        location=text(row.get("location")),
        remote_type="Remote" if row.get("is_remote") is True else None,
        seniority=seniority,
        employment_type=", ".join(kind for kind in types if kind) or None,
        description=text(row.get("description")),
        apply_url=web_url(row.get("job_url_direct")),
        extraction_method="jobspy",
    )


def search_boards(database, keywords, *, location, sites, results, hours=None, scraper=None):
    scraper = scraper or scrape
    run_id = database.begin_run(keywords, kind="boards")
    jobs, failures, reports, new = {}, [], [], 0
    for site in sites:
        query = f"{site}: {keywords} · {location}"
        try:
            rows, failed, warnings = scraper(site, keywords, location, results, hours)
        except Exception:
            # Library errors may quote request details; only fixed codes leave this module.
            rows, failed, warnings = [], True, 0
        found = 0
        for position, row in enumerate(rows[:results], 1):
            job = to_job(site, row)
            if job is None:
                failures.append({"stage": site, "code": "incomplete_posting"})
                continue
            result_id = database.raw_result(
                run_id, SearchResult(job.title, job.job_url, None, query, 1, position), "job"
            )
            key, created = database.save_job(job, result_id)
            new += created
            jobs[key] = job
            found += 1
        if failed:
            failures.append({"stage": site, "code": "site_search_failed_or_blocked"})
        reports.append({"site": site, "found": found, "failed": failed, "warnings": warnings})
    summary = {
        "status": "partial" if failures or any(r["warnings"] for r in reports) else "completed",
        "sites": reports,
        "location": location,
        "results_per_site": results,
        "hours": hours,
        "valid_jobs_extracted": len(jobs),
        "new_jobs_added": new,
        "existing_jobs_updated": len(jobs) - new,
    }
    database.finish_run(run_id, summary)
    return {"summary": summary, "identities": list(jobs), "failures": failures}
