"""Optional, explicitly selected read-only rendering after HTTP extraction fails."""

from urllib.parse import urlsplit

from job_hub.models import DiscoveryError
from job_hub.web import PublicPage

STATIC_HOSTS = frozenset({"code.jquery.com", "maxcdn.bootstrapcdn.com", "cdnjs.cloudflare.com"})


def renderer(fetcher):
    def render(url):
        # Deferred import: normal CLI use and tests do not need a browser installation.
        try:
            from playwright.sync_api import Error, TimeoutError, sync_playwright
        except ImportError:
            raise DiscoveryError("optional_browser_not_installed") from None
        fetcher.allowed(url)
        original_hosts = fetcher.allowed_hosts
        blocked = set()
        with sync_playwright() as playwright:
            try:
                browser = playwright.chromium.launch(headless=True)
            except Error:
                raise DiscoveryError("browser_unavailable") from None
            try:
                context = browser.new_context(accept_downloads=False, service_workers="block")
                context.route_web_socket("**/*", lambda socket: socket.close())

                def route_request(route):
                    request = route.request
                    host = urlsplit(request.url).hostname
                    if (
                        request.method not in {"GET", "HEAD"}
                        or request.resource_type
                        not in {"document", "script", "stylesheet", "xhr", "fetch"}
                        or host not in original_hosts | STATIC_HOSTS
                        or "_Incapsula_Resource" in request.url
                        or (request.is_navigation_request() and host not in original_hosts)
                    ):
                        blocked.add(host or "unsupported")
                        route.abort()
                        return
                    try:
                        fetcher.allowed_hosts = original_hosts | STATIC_HOSTS
                        delay = fetcher.allowed(request.url)
                        response = fetcher._get(request.url, delay)
                        # Only public GET response bytes; no request body, credential headers,
                        # candidate data, browser-cookie forwarding, or arbitrary redirects.
                        route.fulfill(
                            status=response.status_code,
                            headers=dict(response.headers),
                            body=response.content,
                        )
                    except DiscoveryError:
                        blocked.add(host)
                        route.abort()
                    finally:
                        fetcher.allowed_hosts = original_hosts

                context.route("**/*", route_request)
                page = context.new_page()
                try:
                    page.goto(url, wait_until="domcontentloaded", timeout=60_000)
                    page.wait_for_function(
                        r"""() => {
                        const links = [...document.querySelectorAll('a[href]')];
                        const pattern = /\/(?:jobs|careers)\/[^/]+\/[^/]+\/[^/]+/;
                        const jobs = links.some(a => pattern.test(a.href));
                        const content = document.querySelector(
                            '[itemprop="description"], [data-qa="job-description"], ' +
                            '[data-qa="position-description"], .position-description');
                        return jobs || (content && content.textContent.trim().length > 30);
                    }""",
                        timeout=20_000,
                    )
                except TimeoutError:
                    raise DiscoveryError("render_content_unavailable") from None
                if urlsplit(page.url).hostname not in original_hosts:
                    raise DiscoveryError("render_navigation_restricted")
                html = page.content()
                if len(html) > 3_000_000:
                    raise DiscoveryError("render_content_too_large")
                return PublicPage(page.url, html)
            except Error:
                raise DiscoveryError("render_failed") from None
            finally:
                fetcher.allowed_hosts = original_hosts
                browser.close()

    return render
