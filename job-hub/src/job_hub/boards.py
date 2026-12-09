"""Indeed and LinkedIn search through JobSpy (docs/adr/005-jobspy-boards.md).

JobSpy makes its own requests: they do not go through PublicFetcher, so no robots.txt
check or host allow-list applies. No login, proxies, or retries are configured here.
"""

import html
import re
from datetime import UTC, datetime, timedelta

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


TITLE_JUNIOR = re.compile(
    r"\b(junior|jr|entry[ -]level|graduate|grad|intern|internship|trainee)\b|ג'וניור|זוטר", re.I
)
TITLE_SENIOR = re.compile(
    r"\b(senior|sr|principal|staff|lead|leader|head|manager|director)\b|מנהל|בכיר|ראש\s+צוות", re.I
)
# "Software Engineer III" is a mid-level grade whatever its description says about years.
TITLE_GRADE = re.compile(r"\b(?:ii|iii|iv|v|2|3|4)\s*$", re.I)
# A bare "junior" is not enough here: senior postings say "mentor junior engineers".
ENTRY_PHRASES = re.compile(
    r"entry[ -]level|\b(?:new|recent|fresh)\s+grad(?:uate)?s?\b|junior\s+(?:position|role|level)"
    r"|no\s+(?:prior\s+|previous\s+)?(?:work\s+)?experience\s+(?:is\s+)?(?:required|needed)"
    r"|ללא\s+ניסיון|ג'וניור|זוטר",
    re.I,
)
# Years count next to "experience" or as a requirement ("3+ years", "at least 2 years"), never in
# a plain "founded 30 years ago".
NUMBER_WORDS = {
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
    "אחת": 1,
    "אחד": 1,
    "שתי": 2,
    "שני": 2,
    "שתיים": 2,
    "שניים": 2,
    "שלוש": 3,
    "שלושה": 3,
    "ארבע": 4,
    "ארבעה": 4,
    "חמש": 5,
    "חמישה": 5,
    "שש": 6,
    "שישה": 6,
    "שבע": 7,
    "שבעה": 7,
    "שמונה": 8,
    "תשע": 9,
    "תשעה": 9,
    "עשר": 10,
    "עשרה": 10,
}
WORD = "|".join(sorted(NUMBER_WORDS, key=len, reverse=True))
SPELLED = re.compile(rf"\b({WORD})(?=[\s-]+(?:\(\d+\)\s*)?(?:years?|yrs?|שנ))", re.I)
SPELLED_HE = re.compile(rf"(?<![֐-׿])({WORD})(?=\s+שנ)")
# Hebrew "two years" and "a year" are single words or have no number.
TWO_YEARS = re.compile(r"שנתיים")
ONE_YEAR = re.compile(
    r"שנה אחת|שנת(?=\s+ניסיון)|(?<=ניסיון)(?:\s+של)?(?:\s+לפחות)?\s+שנה\b"
    r"|\bשנה(?=\s+(?:של\s+)?ניסיון)"
)
A_YEAR = re.compile(
    r"\ba\s+year\b(?=[^.\n]{0,40}?experience)|(?<=experience)[^.\n]{0,30}?\ba\s+year\b", re.I
)
YEARS = (
    re.compile(
        r"(\d{1,2})(?:\s*(?:\+|-|–|to)\s*(\d{1,2}))?\s*\+?\s*(?:years?|yrs?)\b[^.\n]{0,40}?experience",
        re.I,
    ),
    re.compile(
        r"experience[^.\n]{0,30}?(\d{1,2})(?:\s*(?:\+|-|–|to)\s*(\d{1,2}))?\s*\+?\s*(?:years?|yrs?)\b",
        re.I,
    ),
    re.compile(r"(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*\+?\s*שנ(?:ים|ות)\s*(?:של\s*)?ניסיון"),
    re.compile(r"ניסיון[^.\n]{0,20}?(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*\+?\s*שנ"),
    # Requirements often omit the word "experience": "3+ years of ...", "at least 1-2 years of ...".
    re.compile(r"(\d{1,2})\s*\+\s*(?:years?|yrs?)\b", re.I),
    re.compile(
        r"(?:at least|minimum(?: of)?|min\.?|no less than)\s+(\d{1,2})"
        r"(?:\s*(?:-|–|to)\s*(\d{1,2}))?\s*\+?\s*(?:years?|yrs?)\b",
        re.I,
    ),
    re.compile(r"(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*(?:years?|yrs?)\s+(?:of|in|with)\b", re.I),
    re.compile(r"(\d{1,2})\s*\+\s*שנ"),
    re.compile(r"לפחות\s+(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*שנ"),
)
MAX_JUNIOR_YEARS = 2


