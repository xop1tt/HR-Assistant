"""Слой ИИ: повторы при временных сбоях, вывод лежащих провайдеров, регион и политика ПДн,
лимит параллельных запросов, заголовок Яндекса, проверка доступности и кэш анализов."""
import json
import threading
import time

import httpx
import pytest

from app.ai.base import LLMRequest, LLMResponse, ProviderError
from app.ai.openai_compat import NO_LOGGING, OpenAICompatibleProvider
from app.ai.router import AIRouter, RouterError
from app.ai.schemas import CandidateAnalysis
from app.config import get_settings
from app.db import close_session, open_session
from app.models import AIProvider, AIUsage, Analysis
from app.services import ai_health
from app.services.ai_settings import guess_region

KEY = "sk-test-0123456789abcd"
REQS = [{"text": "Python от 3 лет", "kind": "must"}]
OK = {"summary": "ok", "requirements": [], "strengths": [], "risks": [], "contradictions": [], "interview_questions": []}


def _req():
    return LLMRequest(task="analyze_candidate", system="", user="", payload={"requirements": [], "resume_text": ""})


class Flaky:
    """Первые n вызовов падают с ошибкой kind, потом отвечает."""
    model = "m"

    def __init__(self, name, n, kind="server"):
        self.name, self.n, self.kind, self.calls = name, n, kind, 0

    def complete_json(self, request):
        self.calls += 1
        if self.calls <= self.n:
            raise ProviderError(f"{self.name}: boom", kind=self.kind)
        return LLMResponse(content=json.dumps(OK), provider=self.name, model=self.model)


def test_transient_error_is_retried_on_same_provider():
    main = Flaky("main", 2, "rate_limit")
    reserve = Flaky("reserve", 0)
    res = AIRouter({"fast": main, "strong": main, "fallback": reserve}).run("strong", _req(), CandidateAnalysis)
    assert res.provider == "main" and main.calls == 3 and reserve.calls == 0 and not res.fallback


def test_permanent_error_goes_to_fallback_at_once():
    main = Flaky("main", 5, "auth")
    reserve = Flaky("reserve", 0)
    res = AIRouter({"fast": main, "strong": main, "fallback": reserve}).run("strong", _req(), CandidateAnalysis)
    assert main.calls == 1 and res.provider == "reserve" and res.fallback


def test_breaker_puts_failing_provider_last():
    main = Flaky("main", 100, "server")
    reserve = Flaky("reserve", 0)
    r = AIRouter({"fast": main, "strong": main, "fallback": reserve})
    for _ in range(3):  # три исчерпанных серии повторов — провайдер выводится из маршрутизации
        r.run("strong", _req(), CandidateAnalysis)
    calls = main.calls
    assert r.run("strong", _req(), CandidateAnalysis).provider == "reserve"
    assert main.calls == calls  # к лежащему даже не обращались


def test_breaker_still_tries_the_only_provider():
    main = Flaky("main", 100, "server")
    r = AIRouter({"fast": main, "strong": main})
    for _ in range(4):
        with pytest.raises(RouterError):
            r.run("strong", _req(), CandidateAnalysis)
    assert main.calls == 12  # 4 запуска по 3 попытки: без резерва лежащего всё равно пробуем


def test_unhealthy_provider_goes_last():
    main, reserve = Flaky("main", 0), Flaky("reserve", 0)
    r = AIRouter({"fast": main, "strong": main, "fallback": reserve}, unhealthy={id(main)})
    assert r.run("strong", _req(), CandidateAnalysis).provider == "reserve" and main.calls == 0


@pytest.mark.parametrize(("url", "region"), [
    ("https://llm.api.cloud.yandex.net/v1", "ru"), ("https://foundation-models.api.cloud.ru/v1", "ru"),
    ("https://gigachat.devices.sberbank.ru/api/v1", "ru"), ("http://10.0.0.5:8000/v1", "ru"),
    ("http://localhost:11434/v1", "ru"), ("https://api.openai.com/v1", "foreign"),
    ("https://openrouter.ai/api/v1", "foreign"),
])
def test_guess_region(url, region):
    assert guess_region(url) == region


