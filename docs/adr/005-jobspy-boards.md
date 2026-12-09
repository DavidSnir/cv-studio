# ADR 005: Indeed and LinkedIn search through JobSpy

- Status: accepted (2026-11-30, user decision)
- Code: `job-hub/src/job_hub/boards.py`

## Context

Job Hub searched Comeet only: Serper for discovery, then its own fetcher with robots.txt checks and
a host allow-list. It was written without JobSpy. The user asked to add Indeed and LinkedIn with
[JobSpy](https://github.com/speedyapply/JobSpy) (`python-jobspy`).

## Decision

- A second, separate search in CV Preview. The Comeet search is unchanged.
- Web UI only for now: Telegram digests and `/digest` stay Comeet-only.
- Indeed and LinkedIn, run only when the user presses the button: no login, no proxies, no automatic
  retry, at most 25 results per site. Indeed uses its Israel site.

## Consequences

- Both sites' terms prohibit automated access. JobSpy calls Indeed's mobile-app API and LinkedIn's
  logged-out pages while presenting itself as an app or browser. It does not go through
  `PublicFetcher`, so this path has no robots.txt check, host allow-list, or request budget.
  This is an exception for these two sites only.
- Either site may rate-limit or block the computer, or change and break the library. Each site is
  searched separately and a failure is reported without losing the other's results.
- Results share the saved-jobs database, labelled by source. Applying through CV Studio stays
  Comeet-only.
- The same job found on two sites is saved twice; titles are never merged.

## Update (2026-12-07, user decision)

The Telegram watch searches both sites without a button press: Indeed every 10 minutes by default,
LinkedIn once an hour with the single search "Junior" over the past 24 hours. This replaces the "Web
UI only" and "only when the user presses the button" points above; no login, proxies or retries still
apply. LinkedIn answered `429` to a test on this date.