def plain(description):
    """Posting HTML as text, with spelled-out and one-word Hebrew year counts as digits."""
    value = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", description or "")))
    value = SPELLED.sub(lambda m: str(NUMBER_WORDS[m.group(1).lower()]), value)
    value = SPELLED_HE.sub(lambda m: str(NUMBER_WORDS[m.group(1)]), value)
    value = TWO_YEARS.sub("2 שנים", value)
    value = ONE_YEAR.sub(" 1 שנים", value)
    return A_YEAR.sub(lambda m: re.sub(r"\ba\s+year\b", "1 year", m.group(0), flags=re.I), value)


def years_found(description):
    """Every (low, high) experience mention; a lone number has low == high."""
    value = plain(description)
    found = []
    for pattern in YEARS:
        for match in pattern.finditer(value):
            numbers = [int(number) for number in match.groups() if number]
            if numbers:
                found.append((min(numbers), max(numbers)))
    return found


def strictest_years(description):
    """The mention with the highest minimum, e.g. "3+ years" over "at least 1-2 years"."""
    found = years_found(description)
    return max(found) if found else None


def required_years(description):
    """The minimum years of experience the posting demands, or None when it names none.

    A range such as "1-3 years" demands its low end; with several mentions the
    strictest minimum counts ("3+ years ... at least 1-2 years of AI" needs 3).
    """
    strictest = strictest_years(description)
    return strictest[0] if strictest else None


def experience_label(description):
    """ "2 years" or "1–3 years" as the strictest mention states it, or None."""
    strictest = strictest_years(description)
    if not strictest:
        return None
    low, high = strictest
    amount = str(high) if low == high else f"{low}–{high}"
    return f"{amount} year" if high == 1 else f"{amount} years"


def seniority_of(title, description, job_level=None):
    """Junior needs a signal; a title without a senior word proves nothing."""
    junior = bool(TITLE_JUNIOR.search(title))
    senior = bool(TITLE_SENIOR.search(title))
    if not junior and not senior and not TITLE_GRADE.search(title.split(",")[0].strip()):
        years = required_years(description)
        junior = bool(
            (job_level or "").casefold() == "entry level"
            or ENTRY_PHRASES.search(description or "")
            or (years is not None and years <= MAX_JUNIOR_YEARS)
        )
    return "Junior" if junior and not senior else "Senior" if senior and not junior else None


# The work being searched for: software, DevOps and AI, in English and Hebrew. Indeed also matches
# a keyword anywhere in the text, so the title (or, failing that, the description) must agree.
TOPIC = re.compile(
    r"\b(software|developer|programmer|devops|sre|back-?end|front-?end|full[- ]?stack|ai|ml|llm"
    r"|machine learning|data (?:engineer|scientist))\b"
    r"|תוכנה|תכניתן|תוכניתן|מפתח|מפתחת|פיתוח|דבאופס|ענן|למידת מכונה|בינה מלאכותית"
    r"|בק[- ]?אנד|פרונט[- ]?אנד|פול[- ]?סטאק",
    re.I,
)
# Work that mentions software without being it: testing, SAP, chips, sales.
TITLE_BLOCK = re.compile(
    r"\b(sap|qa|soc|silicon|hardware|rf|sales)\b|בודק|בדיקות|חומרה|מכירות", re.I
)
# Words that show up all over a software posting; a title without a topic word needs plenty.
DESCRIPTION_TOPIC = re.compile(
    r"\b(software|developers?|development|microservices?|api|back-?end|front-?end|cloud|gcp|aws"
    r"|azure|llm|machine learning|generative ai|ai|devops|kubernetes|docker|python|java|sql"
    r"|nosql)\b"
    r"|פיתוח תוכנה|תוכנה|ענן|למידת מכונה|מפתח|תכניתן|תוכניתן|דבאופס",
    re.I,
)
DESCRIPTION_TOPIC_MIN = 8