def _capture(monkeypatch, delay=0.0):
    seen = []
    lock = threading.Lock()
    state = {"now": 0, "max": 0}

    def fake_post(url, json=None, headers=None, timeout=None):
        with lock:
            state["now"] += 1
            state["max"] = max(state["max"], state["now"])
        time.sleep(delay)
        with lock:
            state["now"] -= 1
            seen.append(headers)
        return _Resp()

    monkeypatch.setattr(httpx, "post", fake_post)
    return seen, state


class _Resp:
    status_code = 200

    def raise_for_status(self):
        pass

    def json(self):
        return {"choices": [{"message": {"content": json.dumps(OK)}}], "usage": {"prompt_tokens": 10, "completion_tokens": 2}}


def test_yandex_requests_disable_data_logging(monkeypatch):
    seen, _ = _capture(monkeypatch)
    OpenAICompatibleProvider(name="y", base_url="https://llm.api.cloud.yandex.net/v1", model="m", api_key="k").complete_json(_req())
    OpenAICompatibleProvider(name="o", base_url="https://api.example.com/v1", model="m", api_key="k").complete_json(_req())
    name, value = next(iter(NO_LOGGING.items()))
    assert seen[0][name] == value and name not in seen[1]


def test_concurrency_limit_per_endpoint(monkeypatch):
    _, state = _capture(monkeypatch, delay=0.05)
    p = OpenAICompatibleProvider(name="c", base_url="https://limit.example.com/v1", model="m", api_key="k", max_concurrency=2)
    threads = [threading.Thread(target=p.complete_json, args=(_req(),)) for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert state["max"] == 2


@pytest.fixture
def secret(monkeypatch):
    monkeypatch.setattr(get_settings(), "secret_key", "test-secret-" + "x" * 32)


def _provider(client, url="https://api.example.com/v1", **kw):
    r = client.post("/api/ai/providers", json={"name": kw.pop("name", "Cloud"), "base_url": url, "api_key": KEY, **kw})
    assert r.status_code == 201, r.text
    return r.json()


def _roles(pid):
    return {"fast": {"provider_id": pid, "model": "small"}, "strong": {"provider_id": pid, "model": "big"}}


def test_ru_only_policy_blocks_foreign_provider(client, secret):
    p = _provider(client, "https://api.openai.com/v1")
    assert p["region"] == "foreign" and p["status"] == "unknown"
    r = client.put("/api/ai/settings", json={"roles": _roles(p["id"])})
    assert r.status_code == 422 and "зарубежный" in r.json()["detail"]
    assert client.get("/api/ai/settings").json()["pd_policy"] == "ru_only"
    r = client.put("/api/ai/settings", json={"roles": _roles(p["id"]), "pd_policy": "any"})
    assert r.status_code == 200 and r.json()["source"] == "organization"
    # Вернуть «только РФ», не сменив провайдера, нельзя: резюме ушли бы за рубеж.
    assert client.put("/api/ai/settings", json={"roles": _roles(p["id"]), "pd_policy": "ru_only"}).status_code == 422


def test_policy_change_in_db_stops_analysis_with_reason(client, secret, fixture_bytes, monkeypatch):
    """Даже если политика и роли разошлись (правка в базе, старая версия), резюме за рубеж не уходят."""
    seen, _ = _capture(monkeypatch)
    p = _provider(client, "https://api.openai.com/v1")
    client.put("/api/ai/settings", json={"roles": _roles(p["id"]), "pd_policy": "any"})
    org = client.get("/api/auth/me").json()["organization_id"]
    db = open_session(org)
    try:
        from app.services.ai_settings import get_settings_row

        get_settings_row(db, org).pd_policy = "ru_only"
        db.commit()
    finally:
        close_session(db)
    v = client.post("/api/vacancies", json={"title": "Py", "requirements": REQS}).json()
    files = [("files", ("r.txt", fixture_bytes("resume_good.txt"), "text/plain"))]
    cand = client.post(f"/api/vacancies/{v['id']}/candidates", files=files).json()["candidates"][0]
    got = client.get(f"/api/candidates/{cand['id']}").json()
    assert got["status"] == "error" and "только РФ" in got["error"] and not seen


def test_provider_options_saved(client, secret):
    p = _provider(client, "https://llm.api.cloud.yandex.net/v1", max_concurrency=2, json_mode=False)
    assert (p["region"], p["max_concurrency"], p["json_mode"]) == ("ru", 2, False)
    r = client.put(f"/api/ai/providers/{p['id']}", json={"name": "Y", "base_url": p["base_url"], "region": "foreign"})
    assert r.status_code == 200 and r.json()["region"] == "foreign"


@pytest.fixture
def no_other_providers(client, monkeypatch):
    """Проверка обходит провайдеров всех организаций, в том числе созданных другими тестами: GigaChat пошёл бы
    за токеном в настоящую сеть."""
    def offline(*_, **__):
        raise httpx.ConnectError("offline test")

    monkeypatch.setattr(httpx, "post", offline)


@pytest.mark.usefixtures("no_other_providers")
def test_health_check_marks_provider(client, secret, monkeypatch):
    p = _provider(client, "https://down.example.com/v1", region="ru")
    ok = _provider(client, "https://up.example.com/v1", region="ru", name="Up")

    def fake_get(url, headers=None, timeout=None):
        if "down." in url:
            raise httpx.ConnectError("refused")
        return httpx.Response(404)  # нет /models, но сервер отвечает

    monkeypatch.setattr(httpx, "get", fake_get)
    assert ai_health.check_all() >= 2
    providers = {x["id"]: x for x in client.get("/api/ai/settings").json()["providers"]}
    assert providers[p["id"]]["status"] == "down" and "соединиться" in providers[p["id"]]["status_error"]
    assert providers[ok["id"]]["status"] == "ok" and providers[ok["id"]]["checked_at"]


def test_down_provider_is_skipped_when_fallback_exists(client, secret, fixture_bytes, monkeypatch):
    seen = []

    def fake_post(url, json=None, headers=None, timeout=None):
        seen.append(url)
        return _Resp()

    monkeypatch.setattr(httpx, "post", fake_post)
    main = _provider(client, "https://main.example.com/v1", region="ru")
    reserve = _provider(client, "https://reserve.example.com/v1", region="ru", name="Reserve")
    client.put("/api/ai/settings", json={"roles": {**_roles(main["id"]), "fallback": {"provider_id": reserve["id"], "model": "r"}}})
    org = client.get("/api/auth/me").json()["organization_id"]
    db = open_session(org)
    try:
        db.get(AIProvider, main["id"]).status = "down"
        db.commit()
    finally:
        close_session(db)
    v = client.post("/api/vacancies", json={"title": "Py", "requirements": REQS}).json()
    files = [("files", ("r.txt", fixture_bytes("resume_good.txt"), "text/plain"))]
    client.post(f"/api/vacancies/{v['id']}/candidates", files=files)
    assert seen == ["https://reserve.example.com/v1/chat/completions"]


def test_same_input_reuses_previous_report(client, fixture_bytes):
    """Повторный анализ вакансии без изменений не тратит токены; явный «Переанализировать» — тратит."""
    org = client.get("/api/auth/me").json()["organization_id"]
    v = client.post("/api/vacancies", json={"title": "Py", "requirements": REQS}).json()
    files = [("files", ("r.txt", fixture_bytes("resume_good.txt"), "text/plain"))]
    cand = client.post(f"/api/vacancies/{v['id']}/candidates", files=files).json()["candidates"][0]

    def calls():
        db = open_session(org)
        try:
            return db.query(AIUsage).filter(AIUsage.organization_id == org).count()
        finally:
            close_session(db)

    def analyses():
        db = open_session(org)
        try:
            return db.query(Analysis).filter(Analysis.candidate_id == cand["id"]).order_by(Analysis.created_at).all()
        finally:
            close_session(db)

    before = calls()
    client.post(f"/api/vacancies/{v['id']}/reanalyze?only_stale=false")
    assert calls() == before
    last = analyses()[-1]
    assert last.result["meta"]["cached"] is True and last.input_hash == analyses()[0].input_hash
    client.post(f"/api/candidates/{cand['id']}/reanalyze")
    assert calls() == before + 1 and "cached" not in analyses()[-1].result["meta"]


@pytest.mark.parametrize(("answer", "status"), [
    (httpx.Response(429), "ok"),  # занят, но жив
    (httpx.Response(401), "down"), (httpx.Response(503), "down"), (httpx.ReadTimeout("t"), "down"),
])
@pytest.mark.usefixtures("no_other_providers")
def test_health_check_meaning_of_answers(client, secret, monkeypatch, answer, status):
    p = _provider(client, "https://one.example.com/v1", region="ru")

    def fake_get(url, headers=None, timeout=None):
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(httpx, "get", fake_get)
    ai_health.check_all()
    got = next(x for x in client.get("/api/ai/settings").json()["providers"] if x["id"] == p["id"])
    assert got["status"] == status and bool(got["status_error"]) == (status == "down")


@pytest.mark.usefixtures("no_other_providers")
def test_health_check_of_one_org_does_not_stop_others(client, new_client, secret, monkeypatch):
    other = new_client()
    mine, theirs = _provider(client, "https://a.example.com/v1", region="ru"), _provider(other, "https://b.example.com/v1", region="ru")
    real = ai_health.check_provider

    def check(p):
        if p.id == mine["id"]:
            raise RuntimeError("сбой проверки")
        return real(p)

    monkeypatch.setattr(ai_health, "check_provider", check)
    monkeypatch.setattr(httpx, "get", lambda *_, **__: httpx.Response(200))
    ai_health.check_all()
    status = lambda c, p: next(x["status"] for x in c.get("/api/ai/settings").json()["providers"] if x["id"] == p["id"])  # noqa: E731
    assert (status(client, mine), status(other, theirs)) == ("unknown", "ok")


def test_health_check_runs_once_in_five_minutes(monkeypatch):
    runs, now = [], [1000.0]
    monkeypatch.setattr(ai_health, "_next", 0.0)
    monkeypatch.setattr(ai_health, "check_all", lambda: runs.append(now[0]) or 1)
    monkeypatch.setattr(ai_health.time, "monotonic", lambda: now[0])
    for step in (0, 1, 298, 2):
        now[0] += step
        ai_health.maybe_check()
    assert runs == [1000.0, 1301.0]


def test_provider_answers_that_are_not_what_was_promised(monkeypatch):
    from app.ai.base import LLMRequest, ProviderError
    from app.ai.openai_compat import OpenAICompatibleProvider

    p = OpenAICompatibleProvider(name="P", base_url="https://p.example.com/v1", model="m", api_key="k")
    ask = lambda: p.complete_json(LLMRequest(task="t", system="s", user="u"))  # noqa: E731

    def post(answer):
        def f(url, **_):
            if isinstance(answer, Exception):
                raise answer
            answer.request = httpx.Request("POST", url)
            return answer
        monkeypatch.setattr(httpx, "post", f)

    for answer, kind in ((httpx.ReadTimeout("t"), "timeout"), (httpx.ConnectError("c"), "network"), (httpx.Response(429), "rate_limit"),
                         (httpx.Response(418), "other"),
                         (httpx.Response(200, json={"choices": []}), None), (httpx.Response(200, text="<html>"), None)):
        post(answer)
        with pytest.raises(ProviderError) as e:
            ask()
        assert kind is None or e.value.kind == kind
    monkeypatch.setattr(httpx, "get", lambda *_, **__: httpx.Response(200, json=["не то"]))
    assert p.list_models() == []
    mixed = {"data": [{"id": "b"}, {"id": "a"}, {"id": "a"}, {"id": 5}, "x", {"id": "z" * 200}]}
    monkeypatch.setattr(httpx, "get", lambda *_, **__: httpx.Response(200, json=mixed))
    assert p.list_models() == ["a", "b"]
    monkeypatch.setattr(httpx, "get", lambda *_, **__: httpx.Response(404))
    assert p.list_models() == []


def test_server_key_from_environment(monkeypatch):
    from app.ai.base import ProviderError
    from app.ai.openai_compat import OpenAICompatibleProvider

    p = OpenAICompatibleProvider(name="P", base_url="https://p.example.com/v1", model="m", api_key_env="TEST_LLM_KEY")
    with pytest.raises(ProviderError, match="не задана переменная окружения TEST_LLM_KEY"):
        p.ping()
    monkeypatch.setenv("TEST_LLM_KEY", "from-env")
    assert p._headers()["Authorization"] == "Bearer from-env"
