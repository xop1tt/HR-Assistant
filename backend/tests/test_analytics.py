"""Этап 8: аналитика найма и права ролей «Владелец / Рекрутер»."""
from tests.conftest import PASSWORD, make_client

REQS = [{"text": "Python от 3 лет", "kind": "must"}, {"text": "FastAPI или Django", "kind": "must"}]


def _setup(client, fixture_bytes, names=("resume_good.txt", "resume_good.txt", "resume_good.txt")):
    v = client.post("/api/vacancies", json={"title": "Python", "requirements": REQS}).json()
    files = [("files", (f"r{i}.txt", fixture_bytes(n) + f"\nРезюме №{i}".encode(), "text/plain")) for i, n in enumerate(names)]
    cands = client.post(f"/api/vacancies/{v['id']}/candidates", files=files).json()["candidates"]
    return v, cands


def _recruiter(client, app, email):
    client.post("/api/users", json={"email": email, "name": "Рекрутер", "role": "recruiter", "temporary_password": PASSWORD + "x"})
    rec = make_client(app, register=False)
    rec.post("/api/auth/login", json={"email": email, "password": PASSWORD + "x"})
    rec.post("/api/auth/password", json={"current_password": PASSWORD + "x", "new_password": PASSWORD + "y"})
    return rec


def test_funnel_agreement_and_reasons(client, fixture_bytes):
    v, cands = _setup(client, fixture_bytes)
    recs = {x["id"]: client.get(f"/api/candidates/{x['id']}").json()["recommendation"] for x in cands}
    a, b, _ = cands
    client.put(f"/api/candidates/{a['id']}/decision", json={"decision": "invite"})
    client.put(f"/api/candidates/{b['id']}/decision", json={"decision": "reject", "reason": "conditions"})
    r = client.get(f"/api/reports/analytics?days=30&vacancy_id={v['id']}").json()
    assert r["funnel"] == {"uploaded": 3, "analyzed": 3, "decided": 2, "invited": 1}
    m = r["agreement"]["matrix"]
    assert m[recs[a["id"]]]["invite"] >= 1 and m[recs[b["id"]]]["reject"] >= 1
    assert r["agreement"]["decided"] == 2
    expected = sum([recs[a["id"]] == "good", recs[b["id"]] == "bad"]) / 2
    assert r["agreement"]["rate"] == expected
    assert r["reject_reasons"] == {"conditions": 1}
    assert r["median_hours_to_decision"] is not None
    assert r["recruiters"][0]["decided"] == 2
    # Владелец видит расход и сроки хранения.
    assert r["spend"]["total"] == 0 and len(r["spend"]["by_month"]) == 6
    assert r["retention"]["days"] == 180 and r["retention"]["due_7d"] == 0

    all_ = client.get("/api/reports/analytics?days=0").json()
    assert any(x["id"] == v["id"] and x["uploaded"] == 3 for x in all_["vacancies"])
    assert client.get("/api/reports/analytics?days=13").status_code == 422


def test_recruiter_sees_only_own_rows_and_no_spend(client, app, fixture_bytes):
    v, cands = _setup(client, fixture_bytes)
    client.put(f"/api/candidates/{cands[0]['id']}/decision", json={"decision": "invite"})
    rec = _recruiter(client, app, "rec-analytics@hra.dev")
    try:
        rec.put(f"/api/candidates/{cands[1]['id']}/decision", json={"decision": "reserve"})
        r = rec.get("/api/reports/analytics").json()
        assert r["spend"] is None and r["retention"] is None
        assert [x["name"] for x in r["recruiters"]] == ["Рекрутер"]
        assert r["funnel"]["decided"] == 2  # воронка общая
    finally:
        rec.__exit__(None, None, None)


def test_owner_only_actions(client, app, fixture_bytes):
    v, cands = _setup(client, fixture_bytes, names=("resume_good.txt",))
    rec = _recruiter(client, app, "rec-roles@hra.dev")
    try:
        assert rec.delete(f"/api/vacancies/{v['id']}").status_code == 403
        assert rec.get(f"/api/candidates/{cands[0]['id']}/export").status_code == 403
        # Решения, повторный анализ и удаление кандидата по просьбе остаются у рекрутера.
        assert rec.put(f"/api/candidates/{cands[0]['id']}/decision", json={"decision": "reserve"}).status_code == 200
        assert rec.delete(f"/api/candidates/{cands[0]['id']}").status_code == 204
    finally:
        rec.__exit__(None, None, None)
    assert client.delete(f"/api/vacancies/{v['id']}").status_code == 204
