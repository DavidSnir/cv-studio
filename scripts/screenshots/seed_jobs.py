"""Synthetic jobs for the documentation screenshots. Invented companies; no network, no real data.

Usage: python seed_jobs.py <jobs.sqlite3> <studio.sqlite3>
"""

import sys
from pathlib import Path

from job_hub.database import Database
from job_hub.models import Job

JOBS = [
    ("Fictional Labs", "Junior DevOps Engineer", "Haifa", "Junior", "created", "2026-12-01", None),
    ("Northwind Systems", "Junior Data Analyst", "Tel Aviv", "Junior", "applied", "2026-12-03", "Applied through the careers page"),
    ("Contoso Robotics", "QA Automation Engineer", "Herzliya", "Junior", "interview", "2026-12-05", "Phone screen booked"),
    ("Tailspin Health", "Customer Success Associate", "Remote", "Entry", "rejected", "2026-12-07", None),
    ("Adventure Works", "Junior Backend Developer", "Jerusalem", "Junior", "interested", "2026-12-08", None),
    ("Litware Cloud", "Platform Engineer, Early Career", "Tel Aviv", "Junior", None, None, None),
    ("Wingtip Analytics", "Research Assistant", "Haifa", "Entry", None, None, None),
    ("Fabrikam Labs", "Junior Site Reliability Engineer", "Remote", "Junior", None, None, None),
    ("Proseware", "Support Engineer", "Netanya", "Junior", None, None, None),
    ("Woodgrove Bio", "Lab Data Coordinator", "Rehovot", "Entry", None, None, None),
]


BOARD_JOBS = [
    ("indeed", "Northwind Systems", "Junior Software Engineer", "Tel Aviv"),
    ("indeed", "Contoso Robotics", "Junior DevOps Engineer", "Herzliya"),
    ("indeed", "Litware Cloud", "Junior AI Engineer", "Haifa"),
    ("indeed", "Proseware", "Junior Python Developer", "Netanya"),
    ("linkedin", "Fabrikam Labs", "Junior Software Developer", "Remote"),
    ("linkedin", "Wingtip Analytics", "Junior Data Engineer", "Tel Aviv"),
    ("linkedin", "Adventure Works", "Junior Backend Engineer", "Jerusalem"),
]


def main(jobs_path, studio_path):
    database = Database(Path(jobs_path), studio=Path(studio_path))
    for number, (company, title, location, seniority, status, day, note) in enumerate(JOBS, 1):
        slug = title.lower().replace(" ", "-").replace(",", "")
        url = f"https://www.comeet.com/jobs/{company.split()[0]}/AA.{number:03d}/{slug}/BB.{number:03d}"
        key, _ = database.save_job(
            Job(
                source="comeet", title=title, job_url=url, external_id=f"BB.{number:03d}",
                company_scope=f"AA.{number:03d}", company=company, location=f"{location}, IL",
                seniority=seniority, employment_type="FULL_TIME",
                description=f"<p>Synthetic example posting for {title} at {company}.</p>",
                requirements="<p>Synthetic example: Python, SQL, clear written communication.</p>",
                apply_url=url + "#apply",
            )
        )
        if status:
            database.track(key, status, day, note)
    for number, (source, company, title, location) in enumerate(BOARD_JOBS, 1):
        database.save_job(
            Job(
                source=source, title=title, job_url=f"https://{source}.example.invalid/job/{number}",
                external_id=f"{source}-{number}", company=company, location=f"{location}, IL",
                seniority="Junior", description=f"Synthetic example posting for {title}.",
                requirements="Synthetic example: Python, Git, teamwork.",
                apply_url=f"https://{source}.example.invalid/job/{number}/apply",
            )
        )
    database.close()


if __name__ == "__main__":
    main(*sys.argv[1:3])
