import json
import re
from dataclasses import replace
from string import Formatter
from urllib.parse import unquote, urljoin, urlsplit, urlunsplit

from bs4 import BeautifulSoup

from job_hub.models import Candidate, DiscoveryError, Job
from job_hub.web import clean_url

DEFAULT_TEMPLATES = ("site:comeet.com/jobs/ {title_keywords} Israel",)
UID = re.compile(r"(?:[a-zA-Z0-9]{2,12}\.[a-zA-Z0-9]{3,12}|[a-fA-F0-9-]{36})\Z")


def text(value):
    if not isinstance(value, str):
        return None
    value = BeautifulSoup(value, "html.parser").get_text(" ", strip=True)
    return value if value and "{{" not in value and "}}" not in value else None


def field(soup, selector):
    node = soup.select_one(selector)
    return text(str(node)) if node else None


def jobpostings(value):
    if isinstance(value, list):
        for item in value:
            yield from jobpostings(item)
    elif isinstance(value, dict):
        kinds = value.get("@type", [])
        kinds = [kinds] if isinstance(kinds, str) else kinds
        if isinstance(kinds, list) and any(
            isinstance(kind, str) and kind.rstrip("/").split("/")[-1] == "JobPosting"
            for kind in kinds
        ):
            yield value
        if "@graph" in value:
            yield from jobpostings(value["@graph"])


def embedded_json(soup, variable):
    """Read a known published JSON assignment, never eval JavaScript or call a private endpoint."""
    pattern = re.compile(r"\b" + re.escape(variable) + r"\s*=\s*")
    for script in soup.find_all("script", src=False):
        body = script.string or script.get_text()
        for match in pattern.finditer(body):
            try:
                value, _ = json.JSONDecoder().raw_decode(body[match.end() :].lstrip())
                if isinstance(value, (dict, list)):
                    return value
            except (ValueError, RecursionError):
                continue
    return None


