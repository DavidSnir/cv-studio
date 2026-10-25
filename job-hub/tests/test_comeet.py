import json

import pytest

from job_hub.adapters.comeet import ComeetAdapter
from job_hub.models import DiscoveryError

BOARD = "https://www.comeet.com/jobs/Fictional/AA.123"
URL = BOARD + "/junior-devops/BB.456"


@pytest.mark.parametrize(
    "url,kind,identifier",
    [
        (BOARD, "board", None),
        (URL + "?utm_source=test#apply", "job", "BB.456"),
        (URL.replace("comeet.com", "comeet.co"), "job", "BB.456"),
        (BOARD + "/BB.456/devops-engineer", "job", "BB.456"),
        (BOARD + "/position-without-id", "job", None),
        ("https://www.comeet.com/resources/devops", "unrelated", None),
        ("https://www.comeet.com.evil.example/jobs/A/AA.123/BB.456", "unrelated", None),
        ("http://127.0.0.1/jobs/A/AA.123", "unrelated", None),
        (BOARD + "/{{position.name}}", "unrelated", None),
        (BOARD + "/%2e%2e/BB.456", "unrelated", None),
    ],
)
def test_classification_is_not_job_extraction(adapter, url, kind, identifier):
    candidate = adapter.classify(url)
    assert candidate.kind == kind
    assert candidate.external_id == identifier


@pytest.mark.parametrize(
    "keywords,expected",
    [
        ("Junior DevOps", "site:comeet.com/jobs/ intitle:Junior intitle:DevOps Israel"),
        ("DevOps Junior", "site:comeet.com/jobs/ intitle:DevOps intitle:Junior Israel"),
        ("DevOps", "site:comeet.com/jobs/ intitle:DevOps Israel"),
        (
            "  Junior   Data Analyst  ",
            "site:comeet.com/jobs/ intitle:Junior intitle:Data intitle:Analyst Israel",
        ),
        ("QA Engineer", "site:comeet.com/jobs/ intitle:QA intitle:Engineer Israel"),
        ("C++ Developer", "site:comeet.com/jobs/ intitle:C++ intitle:Developer Israel"),
        (
            'QA "Automation" Engineer',
            "site:comeet.com/jobs/ intitle:QA intitle:Automation intitle:Engineer Israel",
        ),
    ],
)
def test_default_query_targets_each_input_word_in_title_and_israel(adapter, keywords, expected):
    assert adapter.queries(keywords) == [expected]


def test_custom_query_templates_preserve_placeholders_and_deduplicate():
    custom = ComeetAdapter(["{keywords} site:comeet.co", "{keywords} site:comeet.co"])
    assert custom.queries("Data Analyst") == ["Data Analyst site:comeet.co"]
    assert ComeetAdapter(['"{role}" site:comeet.co']).queries("Junior DevOps") == [
        '"DevOps Engineer" site:comeet.co'
    ]
    assert ComeetAdapter(["{title_keywords}"]).queries("Junior DevOps") == [
        "intitle:Junior intitle:DevOps"
    ]
    with pytest.raises(DiscoveryError, match="invalid_query_templates"):
        ComeetAdapter(["{keywords.__class__}"])


def test_board_expansion_never_emits_boards_or_other_companies(adapter):
    html = (
        f'<a href="{URL}">Role</a><a href="{URL}?utm_source=test">Duplicate</a>'
        f'<a href="{BOARD}">Board</a><a href="https://evil.example/job">Other</a>'
        '<a href="https://www.comeet.com/jobs/Other/ZZ.999/CC.222">Other employer</a>'
    )
    jobs = adapter.board_links(html, BOARD)
    assert len(jobs) == 1 and jobs[0].url == URL


def test_dynamic_board_has_an_explicit_failure_not_fake_jobs(adapter):
    with pytest.raises(DiscoveryError, match="board_requires_rendering"):
        adapter.board_links(
            '<html ng-app="careers"><a ng-href="{{position.url}}">Role</a></html>', BOARD
        )


def test_jsonld_preserves_unicode_original_markup_and_published_fields(adapter, posting):
    html = posting() + '<a href="#apply">Apply now</a>'
    job = adapter.extract(html, adapter.classify(URL))
    assert job.title == "Junior DevOps Engineer"
    assert job.company == "Fictional Labs"
    assert job.location == "Haifa, IL"
    assert "שלום עולם" in job.description and "<p>" in job.description
    assert job.seniority == "Junior"
    assert job.remote_type is None and job.requirements is None
    assert job.apply_url == URL + "#apply"
    assert job.status == "unverified"


def test_generic_title_and_missing_details_remain_null_not_fabricated(adapter, posting):
    job = adapter.extract(
        posting(
            title="DevOps Engineer",
            jobLocation=None,
            description=None,
            hiringOrganization=None,
            employmentType=None,
        ),
        adapter.classify(URL),
    )
    assert job.title == "DevOps Engineer"
    assert job.seniority is None and job.company is None and job.location is None
    assert job.description is None and job.apply_url is None and job.remote_type is None


def test_nested_jsonld_selects_matching_job_not_the_first_one(adapter, posting):
    matching = json.loads(posting().split(">", 1)[1].split("</script>")[0])
    other = {**matching, "url": BOARD + "/other/CC.999", "title": "Other job"}
    html = (
        '<script type="application/ld+json">'
        + json.dumps({"@graph": [other, matching]})
        + "</script>"
    )
    assert adapter.extract(html, adapter.classify(URL)).title == "Junior DevOps Engineer"
    with pytest.raises(DiscoveryError, match="identity_ambiguous"):
        adapter.extract(html, adapter.classify(BOARD + "/unknown/ZZ.000"))


def test_html_fallback_requires_actual_posting_content(adapter):
    html = (
        '<h1 data-qa="job-name">DevOps Engineer</h1>'
        '<div data-qa="job-description">Fictional infrastructure role</div>'
        '<div data-qa="company-name">Fictional Labs</div>'
        '<a href="javascript:alert(1)">Apply</a>'
    )
    job = adapter.extract(html, adapter.classify(URL))
    assert job.extraction_method == "html" and job.apply_url is None
    with pytest.raises(DiscoveryError, match="posting_layout_unknown"):
        adapter.extract("<h1>Careers homepage</h1>", adapter.classify(URL))
    with pytest.raises(DiscoveryError, match="not_an_individual"):
        adapter.extract(html, adapter.classify(BOARD))
