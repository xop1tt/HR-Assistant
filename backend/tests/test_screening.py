"""Схема Б (быстрая модель для всех, сильная для прошедших отсев) и второе мнение другой модели."""
import json

import httpx
import pytest

from app.config import get_settings

KEY = "sk-test-0123456789abcd"
REQS = [{"text": "Python от 3 лет", "kind": "must"}, {"text": "Kubernetes", "kind": "nice"}]


@pytest.fixture
def secret(monkeypatch):
    monkeypatch.setattr(get_settings(), "secret_key", "test-secret-" + "x" * 32)


class Fake:
    """Ответ модели: small — «нет» по обязательному требованию для резюме с пометкой СЛАБЫЙ;
    big и second — «да» по всему; second расходится с big по желательному требованию."""

    def __init__(self):
        self.req_ids: list[str] = []
        self.calls: list[str] = []

    def __call__(self, url, json=None, headers=None, timeout=None):
        model = json["model"]
        self.calls.append(model)
        text = json["messages"][1]["content"]
        must, nice = self.req_ids
        if model == "small":
            st = "no" if "СЛАБЫЙ" in text else "yes"
            checks = [{"requirement_id": must, "status": st, "evidence": "", "comment": ""}]
        elif model == "big":
            checks = [{"requirement_id": must, "status": "yes", "evidence": "Python", "comment": ""},
                      {"requirement_id": nice, "status": "yes", "evidence": "Kubernetes", "comment": ""}]
        else:
            checks = [{"requirement_id": must, "status": "yes", "evidence": "Python", "comment": ""},
                      {"requirement_id": nice, "status": "unknown", "evidence": "", "comment": "не нашла"}]
        content = {"summary": f"отчёт {model}", "requirements": checks, "strengths": [], "risks": [],
                   "contradictions": [], "interview_questions": []}
        return _Resp(content)


class _Resp:
    status_code = 200

    def __init__(self, content):
        self.content = content

    def raise_for_status(self):
        """Ответ успешный: исключения нет."""

    def json(self):
        return {"choices": [{"message": {"content": json.dumps(self.content, ensure_ascii=False)}}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 20}}


def _setup(client, monkeypatch, preset="screening", fallback=True):
    fake = Fake()
    monkeypatch.setattr(httpx, "post", fake)
    p = client.post("/api/ai/providers", json={"name": "Cloud", "base_url": "https://api.example.com/v1",
                                               "api_key": KEY, "region": "ru"}).json()
    roles = {"fast": {"provider_id": p["id"], "model": "small"}, "strong": {"provider_id": p["id"], "model": "big"}}
    if fallback:
        roles["fallback"] = {"provider_id": p["id"], "model": "second"}
    assert client.put("/api/ai/settings", json={"preset": preset, "roles": roles}).status_code == 200
    v = client.post("/api/vacancies", json={"title": "Python", "requirements": REQS}).json()
    fake.req_ids = [r["id"] for r in v["requirements"]]
    return fake, v


def _upload(client, v, fixture_bytes, *names):
    files = [("files", (f"{n}.txt", fixture_bytes("resume_good.txt") + f"\n{n}".encode(), "text/plain")) for n in names]
    return client.post(f"/api/vacancies/{v['id']}/candidates", files=files).json()["candidates"]


def test_screening_sends_only_passed_candidates_to_strong_model(client, secret, fixture_bytes, monkeypatch):
    fake, v = _setup(client, monkeypatch)
    weak, good = _upload(client, v, fixture_bytes, "СЛАБЫЙ", "ХОРОШИЙ")
    assert sorted(fake.calls) == ["big", "small", "small"]
    w = client.get(f"/api/candidates/{weak['id']}").json()
    assert w["analysis"]["model"] == "small" and w["analysis"]["result"]["meta"]["stage"] == "screen"
    assert w["recommendation"] == "bad"
    g = client.get(f"/api/candidates/{good['id']}").json()
    meta = g["analysis"]["result"]["meta"]
    assert g["analysis"]["model"] == "big" and meta["stage"] == "full" and meta["screen"]["model"] == "small"

    # «Полный отчёт» для отсеянного — сразу сильной моделью.
    fake.calls.clear()
    client.post(f"/api/candidates/{weak['id']}/reanalyze?full=true")
    assert fake.calls == ["big"]
    assert client.get(f"/api/candidates/{weak['id']}").json()["analysis"]["model"] == "big"


def test_screening_off_when_models_match(client, secret, fixture_bytes, monkeypatch):
    fake, v = _setup(client, monkeypatch, preset="balanced")
    _upload(client, v, fixture_bytes, "СЛАБЫЙ")
    assert fake.calls == ["big"]


def test_second_opinion_shows_disagreements(client, secret, fixture_bytes, monkeypatch):
    fake, v = _setup(client, monkeypatch, preset="balanced")
    (cand,) = _upload(client, v, fixture_bytes, "ХОРОШИЙ")
    score = client.get(f"/api/candidates/{cand['id']}").json()["score"]
    r = client.post(f"/api/candidates/{cand['id']}/second-opinion")
    assert r.status_code == 200, r.text
    op = r.json()["analysis"]["result"]["second_opinion"]
    assert op["model"] == "second" and op["summary"] == "отчёт second"
    assert op["diffs"] == [{"requirement_id": fake.req_ids[1], "main": "yes", "other": "unknown",
                            "comment": "не нашла", "evidence": ""}]
    assert r.json()["score"] == score  # основная оценка не меняется
    usage = client.get("/api/ai/usage").json()
    assert any("second" in row["key"] for row in usage["by_model"])


def test_second_opinion_needs_another_model(client, fixture_bytes):
    v = client.post("/api/vacancies", json={"title": "Python", "requirements": REQS}).json()
    (cand,) = _upload(client, v, fixture_bytes, "X")
    r = client.post(f"/api/candidates/{cand['id']}/second-opinion")
    assert r.status_code == 409 and "резервную" in r.json()["detail"]
