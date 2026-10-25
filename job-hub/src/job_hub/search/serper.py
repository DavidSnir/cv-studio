import re
import time
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime

import httpx

from job_hub.models import DiscoveryError, SearchPage, SearchResult

ENDPOINT = "https://google.serper.dev/search"


@dataclass
class SearchUsage:
    request_attempts: int = 0
    successful_responses: int = 0
    reported_credits: float = 0
    responses_without_credit_count: int = 0
    uncertain_requests: int = 0


class SerperSearchClient:
    """One bounded search budget, including retries. No credentials in errors or repr."""

    def __init__(
        self,
        api_key: str,
        client: httpx.Client,
        *,
        max_requests: int = 18,
        interval: float = 1,
        retries: int = 2,
        timeout: float = 20,
        sleep=time.sleep,
        clock=time.monotonic,
    ):
        if not api_key.strip():
            raise DiscoveryError("serper_key_missing")
        if not 1 <= max_requests <= 200 or not 0 <= retries <= 5 or interval < 0:
            raise DiscoveryError("invalid_search_limits")
        self._key, self._client = api_key, client
        self.max_requests, self.interval, self.retries, self.timeout = (
            max_requests,
            interval,
            retries,
            timeout,
        )
        self.sleep, self.clock, self.next_request = sleep, clock, 0.0
        self.usage = SearchUsage()

    def usage_dict(self):
        return asdict(self.usage)

    def search(
        self,
        query: str,
        *,
        country="il",
        language="en",
        pages=1,
        results_per_page=10,
        max_results=30,
    ):
        if (
            not query.strip()
            or len(query) > 1000
            or not 1 <= pages <= 10
            or not 1 <= results_per_page <= 100
            or not 1 <= max_results <= 1000
            or not re.fullmatch(r"[a-zA-Z]{2}", country)
            or not re.fullmatch(r"[a-zA-Z-]{2,12}", language)
        ):
            raise DiscoveryError("invalid_search_options")
        returned = 0
        seen_pages = set()
        for page in range(1, pages + 1):
            data = self._request(
                {
                    "q": query,
                    "gl": country.lower(),
                    "hl": language.lower(),
                    "page": page,
                    "num": results_per_page,
                }
            )
            rows = data.get("organic")
            if not isinstance(rows, list):
                raise DiscoveryError("serper_response_layout_unknown")
            results = []
            for index, row in enumerate(rows):
                if (
                    not isinstance(row, dict)
                    or not isinstance(row.get("link"), str)
                    or not isinstance(row.get("title"), str)
                ):
                    raise DiscoveryError("serper_result_invalid")
                position = row.get("position", index + 1)
                results.append(
                    SearchResult(
                        row["title"],
                        row["link"],
                        row.get("snippet") if isinstance(row.get("snippet"), str) else None,
                        query,
                        page,
                        position if type(position) is int and position > 0 else index + 1,
                    )
                )
            fingerprint = tuple(item.url for item in results)
            if fingerprint and fingerprint in seen_pages:
                raise DiscoveryError("serper_repeated_page")
            seen_pages.add(fingerprint)
            limited = results[: max_results - returned]
            reason = None
            if not results:
                reason = "empty_results"
            elif returned + len(limited) >= max_results:
                reason = "result_limit_reached"
            elif len(results) < results_per_page:
                reason = "short_page"
            elif page == pages:
                reason = "page_limit_reached"
            yield SearchPage(query, page, limited, reason)
            returned += len(limited)
            if not results or returned >= max_results or len(results) < results_per_page:
                break

    def _request(self, payload):
        for attempt in range(self.retries + 1):
            if self.usage.request_attempts >= self.max_requests:
                raise DiscoveryError("serper_request_budget_exhausted")
            self.sleep(max(0, self.next_request - self.clock()))
            self.usage.request_attempts += 1
            self.next_request = self.clock() + self.interval
            response = None
            try:
                response = self._client.post(
                    ENDPOINT,
                    headers={"X-API-KEY": self._key},
                    json=payload,
                    timeout=self.timeout,
                    follow_redirects=False,
                )
            except httpx.TransportError:
                # The server might have processed a timed-out POST. A retry may spend credits.
                self.usage.uncertain_requests += 1
                code = "serper_network_error"
            else:
                if response.is_success:
                    self.usage.successful_responses += 1
                    if len(response.content) > 2_000_000:
                        self.usage.responses_without_credit_count += 1
                        raise DiscoveryError("serper_response_too_large")
                    try:
                        data = response.json()
                        if not isinstance(data, dict):
                            raise ValueError
                    except ValueError:
                        self.usage.responses_without_credit_count += 1
                        raise DiscoveryError("serper_response_invalid") from None
                    credits = data.get("credits")
                    if type(credits) in {int, float} and 0 <= credits < 1_000_000:
                        self.usage.reported_credits += credits
                    else:
                        self.usage.responses_without_credit_count += 1
                    return data
                if response.status_code in {401, 403}:
                    raise DiscoveryError("serper_authorization_failed")
                if response.status_code not in {429, 500, 502, 503, 504}:
                    raise DiscoveryError("serper_request_rejected")
                code = (
                    "serper_rate_limited" if response.status_code == 429 else "serper_unavailable"
                )
            if attempt == self.retries:
                raise DiscoveryError(code)
            delay = 2**attempt
            if response is not None and response.headers.get("Retry-After"):
                try:
                    value = response.headers["Retry-After"]
                    delay = max(
                        delay,
                        float(value)
                        if value.isdigit()
                        else (parsedate_to_datetime(value) - datetime.now(UTC)).total_seconds(),
                    )
                except (ValueError, TypeError, OverflowError):
                    pass
            if delay > 60:
                raise DiscoveryError("serper_retry_after_too_long")
            self.sleep(delay)
