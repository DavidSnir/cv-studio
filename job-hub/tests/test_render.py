import httpx
import pytest

from job_hub.models import DiscoveryError
from job_hub.render import renderer

BOARD = "https://www.comeet.com/jobs/Fictional/AA.123"
URL = BOARD + "/junior-devops/BB.456"


def test_optional_renderer_uses_only_mock_get_requests_and_blocks_posts_and_other_hosts(
    fetcher_factory, adapter
):
    pytest.importorskip("playwright.sync_api")
    requests = []
    html = (
        """<html><body><script>
        fetch('/submit', {method: 'POST', body: 'synthetic-do-not-transmit'}).catch(() => {});
        fetch('https://untrusted.example/private').catch(() => {});
        setTimeout(() => {
            const a = document.createElement('a');
            a.href = '"""
        + URL
        + """'; a.textContent = 'Fictional job';
            document.body.append(a);
        }, 50);
    </script></body></html>"""
    )

    def handler(request):
        requests.append((request.method, request.url.host, request.url.path))
        assert request.method == "GET" and request.url.host == "www.comeet.com"
        assert request.url.path != "/submit"
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return httpx.Response(200, text=html, headers={"Content-Type": "text/html"})

    fetcher = fetcher_factory(handler)
    try:
        page = renderer(fetcher)(BOARD)
    except DiscoveryError as error:
        if str(error) == "browser_unavailable":
            pytest.skip("Install optional bundled Chromium to exercise synthetic rendering")
        raise
    assert adapter.board_links(page.html, page.url)[0].url == URL
    assert len(requests) == 2  # robots + document; POST and unrelated host never hit the transport.
