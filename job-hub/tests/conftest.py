import json
import socket

import httpx
import pytest

from job_hub.adapters.comeet import ComeetAdapter
from job_hub.database import Database
from job_hub.web import PublicFetcher

BOARD = "https://www.comeet.com/jobs/Fictional/AA.123"
URL = BOARD + "/junior-devops/BB.456"


@pytest.fixture(autouse=True)
def no_real_network(monkeypatch):
    def forbidden(*_, **__):
        pytest.fail("Tests must use fixtures, not real DNS, Serper credits, or employer requests")

    monkeypatch.setattr(socket, "getaddrinfo", forbidden)
    monkeypatch.delenv("SERPER_API_KEY", raising=False)
    monkeypatch.delenv("JOBHUB_QUERY_TEMPLATES", raising=False)


@pytest.fixture
def database(tmp_path):
    database = Database(tmp_path / "synthetic.sqlite3")
    yield database
    database.close()


@pytest.fixture
def adapter():
    return ComeetAdapter()


@pytest.fixture
def posting():
    def make(**changes):
        data = {
            "@context": "https://schema.org",
            "@type": "JobPosting",
            "title": "Junior DevOps Engineer",
            "url": URL,
            "hiringOrganization": {"@type": "Organization", "name": "Fictional Labs"},
            "description": "<p>Build fictional cloud infrastructure. שלום עולם.</p>",
            "jobLocation": {"address": {"addressLocality": "Haifa", "addressCountry": "IL"}},
            "employmentType": "FULL_TIME",
            **changes,
        }
        return '<script type="application/ld+json">' + json.dumps(data) + "</script>"

    return make


@pytest.fixture
def fetcher_factory():
    clients = []

    def make(handler, **kwargs):
        client = httpx.Client(transport=httpx.MockTransport(handler))
        clients.append(client)
        return PublicFetcher(
            client,
            ComeetAdapter.allowed_hosts,
            interval=0,
            sleep=lambda _: None,
            resolve=lambda _: None,
            **kwargs,
        )

    yield make
    for client in clients:
        client.close()
