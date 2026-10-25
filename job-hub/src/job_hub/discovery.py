from dataclasses import asdict, replace

from job_hub.models import DiscoveryError, JobSourceAdapter, SearchPage, SearchResult
from job_hub.web import clean_url


def relevance(job, keywords):
    """Ranking only. Unknown seniority never discards a posting."""
    title = job["title"].casefold()
    terms = [
        term for term in keywords.casefold().split() if term not in {"junior", "entry", "level"}
    ]
    score = sum(10 for term in terms if term in title)
    if "devops" in terms:
        score += sum(3 for term in ("cloud", "infrastructure", "platform") if term in title)
    if "junior" in keywords.casefold():
        score += 5 if job["seniority"] == "Junior" else -10 if job["seniority"] == "Senior" else 0
    return score


class Discovery:
    """The orchestration seam: adapters vary without changing search or persistence."""

    def __init__(
        self,
        database,
        fetcher,
        adapter: JobSourceAdapter,
        *,
        renderer=None,
        max_jobs=100,
        max_boards=10,
    ):
        if not 1 <= max_jobs <= 1000 or not 0 <= max_boards <= 100:
            raise DiscoveryError("invalid_discovery_limits")
        self.database, self.fetcher, self.adapter = database, fetcher, adapter
        self.renderer, self.max_jobs, self.max_boards = renderer, max_jobs, max_boards

    def search(
        self,
        search_client,
        keywords,
        *,
        country="il",
        language="en",
        pages=1,
        max_results=30,
        results_per_page=10,
        query_limit=None,
    ):
        queries = self.adapter.queries(keywords)
        if query_limit is not None:
            queries = queries[:query_limit]
        query_reports = []

        def page_stream(failures):
            for query in queries:
                before = search_client.usage.request_attempts
                report = {"query": query, "pages_received": 0, "error_code": None}
                try:
                    for page in search_client.search(
                        query,
                        country=country,
                        language=language,
                        pages=pages,
                        max_results=max_results,
                        results_per_page=results_per_page,
                    ):
                        report["pages_received"] += 1
                        report["stop_reason"] = page.stop_reason
                        yield page
                except DiscoveryError as error:
                    report["error_code"] = str(error)
                    failures.append({"stage": "search", "query": query, "code": str(error)})
                    if str(error) in {
                        "serper_request_budget_exhausted",
                        "serper_authorization_failed",
                    }:
                        break
                finally:
                    report["request_attempts"] = search_client.usage.request_attempts - before
                    query_reports.append(report)

        return self._run(
            keywords,
            page_stream,
            search_client=search_client,
            query_count=len(queries),
            query_reports=query_reports,
        )

    def inspect(self, url):
        candidate = self.adapter.classify(url)
        if candidate.kind == "unrelated":
            raise DiscoveryError("unsupported_source_url")
        result = SearchResult("", candidate.url, None, "public-url-check", 1, 1)
        return self._run(
            "public-url-check",
            lambda _: iter([SearchPage(result.query, 1, [result])]),
            kind="inspect",
        )

    def _run(
        self,
        keywords,
        page_stream,
        *,
        search_client=None,
        query_count=0,
        kind="search",
        query_reports=None,
    ):
        run_id = self.database.begin_run(keywords, kind)
        failures, candidates, cache, board_cache, seen_jobs = [], {}, {}, {}, set()
        new, updated, google_results, boards, board_links, pages_read = 0, 0, 0, 0, 0, 0
        limits = set()
        try:
            for page in page_stream(failures):
                pages_read += 1
                if page.stop_reason in {"page_limit_reached", "result_limit_reached"}:
                    limits.add(page.stop_reason)
                for result in page.results:
                    candidate = self.adapter.classify(result.url)
                    try:
                        safe_result = replace(result, url=clean_url(result.url))
                    except DiscoveryError:
                        safe_result = replace(result, url="[unsupported URL]")
                    result_id = self.database.raw_result(run_id, safe_result, candidate.kind)
                    google_results += kind == "search"
                    if candidate.kind == "unrelated":
                        continue
                    try:
                        if candidate.kind == "board":
                            if candidate.url not in board_cache:
                                if boards >= self.max_boards:
                                    limits.add("board_limit_reached")
                                    raise DiscoveryError("board_limit_reached")
                                boards += 1
                                try:
                                    public = self.fetcher.fetch(candidate.url)
                                    try:
                                        links = self.adapter.board_links(public.html, public.url)
                                    except DiscoveryError as error:
                                        if (
                                            str(error) == "board_requires_rendering"
                                            and self.renderer
                                        ):
                                            public = self.renderer(public.url)
                                            links = self.adapter.board_links(
                                                public.html, public.url
                                            )
                                        else:
                                            raise
                                    board_cache[candidate.url] = links
                                except DiscoveryError as error:
                                    board_cache[candidate.url] = error
                            links = board_cache[candidate.url]
                            if isinstance(links, DiscoveryError):
                                raise links
                            board_links += len(links)
                        else:
                            links = [candidate]
                        for link in links:
                            candidates[link.url] = asdict(link)
                            if link.url not in cache:
                                if len(cache) >= self.max_jobs:
                                    limits.add("job_limit_reached")
                                    continue
                                try:
                                    cache[link.url] = self._extract(link)
                                except DiscoveryError as error:
                                    cache[link.url] = error
                            job = cache[link.url]
                            if isinstance(job, DiscoveryError):
                                failures.append(
                                    {
                                        "stage": "extraction",
                                        "url": link.url,
                                        "query": result.query,
                                        "code": str(job),
                                    }
                                )
                                self.database.result_failure(result_id, str(job))
                                continue
                            identity, created = self.database.save_job(job, result_id)
                            if identity not in seen_jobs:
                                new += created
                                updated += not created
                                seen_jobs.add(identity)
                    except DiscoveryError as error:
                        failures.append(
                            {
                                "stage": "board",
                                "url": candidate.url,
                                "query": result.query,
                                "code": str(error),
                            }
                        )
                        self.database.result_failure(result_id, str(error))
        except KeyboardInterrupt:
            limits.add("interrupted")
        finally:
            usage = search_client.usage_dict() if search_client else {}
            summary = {
                "run_id": run_id,
                "queries_planned": query_count,
                "queries_executed": sum(
                    report["request_attempts"] > 0 for report in query_reports or []
                ),
                "queries": query_reports or [],
                "search_pages_received": pages_read if kind == "search" else 0,
                "google_results_retrieved": google_results,
                "company_boards_checked": boards,
                "board_links_found": board_links,
                "distinct_posting_urls": len(candidates),
                "valid_jobs_extracted": len(seen_jobs),
                "new_jobs_added": new,
                "existing_jobs_updated": updated,
                "failed_extractions": sum(item["stage"] != "search" for item in failures),
                "failures": len(failures),
                "limits": sorted(limits),
                "serper": usage,
                "public_http_requests": self.fetcher.request_count,
                "complete_market": False,
                "status": "partial" if failures or limits else "completed",
            }
            self.database.finish_run(run_id, summary)
        jobs = self.database.jobs(run_id=run_id)
        for job in jobs:
            job["relevance"] = relevance(job, keywords)
        jobs.sort(key=lambda job: job["relevance"], reverse=True)
        return {
            "summary": summary,
            "jobs": jobs,
            "discovered_postings": list(candidates.values()),
            "failures": failures,
        }

    def _extract(self, candidate):
        page = self.fetcher.fetch(candidate.url)
        final = self.adapter.classify(page.url)
        if final.kind != "job" or (
            candidate.external_id
            and (
                final.external_id != candidate.external_id
                or final.company_scope != candidate.company_scope
            )
        ):
            raise DiscoveryError("posting_redirect_identity_changed")
        try:
            return self.adapter.extract(page.html, final)
        except DiscoveryError as error:
            if str(error) != "posting_requires_rendering" or not self.renderer:
                raise
            page = self.renderer(page.url)
            rendered = self.adapter.classify(page.url)
            if rendered != final:
                raise DiscoveryError("posting_redirect_identity_changed") from None
            return self.adapter.extract(page.html, rendered)

    def refresh(self):
        results = []
        saved_jobs = self.database.jobs(source=self.adapter.source)
        run_id = self.database.begin_run("saved-posting-refresh", kind="refresh")
        for saved in saved_jobs[: self.max_jobs]:
            try:
                candidate = self.adapter.classify(saved["job_url"])
                job = self._extract(candidate)
                self.database.save_job(job)
                results.append({"identity": saved["identity"], "status": "unverified"})
            except DiscoveryError as error:
                if str(error) == "posting_unavailable":
                    self.database.mark_unavailable(saved["identity"])
                else:
                    self.database.mark_checked(saved["identity"])
                results.append({"identity": saved["identity"], "code": str(error)})
        report = {
            "run_id": run_id,
            "checked": len(results),
            "total_saved_jobs": len(saved_jobs),
            "results": results,
            "complete_market": False,
            "limits": ["job_limit_reached"] if len(saved_jobs) > self.max_jobs else [],
            "public_http_requests": self.fetcher.request_count,
        }
        self.database.finish_run(run_id, report)
        return report