# A PhD listed as a qualification rules out an entry-level search; "a PhD is a plus" does not.
PHD = re.compile(r"\bph\.?\s?d\b|doctorate|doctoral|דוקטורט|תואר שלישי", re.I)
PHD_OPTIONAL = re.compile(
    r"\b(plus|advantage|advantageous|preferred|desirable|desired|bonus|asset|nice to have"
    r"|welcome|equivalent)\b|יתרון|שווה ערך",
    re.I,
)


def requires_phd(description):
    """True when a PhD is named as a qualification and not only as an advantage."""
    text = plain(description).replace("Ph.D.", "PhD").replace("Ph.D", "PhD")
    for match in PHD.finditer(text):
        around = text[max(0, match.start() - 120) : match.end() + 100]
        if not PHD_OPTIONAL.search(around):
            return True
    return False


def on_topic(title, description):
    """True when the title, or enough of the description, is software, DevOps or AI work."""
    title = title or ""
    if TITLE_BLOCK.search(title):
        return False
    if TOPIC.search(title):
        return True
    return len(DESCRIPTION_TOPIC.findall(plain(description))) >= DESCRIPTION_TOPIC_MIN


def classify(title, description):
    """The first filter that removes a posting, or "match" when none does.

    senior: the title names a senior level. graded: a grade such as III. years: the posting
    asks for more than 2 years. degree: it lists a PhD as a qualification. off_topic: not
    software, DevOps or AI work. A posting that states
    no level and no years is not removed for that: it goes on to the topic check.
    """
    title = title or ""
    if TITLE_SENIOR.search(title):
        return "senior"
    if not TITLE_JUNIOR.search(title):
        if TITLE_GRADE.search(title.split(",")[0].strip()):
            return "graded"
        years = required_years(description)
        if years is not None and years > MAX_JUNIOR_YEARS:
            return "years"
    if requires_phd(description):
        return "degree"
    return "match" if on_topic(title, description) else "off_topic"


def to_job(site, row):
    """None when the row lacks a title or a posting link; missing fields stay unknown."""
    title, url = text(row.get("title")), web_url(row.get("job_url"))
    if not title or not url:
        return None
    description = text(row.get("description"))
    seniority = seniority_of(title, description, text(row.get("job_level")))
    types = [JOB_TYPES.get(part.strip()) for part in str(row.get("job_type") or "").split(",")]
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
        description=description,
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
    experience = {key: experience_label(job.description) for key, job in jobs.items()}
    return {
        "summary": summary,
        "identities": list(jobs),
        "experience": experience,
        "relevant": {
            key: classify(job.title, job.description) == "match" for key, job in jobs.items()
        },
        "failures": failures,
    }


FUNNEL_STAGES = ("senior", "graded", "years", "degree", "off_topic", "match")
FUNNEL_SAMPLE = 40


def funnel(database, source=None, hours=24):
    """How many saved postings each filter removes, counted from what is stored now.

    source limits the count to one board; None counts Indeed and LinkedIn together.
    hours limits the count to postings last seen that recently; 0 counts everything saved.
    """
    since = (datetime.now(UTC) - timedelta(hours=hours)).isoformat() if hours else ""
    counts = dict.fromkeys(FUNNEL_STAGES, 0)
    samples = {stage: [] for stage in FUNNEL_STAGES}
    newest = None
    total = 0
    rows = [row for site in ([source] if source else SITES) for row in database.jobs(source=site)]
    for row in sorted(rows, key=lambda row: row["last_seen"], reverse=True):
        if row["last_seen"] < since:
            continue
        total += 1
        newest = max(newest or row["last_seen"], row["last_seen"])
        stage = classify(row["title"], row["description"])
        counts[stage] += 1
        if len(samples[stage]) < FUNNEL_SAMPLE:
            samples[stage].append(
                {
                    "identity": row["identity"],
                    "source": row["source"],
                    "title": row["title"],
                    "company": row["company"],
                    "experience": experience_label(row["description"]),
                    "junior": seniority_of(row["title"], row["description"]) == "Junior",
                    "job_url": row["job_url"],
                }
            )
    return {
        "source": source,
        "hours": hours,
        "total": total,
        "newest_seen": newest,
        "counts": counts,
        "samples": samples,
        "limit": 2,
    }
