"""Важность требований (пересчёт балла без модели) и сводка ИИ по пулу кандидатов вакансии."""
from app.db import close_session, open_session
from app.models import AIUsage
from app.services.analysis import score
from tests.conftest import first


def test_weight_changes_score():
    reqs = [{"id": "a", "kind": "must"}, {"id": "b", "kind": "must"}]
    checks = {"a": "yes", "b": "unknown"}
    assert score(reqs, checks)[0] == 75
    assert score([{**reqs[0], "weight": 3}, reqs[1]], checks)[0] == round(100 * (3 + 0.5) / 4)


def _usage(client):
    org = client.get("/api/auth/me").json()["organization_id"]
    db = open_session(org)
    try:
        return db.query(AIUsage).filter(AIUsage.organization_id == org).count()
    finally:
        close_session(db)


def _vacancy(client, fixture_bytes):
    reqs = [{"text": "Python от 3 лет", "kind": "must"}, {"text": "FastAPI или Django", "kind": "must"},
            {"text": "Kubernetes", "kind": "nice"}]
    v = client.post("/api/vacancies", json={"title": "Python", "requirements": reqs}).json()
    files = [("files", ("good.txt", fixture_bytes("resume_good.txt"), "text/plain")),
             ("files", ("junior.txt", fixture_bytes("resume_junior.txt"), "text/plain"))]
    cands = client.post(f"/api/vacancies/{v['id']}/candidates", files=files).json()["candidates"]
    return v, cands


def test_weight_rescore_without_model_call(client, fixture_bytes):
    v, cands = _vacancy(client, fixture_bytes)
    assert all(r["weight"] == 1 for r in v["requirements"])
    good = cands[0]["id"]
    before = client.get(f"/api/candidates/{good}").json()
    calls = _usage(client)
    reqs = [{"text": r["text"], "kind": r["kind"], "weight": 3 if r["kind"] == "nice" else 1} for r in v["requirements"]]
    r = client.patch(f"/api/vacancies/{v['id']}", json={"requirements": reqs})
    assert r.status_code == 200 and r.json()["requirements"][2]["weight"] == 3
    after = client.get(f"/api/candidates/{good}").json()
    assert _usage(client) == calls  # модель не вызывалась
    assert not after["stale"]  # важность не делает анализ устаревшим
    assert after["score"] < before["score"]  # «нет данных» по Kubernetes теперь весит больше
    # Копия вакансии сохраняет важность.
    copy = client.post(f"/api/vacancies/{v['id']}/duplicate").json()
    assert [r["weight"] for r in copy["requirements"]] == [1, 1, 3]


def test_vacancy_summary(client, fixture_bytes):
    v, cands = _vacancy(client, fixture_bytes)
    s = client.get(f"/api/vacancies/{v['id']}/summary").json()
    assert s == {"summary": None, "stale": False, "pool": 2}
    r = client.post(f"/api/vacancies/{v['id']}/summary")
    assert r.status_code == 200, r.text
    out = r.json()
    summ = out["summary"]
    assert not out["stale"] and summ["count"] == 2 and "Проанализировано кандидатов: 2" in summ["summary"]
    assert summ["leaders"] and summ["leaders"][0]["candidate_id"] == cands[0]["id"]
    assert any("Kubernetes" in g for g in summ["gaps"])
    # Новый анализ делает сводку устаревшей.
    files = [("files", ("third.txt", fixture_bytes("resume_good.txt") + "\nЕщё один".encode(), "text/plain"))]
    client.post(f"/api/vacancies/{v['id']}/candidates", files=files)
    assert client.get(f"/api/vacancies/{v['id']}/summary").json()["stale"] is True


def test_summary_needs_two_candidates(client):
    v = client.post("/api/vacancies", json={"title": "X", "requirements": [{"text": "Python", "kind": "must"}]}).json()
    r = client.post(f"/api/vacancies/{v['id']}/summary")
    assert r.status_code == 409 and "два" in r.json()["detail"]


def test_summary_sends_no_names(client, fixture_bytes, monkeypatch):
    from app.ai.mock import MockProvider

    seen = []
    orig = MockProvider.complete_json

    def spy(self, request):
        seen.append(request)
        return orig(self, request)

    monkeypatch.setattr(MockProvider, "complete_json", spy)
    v, cands = _vacancy(client, fixture_bytes)
    client.post(f"/api/vacancies/{v['id']}/summary")
    req = first(x for x in seen if x.task == "summarize_vacancy")
    names = [client.get(f"/api/candidates/{c['id']}").json()["display_name"] for c in cands]
    assert all(n not in req.user for n in names) and "К1" in req.user
