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
    assert any("пересекаются" in x.title and x.quote and x.explanation for x in good.contradictions)
    assert all(q.reason and q.good_answer for q in good.interview_questions)
    assert {q.requirement_id for q in good.interview_questions} == {"r3"}

    junior = router.run("strong", _req(anonymize(fixture_text("resume_junior.txt")).text), CandidateAnalysis).data
    assert {c.requirement_id: c.status for c in junior.requirements}["r1"] == "no"


def test_score_rules():
    assert score(REQS, {"r1": "yes", "r2": "yes", "r3": "yes"}) == (100, "good")
    assert score(REQS, {"r1": "yes", "r2": "yes", "r3": "unknown"}) == (90, "good")
    assert score(REQS, {"r1": "no", "r2": "yes", "r3": "yes"})[1] == "bad"  # провал обязательного
    assert score(REQS, {"r1": "unknown", "r2": "unknown", "r3": "unknown"}) == (50, "mid")
    # «Заявлено» весит 0.75: между подтверждённым и «нет данных», и не считается провалом.
    assert score(REQS, {"r1": "claimed", "r2": "claimed", "r3": "claimed"}) == (75, "good")
    assert score(REQS, {"r1": "yes", "r2": "claimed", "r3": "unknown"}) == (80, "good")
    assert score(REQS, {"r1": "claimed", "r2": "unknown", "r3": "no"}) == (50, "mid")


def test_mock_marks_bare_mentions_as_claimed():
    reqs = [{"id": "k", "text": "Kafka", "kind": "nice"}, {"id": "p", "text": "PostgreSQL", "kind": "must"}]
    text = "Навыки: Kafka, Redis, RabbitMQ.\nУскорил отчёты в 10 раз на PostgreSQL."
    router = AIRouter({"fast": MockProvider(), "strong": MockProvider()})
    req = LLMRequest(task="analyze_candidate", system="", user="", payload={"requirements": reqs, "resume_text": text})
    res = router.run("strong", req, CandidateAnalysis).data
    assert {c.requirement_id: c.status for c in res.requirements} == {"k": "claimed", "p": "yes"}
    assert any(q.requirement_id == "k" for q in res.interview_questions)


def test_v1_results_are_upgraded():
    from app.ai.schemas import upgrade_result

    v1 = {"summary": "s", "requirements": [{"requirement_id": "r1", "status": "yes", "evidence": "x"}],
          "interview_questions": ["Почему ушли?"], "contradictions": ["Даты пересекаются"]}
    up = upgrade_result(v1)
    assert up["interview_questions"] == [{"text": "Почему ушли?", "reason": "", "requirement_id": None, "good_answer": ""}]
    assert up["contradictions"] == [{"title": "Даты пересекаются", "quote": "", "explanation": ""}]
    assert up["strengths"] == [] and up["requirements"] == v1["requirements"]
    # Валидатор модели тоже принимает старый формат.
    a = CandidateAnalysis.model_validate(v1)
    assert a.contradictions[0].title == "Даты пересекаются" and a.interview_questions[0].text == "Почему ушли?"


def test_unknown_question_requirement_is_dropped():
    from app.services.analysis import normalize_checks

    a = CandidateAnalysis.model_validate({"summary": "", "requirements": [],
                                          "interview_questions": [{"text": "?", "requirement_id": "zzz"}]})
    assert normalize_checks(a, REQS).interview_questions[0].requirement_id is None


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
    assert AIRouter.from_config(None, demo=True).describe()["strong"]["provider"] == "mock"
    # Без конфига и без демо-режима модели нет: анализ не выполняется, причина говорится прямо.
    empty = AIRouter.from_config(None)
    assert not empty.configured and empty.describe() == {}


def test_no_model_is_reported_plainly(client, monkeypatch):
    """Без подключённой модели (HRA_AI_DEMO выключен) резюме не получает выдуманный анализ:
    кандидат в статусе ошибки с прямой причиной, выделение требований отвечает 409 с той же причиной."""
    from app.ai.router import NO_MODEL, AIRouter
    from app.services import analysis

    monkeypatch.setattr(analysis, "get_router", lambda: AIRouter({}))
    r = client.post("/api/vacancies/extract-requirements", json={"description": "Нужен Python-разработчик"})
    assert r.status_code == 409 and r.json()["detail"] == NO_MODEL
    v = client.post("/api/vacancies", json={"title": "V", "description": "d",
                                            "requirements": [{"text": "Python", "kind": "must"}]}).json()
    up = client.post(f"/api/vacancies/{v['id']}/candidates",
                     files={"files": ("cv.txt", "Иван, Python 5 лет".encode(), "text/plain")})
    assert up.status_code == 201, up.text
    cands = client.get(f"/api/vacancies/{v['id']}/candidates").json()
    assert cands[0]["status"] == "error" and cands[0]["error"] == NO_MODEL and cands[0]["score"] is None

    # Чат по резюме тоже прямо говорит, что модели нет, и ничего не сохраняет.
    r = client.post(f"/api/candidates/{cands[0]['id']}/chat", json={"message": "Какой опыт с Python?"})
    assert r.status_code == 409 and r.json()["detail"] == NO_MODEL
    assert client.get(f"/api/candidates/{cands[0]['id']}/chat").json() == []


def test_chat_about_resume(client, monkeypatch):
    """Вопрос модели по одному резюме: ответ сохраняется у кандидата, в модель уходит обезличенный текст."""
    from app.ai.router import AIRouter
    from app.services import analysis

    seen = []
    real = AIRouter.run

    def spy(self, role, request, schema):
        seen.append(request)
        return real(self, role, request, schema)

    v = client.post("/api/vacancies", json={"title": "V", "description": "d",
                                            "requirements": [{"text": "Python", "kind": "must"}]}).json()
    client.post(f"/api/vacancies/{v['id']}/candidates",
                files={"files": ("cv.txt", "Иван Петров\nivan@mail.ru\nPython 5 лет, FastAPI.\nДоставка грузов".encode(), "text/plain")})
    cid = client.get(f"/api/vacancies/{v['id']}/candidates").json()[0]["id"]
    assert client.get(f"/api/candidates/{cid}/chat").json() == []
    monkeypatch.setattr(AIRouter, "run", spy)
    r = client.post(f"/api/candidates/{cid}/chat", json={"message": "Есть опыт с Python?"})
    assert r.status_code == 200, r.text
    chat = r.json()
    assert [m["role"] for m in chat] == ["user", "assistant"]
    assert "Python" in chat[1]["text"] and chat[0]["author"]
    assert seen and seen[0].task == "chat_candidate"
    assert "ivan@mail.ru" not in seen[0].user and "Иван Петров" not in seen[0].user
    # Второй вопрос видит историю, пустой вопрос не принимается, переписку можно очистить.
    r = client.post(f"/api/candidates/{cid}/chat", json={"message": "А что с доставкой?"})
    assert len(r.json()) == 4
    assert client.post(f"/api/candidates/{cid}/chat", json={"message": "   "}).status_code == 422
    assert client.delete(f"/api/candidates/{cid}/chat").status_code == 204
    assert client.get(f"/api/candidates/{cid}/chat").json() == []
    assert "Предыдущие сообщения" in seen[1].user and len(seen) == 2 and analysis.CHAT_HISTORY == 10