class ComeetAdapter:
    source = "comeet"
    allowed_hosts = frozenset(
        {
            "comeet.com",
            "www.comeet.com",
            "comeet.co",
            "www.comeet.co",
            "careers.comeet.com",
            "careers.comeet.co",
        }
    )

    def __init__(self, templates=None):
        self.templates = tuple(templates) if templates is not None else DEFAULT_TEMPLATES
        if not self.templates or len(self.templates) > 20:
            raise DiscoveryError("invalid_query_templates")
        try:
            for template in self.templates:
                if not isinstance(template, str) or len(template) > 1000:
                    raise ValueError
                for _, name, spec, conversion in Formatter().parse(template):
                    if name is not None and (
                        name not in {"keywords", "role", "title_keywords"} or spec or conversion
                    ):
                        raise ValueError
        except (ValueError, TypeError):
            raise DiscoveryError("invalid_query_templates") from None

    def queries(self, keywords: str):
        if not keywords.strip() or len(keywords) > 500:
            raise DiscoveryError("invalid_keywords")
        role = re.sub(r"\b(junior|entry[ -]level)\b", "", keywords, flags=re.I).strip() or keywords
        if role.casefold() == "devops":
            role = "DevOps Engineer"
        title_keywords = " ".join(f"intitle:{word}" for word in keywords.replace('"', " ").split())
        return list(
            dict.fromkeys(
                template.format(keywords=keywords.strip(), role=role, title_keywords=title_keywords)
                for template in self.templates
            )
        )

    def classify(self, url: str):
        try:
            url = clean_url(url)
        except DiscoveryError:
            return Candidate("unrelated", "")
        parts = urlsplit(url)
        segments = [unquote(item) for item in parts.path.strip("/").split("/")]
        if (
            parts.hostname not in self.allowed_hosts
            or len(segments) < 3
            or segments[0] not in {"jobs", "careers"}
            or any(
                not item
                or item in {".", ".."}
                or "/" in item
                or "\\" in item
                or "{" in item
                or "}" in item
                for item in segments
            )
        ):
            return Candidate("unrelated", url)
        canonical = urlunsplit(("https", parts.hostname, parts.path.rstrip("/"), "", ""))
        if len(segments) == 3:
            return Candidate("board", canonical, company_scope=segments[2])
        identifiers = [item for item in segments[3:] if UID.fullmatch(item)]
        if len(set(identifiers)) > 1:
            return Candidate("unrelated", canonical)
        return Candidate("job", canonical, identifiers[0] if identifiers else None, segments[2])

    def board_links(self, html: str, url: str):
        board = self.classify(url)
        if board.kind != "board":
            raise DiscoveryError("not_a_company_board")
        soup = BeautifulSoup(html, "html.parser")
        jobs = {}
        published = embedded_json(soup, "COMPANY_POSITIONS_DATA")
        if isinstance(published, list):
            for position in published:
                if not isinstance(position, dict):
                    continue
                for key in ("url_comeet_hosted_page", "url_recruit_hosted_page"):
                    if not isinstance(position.get(key), str):
                        continue
                    candidate = self.classify(urljoin(url, position[key]))
                    if candidate.kind == "job" and candidate.company_scope == board.company_scope:
                        jobs[candidate.url] = candidate
        for anchor in soup.select("a[href]"):
            candidate = self.classify(urljoin(url, anchor["href"]))
            if candidate.kind == "job" and candidate.company_scope == board.company_scope:
                jobs[candidate.url] = candidate
        if not jobs:
            if soup.select_one("[ng-app], [ng-repeat], #root, #__next"):
                raise DiscoveryError("board_requires_rendering")
            raise DiscoveryError("board_no_public_job_links")
        return list(jobs.values())

    def extract(self, html: str, candidate: Candidate):
        if candidate.kind != "job":
            raise DiscoveryError("not_an_individual_posting")
        soup = BeautifulSoup(html, "html.parser")
        postings = []
        malformed = False
        for script in soup.select('script[type="application/ld+json"]'):
            try:
                postings.extend(jobpostings(json.loads(script.string or script.get_text())))
            except (ValueError, RecursionError):
                malformed = True
        matching = []
        for posting in postings:
            if isinstance(posting.get("url"), str):
                target = self.classify(urljoin(candidate.url, posting["url"]))
                if target.url == candidate.url or (
                    candidate.external_id
                    and target.external_id == candidate.external_id
                    and target.company_scope == candidate.company_scope
                ):
                    matching.append(posting)
        if len(matching) == 1:
            posting = matching[0]
        elif len(postings) == 1 and not postings[0].get("url"):
            posting = postings[0]
        elif postings:
            raise DiscoveryError("jobposting_identity_ambiguous")
        else:
            posting = None
        apply_url = None
        for anchor in soup.select("a[href]"):
            if anchor.get("data-qa") in {"apply-button", "apply-link"} or anchor.get_text(
                " ", strip=True
            ).casefold() in {"apply", "apply now"}:
                try:
                    raw = urljoin(candidate.url, anchor["href"])
                    apply_url = clean_url(raw)
                    fragment = urlsplit(raw).fragment
                    if re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,60}", fragment):
                        apply_url += "#" + fragment
                except DiscoveryError:
                    continue
                break
        if posting is not None:
            title = text(posting.get("title"))
            description = posting.get("description")
            organization = posting.get("hiringOrganization")
            company = text(organization.get("name")) if isinstance(organization, dict) else None
            locations = posting.get("jobLocation", [])
            locations = locations if isinstance(locations, list) else [locations]
            labels = []
            for location in locations:
                address = location.get("address") if isinstance(location, dict) else None
                if isinstance(address, dict):
                    country = address.get("addressCountry")
                    country = country.get("name") if isinstance(country, dict) else country
                    parts = [
                        text(address.get("addressLocality")),
                        text(address.get("addressRegion")),
                        text(country),
                    ]
                    label = ", ".join(dict.fromkeys(part for part in parts if part))
                    if label:
                        labels.append(label)
                elif text(address):
                    labels.append(text(address))
            employment = posting.get("employmentType")
            employment = (
                ", ".join(item for item in employment if isinstance(item, str))
                if isinstance(employment, list)
                else text(employment)
            )
            remote = "Remote" if posting.get("jobLocationType") == "TELECOMMUTE" else None
            requirements = posting.get("qualifications")
            requirements = requirements if isinstance(requirements, str) else None
            job = Job(
                self.source,
                title or "",
                candidate.url,
                candidate.external_id,
                candidate.company_scope,
                company,
                "; ".join(labels) or None,
                remote_type=remote,
                employment_type=employment,
                description=description if isinstance(description, str) else None,
                requirements=requirements,
                apply_url=apply_url,
            )
        elif isinstance(embedded_json(soup, "POSITION_DATA"), dict):
            job = self._published_job(
                embedded_json(soup, "POSITION_DATA"),
                embedded_json(soup, "COMPANY_DATA"),
                candidate,
                apply_url,
            )
        else:
            title = field(soup, '[itemprop="title"], [data-qa="job-name"], h1')
            description = field(
                soup,
                '[itemprop="description"], [data-qa="job-description"], '
                '[data-qa="position-description"], .position-description',
            )
            if not title or not description:
                if soup.select_one("[ng-app], #root, #__next"):
                    raise DiscoveryError("posting_requires_rendering")
                raise DiscoveryError(
                    "jobposting_invalid_jsonld" if malformed else "posting_layout_unknown"
                )
            job = Job(
                self.source,
                title,
                candidate.url,
                candidate.external_id,
                candidate.company_scope,
                company=field(
                    soup,
                    '[itemprop="hiringOrganization"] [itemprop="name"], [data-qa="company-name"]',
                ),
                location=field(soup, '[itemprop="jobLocation"], [data-qa="job-location"]'),
                description=description,
                requirements=field(soup, '[data-qa="job-requirements"]'),
                apply_url=apply_url,
                extraction_method="html",
            )
        if not job.title:
            raise DiscoveryError("posting_content_missing")
        if not text(job.description):
            job = replace(job, description=None)
        junior = bool(re.search(r"\b(junior|entry[ -]level)\b", job.title, re.I))
        senior = bool(re.search(r"\b(senior|principal|staff|lead)\b", job.title, re.I))
        seniority = (
            "Junior" if junior and not senior else "Senior" if senior and not junior else None
        )
        return replace(job, seniority=job.seniority or seniority)

    def _published_job(self, position, company_data, candidate, apply_url):
        company = text(company_data.get("name")) if isinstance(company_data, dict) else None
        if not candidate.external_id or position.get("uid") != candidate.external_id:
            raise DiscoveryError("embedded_position_identity_mismatch")
        details = position.get("details")
        if details is None and isinstance(position.get("custom_fields"), dict):
            details = position["custom_fields"].get("details")
        sections = {"description": [], "requirements": []}
        for detail in details if isinstance(details, list) else []:
            if not isinstance(detail, dict) or not isinstance(detail.get("value"), str):
                continue
            name = text(detail.get("name"))
            if name and name.casefold() in {"description", "responsibilities", "תיאור המשרה"}:
                sections["description"].append(detail["value"])
            elif name and name.casefold() in {"requirements", "qualifications", "דרישות"}:
                sections["requirements"].append(detail["value"])
        location = position.get("location")
        location = location if isinstance(location, dict) else {}
        level = position.get("experience_level")
        return Job(
            self.source,
            text(position.get("name")) or "",
            candidate.url,
            candidate.external_id,
            candidate.company_scope,
            company=company,
            location=text(location.get("name")),
            employment_type=text(position.get("employment_type")),
            remote_type="Remote" if location.get("is_remote") is True else None,
            seniority=level
            if isinstance(level, str) and level in {"Junior", "Mid", "Senior"}
            else None,
            description="\n".join(sections["description"]) or None,
            requirements="\n".join(sections["requirements"]) or None,
            apply_url=apply_url,
            extraction_method="published_json",
        )
