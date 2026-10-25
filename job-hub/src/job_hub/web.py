"""Bounded public HTTP retrieval. No search credentials, accounts, or submission methods."""

import ipaddress
import re
import socket
import time
from dataclasses import dataclass
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit

import httpx

from job_hub.models import DiscoveryError

USER_AGENT = "ComeetJobDiscovery/0.1"
SENSITIVE = {"token", "access_token", "api_key", "key", "signature", "authorization"}


def clean_url(value: str) -> str:
    try:
        parts = urlsplit(value)
        if (
            parts.scheme != "https"
            or not parts.hostname
            or parts.username
            or parts.password
            or parts.port not in {None, 443}
            or len(value) > 4000
            or any(ord(char) < 33 for char in value)
        ):
            raise ValueError
        host = parts.hostname.lower()
        if host == "localhost" or host.endswith((".local", ".localhost")):
            raise ValueError
        try:
            if not ipaddress.ip_address(host).is_global:
                raise DiscoveryError("non_public_url")
        except ValueError:
            pass
        query = urlencode(
            [
                (key, val)
                for key, val in parse_qsl(parts.query)
                if not key.lower().startswith("utm_")
                and key.lower() not in (SENSITIVE | {"gclid", "fbclid"})
            ]
        )
        return urlunsplit(("https", host, parts.path or "/", query, ""))
    except (ValueError, TypeError, AttributeError):
        raise DiscoveryError("unsupported_url") from None


def public_host(host: str):
    try:
        addresses = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        if not addresses or any(
            not ipaddress.ip_address(item[4][0]).is_global for item in addresses
        ):
            raise DiscoveryError("non_public_host")
    except OSError:
        raise DiscoveryError("dns_failed") from None


@dataclass(frozen=True)
class PublicPage:
    url: str
    html: str


class RobotsPolicy:
    """Longest matching agent and Allow/Disallow rule; wildcard and end-anchor support."""

    def __init__(self, body: str):
        groups, agents, rules = [], [], []
        directives = False
        for raw in body.splitlines():
            line = raw.split("#", 1)[0].strip()
            if ":" not in line:
                continue
            key, value = (part.strip() for part in line.split(":", 1))
            key = key.lower()
            if key == "user-agent":
                if directives:
                    groups.append((agents, rules))
                    agents, rules, directives = [], [], False
                agents.append(value.lower())
            elif agents:
                directives = True
                rules.append((key, value))
        groups.append((agents, rules))
        matching = [
            (len(agent) if agent != "*" else 0, entries)
            for names, entries in groups
            for agent in names
            if agent == "*" or agent in USER_AGENT.lower()
        ]
        maximum = max((length for length, _ in matching), default=-1)
        self.rules = [
            entry for length, entries in matching if length == maximum for entry in entries
        ]
        delays = []
        for key, value in self.rules:
            if key == "crawl-delay":
                try:
                    delays.append(float(value))
                except ValueError:
                    pass
        self.delay = max(delays, default=0)

    def allows(self, url: str):
        parts = urlsplit(url)
        target = parts.path + ("?" + parts.query if parts.query else "")
        matches = []
        for key, value in self.rules:
            if key not in {"allow", "disallow"} or not value:
                continue
            end = value.endswith("$")
            pattern = value[:-1] if end else value
            pattern = "^" + re.escape(pattern).replace(r"\*", ".*") + ("$" if end else "")
            if re.search(pattern, target):
                matches.append((len(value.replace("*", "").rstrip("$")), key == "allow"))
        return max(matches, default=(0, True))[1]


class PublicFetcher:
    def __init__(
        self,
        client: httpx.Client,
        allowed_hosts: frozenset[str],
        *,
        interval=1.0,
        max_requests=100,
        resolve=public_host,
        sleep=time.sleep,
        clock=time.monotonic,
    ):
        self.client, self.allowed_hosts = client, allowed_hosts
        self.interval, self.max_requests = interval, max_requests
        self.resolve, self.sleep, self.clock = resolve, sleep, clock
        self.request_count = 0
        self.policies, self.next_request = {}, {}

    def validate(self, url):
        url = clean_url(url)
        host = urlsplit(url).hostname
        if host not in self.allowed_hosts:
            raise DiscoveryError("host_not_allowed")
        self.resolve(host)
        return url

    def _get(self, url, delay=0):
        url = self.validate(url)
        host = urlsplit(url).hostname
        for attempt in range(3):
            if self.request_count >= self.max_requests:
                raise DiscoveryError("public_request_budget_exhausted")
            self.sleep(max(0, self.next_request.get(host, 0) - self.clock()))
            self.next_request[host] = self.clock() + max(self.interval, delay)
            self.request_count += 1
            try:
                with self.client.stream(
                    "GET",
                    url,
                    headers={"User-Agent": USER_AGENT},
                    timeout=20,
                    follow_redirects=False,
                ) as response:
                    content = bytearray()
                    for chunk in response.iter_bytes():
                        content.extend(chunk)
                        if len(content) > 3_000_000:
                            raise DiscoveryError("public_response_too_large")
                    headers = {
                        key: value
                        for key, value in response.headers.items()
                        if key.lower()
                        not in {"content-encoding", "content-length", "transfer-encoding"}
                    }
                    result = httpx.Response(
                        response.status_code,
                        headers=headers,
                        content=bytes(content),
                        request=response.request,
                    )
            except httpx.RequestError:
                if attempt == 2:
                    raise DiscoveryError("public_network_error") from None
            else:
                if result.status_code not in {429, 500, 502, 503, 504} or attempt == 2:
                    return result
                guidance = result.headers.get("Retry-After", "0")
                if not guidance.isdigit() or int(guidance) > 60:
                    raise DiscoveryError("public_retry_deferred")
                self.sleep(max(2**attempt, int(guidance)))
                continue
            self.sleep(2**attempt)
        raise DiscoveryError("public_network_error")

    def allowed(self, url):
        url = self.validate(url)
        host = urlsplit(url).hostname
        if host not in self.policies:
            response = self._get(f"https://{host}/robots.txt")
            if response.status_code == 404:
                self.policies[host] = RobotsPolicy("")
            elif response.status_code == 200:
                self.policies[host] = RobotsPolicy(response.text)
            else:
                # Redirects/errors do not establish permission. Fail closed.
                raise DiscoveryError("robots_unavailable")
        policy = self.policies[host]
        if not policy.allows(url):
            raise DiscoveryError("robots_disallowed")
        if policy.delay > 60:
            raise DiscoveryError("robots_crawl_delay_too_long")
        return policy.delay

    def fetch(self, url: str) -> PublicPage:
        for _ in range(6):
            url = self.validate(url)
            response = self._get(url, self.allowed(url))
            if response.status_code in {301, 302, 303, 307, 308}:
                url = urljoin(url, response.headers.get("Location", ""))
                continue
            if response.status_code in {404, 410}:
                raise DiscoveryError("posting_unavailable")
            if response.status_code == 429:
                raise DiscoveryError("public_rate_limited")
            if response.status_code in {401, 403}:
                raise DiscoveryError("public_access_restricted")
            if response.status_code != 200:
                raise DiscoveryError("public_http_error")
            if "html" not in response.headers.get("Content-Type", "").lower():
                raise DiscoveryError("public_content_not_html")
            if re.search(
                r"<title[^>]*>\s*(just a moment|access denied|verify you are human)",
                response.text,
                re.I,
            ):
                raise DiscoveryError("public_challenge_required")
            return PublicPage(url, response.text)
        raise DiscoveryError("public_redirect_limit")
