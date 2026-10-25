import json

import httpx
import pytest

from job_hub.models import DiscoveryError
from job_hub.search.serper import ENDPOINT, SerperSearchClient


def client(handler, **options):
    return SerperSearchClient(
        "synthetic-secret",
        httpx.Client(transport=httpx.MockTransport(handler)),
        sleep=lambda _: None,
        interval=0,
        **options,
    )


def test_search_sends_fixed_credentials_and_normalizes_paginated_results():
    requests = []

    def handler(request):
        assert str(request.url) == ENDPOINT
        assert request.headers["X-API-KEY"] == "synthetic-secret"
        body = json.loads(request.content)
        requests.append(body)
        return httpx.Response(
            200,
            json={
                "credits": 1,
                "organic": [
                    {
                        "title": "Fictional role",
                        "link": f"https://www.comeet.com/jobs/A/AA.123/BB.{body['page']}00",
                        "snippet": "Fictional snippet",
                        "position": 1,
                    }
                ],
            },
        )

    search = client(handler)
    pages = list(
        search.search(
            "arbitrary query",
            country="IL",
            language="en",
            pages=3,
            results_per_page=1,
            max_results=2,
        )
    )
    assert [item.page for item in pages] == [1, 2]
    assert pages[0].results[0].query == "arbitrary query"
    assert pages[0].results[0].position == 1
    assert requests[0] == {"q": "arbitrary query", "gl": "il", "hl": "en", "page": 1, "num": 1}
    assert search.usage.request_attempts == 2
    assert search.usage.reported_credits == 2


def test_retry_429_respects_guidance_and_includes_retries_in_budget():
    responses = iter(
        [
            httpx.Response(429, headers={"Retry-After": "4"}),
            httpx.Response(200, json={"organic": [], "credits": 1}),
        ]
    )
    search = client(lambda _: next(responses), max_requests=2)
    sleeps = []
    search.sleep = sleeps.append
    assert list(search.search("test"))[0].results == []
    assert 4 in sleeps
    assert search.usage.request_attempts == 2
    assert search.usage.successful_responses == 1


def test_exponential_backoff_stops_at_total_request_budget():
    search = client(lambda _: httpx.Response(503), max_requests=2)
    sleeps = []
    search.sleep = sleeps.append
    with pytest.raises(DiscoveryError, match="budget_exhausted"):
        list(search.search("test"))
    assert search.usage.request_attempts == 2
    assert 1 in sleeps and 2 in sleeps


def test_timeout_is_uncertain_credit_usage_not_zero_spend():
    search = client(
        lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("secret-body", request=request)),
        retries=0,
    )
    with pytest.raises(DiscoveryError, match="network_error") as error:
        list(search.search("test"))
    assert "secret-body" not in str(error.value)
    assert search.usage.uncertain_requests == 1


@pytest.mark.parametrize("status", [301, 400, 401, 403, 404])
def test_redirects_and_permanent_errors_are_not_retried_or_reflected(status):
    search = client(
        lambda _: httpx.Response(
            status,
            headers={"Location": "https://evil.example"},
            text="synthetic-secret private upstream body",
        )
    )
    with pytest.raises(DiscoveryError) as error:
        list(search.search("test"))
    assert search.usage.request_attempts == 1
    assert "synthetic-secret" not in str(error.value)
    assert "private upstream" not in str(error.value)


@pytest.mark.parametrize("data", [{}, {"organic": "bad"}, {"organic": [{"title": "No URL"}]}])
def test_unknown_layout_is_not_a_successful_empty_search(data):
    search = client(lambda _: httpx.Response(200, json=data))
    with pytest.raises(DiscoveryError):
        list(search.search("test"))
    assert search.usage.successful_responses == 1
    assert search.usage.responses_without_credit_count == 1


def test_repeated_page_is_explicit_not_an_infinite_loop():
    search = client(
        lambda _: httpx.Response(
            200,
            json={
                "organic": [
                    {"title": "Same result", "link": "https://www.comeet.com/jobs/A/AA.123/BB.456"}
                ]
            },
        )
    )
    with pytest.raises(DiscoveryError, match="repeated_page"):
        list(search.search("test", pages=3, results_per_page=1))
    assert search.usage.request_attempts == 2


def test_rate_limiter_paces_even_successful_requests():
    now, sleeps = [0], []

    def sleep(seconds):
        now[0] += seconds
        sleeps.append(seconds)

    search = client(lambda _: httpx.Response(200, json={"organic": []}))
    search.clock, search.sleep, search.interval = lambda: now[0], sleep, 2
    list(search.search("one"))
    list(search.search("two"))
    assert sleeps == [0, 2]


def test_missing_key_never_sends_request():
    with pytest.raises(DiscoveryError, match="key_missing"):
        SerperSearchClient("", httpx.Client())


def test_long_retry_guidance_defers_instead_of_retrying_early():
    search = client(lambda _: httpx.Response(429, headers={"Retry-After": "120"}))
    with pytest.raises(DiscoveryError, match="retry_after_too_long"):
        list(search.search("test"))
    assert search.usage.request_attempts == 1
