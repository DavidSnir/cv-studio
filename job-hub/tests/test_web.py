import gzip

import httpx
import pytest

from job_hub.models import DiscoveryError
from job_hub.web import RobotsPolicy, clean_url

URL = "https://www.comeet.com/jobs/Fictional/AA.123/junior-devops/BB.456"


def test_robots_wildcards_end_anchor_allow_precedence_and_agent_specificity():
    policy = RobotsPolicy("User-agent: *\nDisallow: *?s=*\nDisallow: /jobs/\nAllow: /jobs/open$\n")
    assert not policy.allows(URL)
    assert policy.allows("https://www.comeet.com/jobs/open")
    assert not policy.allows("https://www.comeet.com/jobs/open/extra")
    assert not policy.allows("https://www.comeet.com/other?s=query")
    policy = RobotsPolicy(
        "User-agent: *\nDisallow: /\nUser-agent: ComeetJobDiscovery\nAllow: /jobs\n"
    )
    assert policy.allows(URL)


def test_fetch_checks_robots_and_does_not_send_search_credentials(fetcher_factory):
    paths = []

    def handler(request):
        paths.append(request.url.path)
        assert "X-API-KEY" not in request.headers
        if request.url.path == "/robots.txt":
            return httpx.Response(200, text="User-agent: *\nDisallow: /private")
        return httpx.Response(
            200, text="<h1>Public role</h1>", headers={"Content-Type": "text/html"}
        )

    fetcher = fetcher_factory(handler)
    assert fetcher.fetch(URL).html == "<h1>Public role</h1>"
    assert paths == ["/robots.txt", "/jobs/Fictional/AA.123/junior-devops/BB.456"]


def test_streamed_compressed_html_is_decoded_exactly_once(fetcher_factory):
    def handler(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(
            200,
            content=gzip.compress(b"<h1>Fictional</h1>"),
            headers={"Content-Type": "text/html", "Content-Encoding": "gzip"},
        )

    assert fetcher_factory(handler).fetch(URL).html == "<h1>Fictional</h1>"


@pytest.mark.parametrize("status", [301, 401, 403, 429, 500])
def test_robots_restrictions_and_errors_fail_closed(fetcher_factory, status):
    fetcher = fetcher_factory(lambda _: httpx.Response(status), max_requests=3)
    with pytest.raises(DiscoveryError):
        fetcher.fetch(URL)
    assert fetcher.request_count <= 3


def test_disallowed_pages_are_never_requested(fetcher_factory):
    paths = []

    def handler(request):
        paths.append(request.url.path)
        return httpx.Response(200, text="User-agent: *\nDisallow: /jobs")

    with pytest.raises(DiscoveryError, match="robots_disallowed"):
        fetcher_factory(handler).fetch(URL)
    assert paths == ["/robots.txt"]


def test_redirect_to_another_host_is_rejected_before_request(fetcher_factory):
    def handler(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(302, headers={"Location": "https://untrusted.example/private"})

    with pytest.raises(DiscoveryError, match="host_not_allowed"):
        fetcher_factory(handler).fetch(URL)


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1",
        "https://127.0.0.1/private",
        "https://user:password@www.comeet.com/jobs/x",
        "javascript:alert(1)",
        "https://localhost/jobs",
    ],
)
def test_unsafe_destinations_fail_without_network(url):
    with pytest.raises(DiscoveryError):
        clean_url(url)


def test_url_cleanup_never_retains_secret_query_values():
    assert clean_url(URL + "?token=secret&utm_source=test#apply") == URL
