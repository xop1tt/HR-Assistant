"""Этап 6 «Досье»: «Сегодня», очередь обработки, версии анализа, история кандидата."""
from app import jobs
from app.db import close_session, open_session
from app.models import Candidate, Job
from tests.conftest import first

REQS = [{"text": "Python от 3 лет", "kind": "must"}, {"text": "FastAPI или Django", "kind": "must"}]


def _setup(client, fixture_bytes):
    v = client.post("/api/vacancies", json={"title": "Python", "requirements": REQS}).json()
    files = [("files", ("r.txt", fixture_bytes("resume_good.txt"), "text/plain"))]
    cand = client.post(f"/api/vacancies/{v['id']}/candidates", files=files).json()["candidates"][0]
    return v, cand


def test_today_counts(client, fixture_bytes):
    v, cand = _setup(client, fixture_bytes)
    t = client.get("/api/today").json()
    row = first(x for x in t["vacancies"] if x["id"] == v["id"])
    assert row == {**row, "total": 1, "new_24h": 1, "awaiting_decision": 1, "in_progress": 0, "errors": 0, "stale": 0}
    client.put(f"/api/candidates/{cand['id']}/decision", json={"decision": "invite"})
    t = client.get("/api/today").json()
    assert first(x for x in t["vacancies"] if x["id"] == v["id"])["awaiting_decision"] == 0
    assert t["decided_by_me_24h"] >= 1


def test_versions_show_changes_after_requirement_edit(client, fixture_bytes):
    v, cand = _setup(client, fixture_bytes)
    client.patch(f"/api/vacancies/{v['id']}", json={"requirements": [*REQS, {"text": "Kubernetes", "kind": "nice"}]})
    client.post(f"/api/vacancies/{v['id']}/reanalyze")
    versions = client.get(f"/api/candidates/{cand['id']}/analyses").json()
    assert len(versions) == 2
    new, old = versions
    assert new["current_requirements"] is True and old["current_requirements"] is False
    assert new["fallback"] is False and new["score_delta"] == new["score"] - old["score"]
    # Новое требование появилось только во второй версии: before пустой.
    assert any(ch["text"] == "Kubernetes" and ch["before"] is None for ch in new["changes"])

    hist = client.get(f"/api/candidates/{cand['id']}/history").json()
    actions = [h["action"] for h in hist]
    assert actions.count("analysis.done") == 2 and actions[-1] == "candidate.upload"


def test_queue_stages(client, fixture_bytes):
    v, cand = _setup(client, fixture_bytes)
    assert client.get(f"/api/vacancies/{v['id']}/queue").json() == []  # всё готово
    # Имитируем ожидание повторной попытки: кандидат в работе, задача вернулась в очередь после сбоя.
    org = client.get("/api/auth/me").json()["organization_id"]
    db = open_session(org)  # с организацией: в PostgreSQL действует RLS
    try:
        c = db.get(Candidate, cand["id"])
        c.status = "processing"
        job = Job(organization_id=c.organization_id, kind="analyze_candidate",
                  payload={"candidate_id": c.id}, status="queued", attempts=1)
        db.add(job)
        db.commit()
    finally:
        close_session(db)
    q = client.get(f"/api/vacancies/{v['id']}/queue").json()
    assert len(q) == 1 and q[0]["candidate_id"] == cand["id"]
    assert q[0]["stage"] == "retry" and q[0]["position"] == 1
    assert "openai" not in q[0]["message"].lower()  # текст сбоя провайдера наружу не отдаём
    assert jobs  # модуль очереди импортируется


def test_other_org_cannot_read_history(client, new_client, fixture_bytes):
    _, cand = _setup(client, fixture_bytes)
    other = new_client(org="Чужая")
    assert other.get(f"/api/candidates/{cand['id']}/history").status_code == 404
    assert other.get(f"/api/candidates/{cand['id']}/analyses").status_code == 404
