import json

import pytest

from app.ai.base import LLMRequest, LLMResponse, ProviderError
from app.ai.mock import MockProvider, extract_requirements
from app.ai.router import AIRouter
from app.ai.schemas import CandidateAnalysis
from app.services.analysis import score
from app.services.anonymize import anonymize

REQS = [
    {"id": "r1", "text": "Python от 3 лет", "kind": "must"},
    {"id": "r2", "text": "FastAPI или Django", "kind": "must"},
    {"id": "r3", "text": "Kubernetes", "kind": "nice"},
]


def test_mock_extracts_sections(fixture_text):
    reqs = extract_requirements(fixture_text("vacancy.txt"))
    texts = {r["text"]: r["kind"] for r in reqs}
    assert texts["Python от 3 лет"] == "must"
    assert texts["Английский не ниже B2"] == "nice"
    assert "ДМС" not in texts and "Участвовать в code review" not in texts


def _req(text):
    return LLMRequest(task="analyze_candidate", system="", user="", payload={"requirements": REQS, "resume_text": text})


def test_mock_analysis_statuses(fixture_text):
    router = AIRouter({"fast": MockProvider(), "strong": MockProvider()})
    good = router.run("strong", _req(anonymize(fixture_text("resume_good.txt")).text), CandidateAnalysis).data
    st = {c.requirement_id: c.status for c in good.requirements}
    assert st == {"r1": "yes", "r2": "yes", "r3": "unknown"}  # нет данных ≠ «нет»
    assert any("пересекаются" in x for x in good.contradictions)

    junior = router.run("strong", _req(anonymize(fixture_text("resume_junior.txt")).text), CandidateAnalysis).data
    assert {c.requirement_id: c.status for c in junior.requirements}["r1"] == "no"


def test_score_rules():
    assert score(REQS, {"r1": "yes", "r2": "yes", "r3": "yes"}) == (100, "good")
    assert score(REQS, {"r1": "yes", "r2": "yes", "r3": "unknown"}) == (90, "good")
    assert score(REQS, {"r1": "no", "r2": "yes", "r3": "yes"})[1] == "bad"  # провал обязательного
    assert score(REQS, {"r1": "unknown", "r2": "unknown", "r3": "unknown"}) == (50, "mid")


class Broken:
    name, model = "broken", "x"

    def __init__(self, content):
        self.content, self.calls = content, 0

    def complete_json(self, request):
        self.calls += 1
        return LLMResponse(content=self.content, provider=self.name, model=self.model)


def test_fallback_on_provider_error(fixture_text):
    router = AIRouter({"fast": MockProvider(), "strong": MockProvider(name="main", fail=True),
                       "fallback": MockProvider(name="reserve")})
    res = router.run("strong", _req("Python 5 лет"), CandidateAnalysis)
    assert res.provider == "reserve"


def test_retry_then_fallback_on_invalid_json():
    broken = Broken("not json")
    router = AIRouter({"fast": broken, "strong": broken, "fallback": MockProvider(name="reserve")})
    res = router.run("strong", _req("Python 5 лет"), CandidateAnalysis)
    assert broken.calls == 2 and res.provider == "reserve"


def test_code_fences_are_accepted():
    payload = {"summary": "ok", "requirements": []}
    broken = Broken("```json\n" + json.dumps(payload) + "\n```")
    router = AIRouter({"fast": broken, "strong": broken})
    assert router.run("strong", _req(""), CandidateAnalysis).data.summary == "ok"


def test_all_fail_raises():
    router = AIRouter({"fast": MockProvider(fail=True), "strong": MockProvider(fail=True)})
    with pytest.raises(ProviderError):
        router.run("strong", _req(""), CandidateAnalysis)


def test_router_from_example_config(tmp_path):
    from pathlib import Path

    example = Path(__file__).resolve().parent.parent / "config" / "ai_providers.example.json"
    router = AIRouter.from_config(example)
    assert set(router.describe()) == {"fast", "strong", "fallback"}
    assert AIRouter.from_config(None).describe()["strong"]["provider"] == "mock"
