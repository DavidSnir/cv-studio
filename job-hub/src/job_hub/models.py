from dataclasses import dataclass
from typing import Literal, Protocol


class DiscoveryError(Exception):
    """Only fixed safe codes cross this interface; never raw responses or credentials."""


@dataclass(frozen=True)
class SearchResult:
    title: str
    url: str
    snippet: str | None
    query: str
    page: int
    position: int


@dataclass(frozen=True)
class SearchPage:
    query: str
    page: int
    results: list[SearchResult]
    stop_reason: str | None = None


@dataclass(frozen=True)
class Candidate:
    kind: Literal["job", "board", "unrelated"]
    url: str
    external_id: str | None = None
    company_scope: str | None = None


@dataclass(frozen=True)
class Job:
    source: str
    title: str
    job_url: str
    external_id: str | None = None
    company_scope: str | None = None
    company: str | None = None
    location: str | None = None
    remote_type: str | None = None
    seniority: str | None = None
    employment_type: str | None = None
    description: str | None = None
    requirements: str | None = None
    apply_url: str | None = None
    status: str = "unverified"
    extraction_method: str = "jsonld"


class JobSourceAdapter(Protocol):
    source: str
    allowed_hosts: frozenset[str]

    def queries(self, keywords: str) -> list[str]: ...
    def classify(self, url: str) -> Candidate: ...
    def board_links(self, html: str, url: str) -> list[Candidate]: ...
    def extract(self, html: str, candidate: Candidate) -> Job: ...
