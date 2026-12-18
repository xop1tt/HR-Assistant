"""Этапы 3–4: согласие, сроки хранения, выгрузка, журнал, отчёты, повторный анализ, экспорт."""
import io
import json
import zipfile
from datetime import datetime, timedelta, timezone

REQS = [{"text": "Python от 3 лет", "kind": "must"}, {"text": "FastAPI или Django", "kind": "must"}]


def _setup(client, fixture_bytes, n=1):
    v = client.post("/api/vacancies", json={"title": "Python", "requirements": REQS}).json()
    files = [("files", (f"r{i}.txt", fixture_bytes("resume_good.txt") + f"\nРезюме №{i}".encode(), "text/plain")) for i in range(n)]
    cands = client.post(f"/api/vacancies/{v['id']}/candidates", files=files).json()["candidates"]
    return v, cands


def test_consent_and_withdrawal_deletes_everything(client, fixture_bytes):
    v, [cand] = _setup(client, fixture_bytes)
    r = client.put(f"/api/candidates/{cand['id']}/consent", json={"consent": "given"})
    assert r.json()["consent"] == "given"
    assert client.put(f"/api/candidates/{cand['id']}/consent", json={"consent": "withdrawn"}).status_code == 200
    assert client.get(f"/api/candidates/{cand['id']}").status_code == 404
    log = client.get("/api/audit").json()
    deleted = [e for e in log if e["action"] == "candidate.delete" and e["object_id"] == cand["id"]]
    assert deleted and "отозвал" in deleted[0]["details"]["reason"]


def test_export_candidate_data(client, fixture_bytes):
    _, [cand] = _setup(client, fixture_bytes)
    r = client.get(f"/api/candidates/{cand['id']}/export")
    data = json.loads(r.content)
    assert "korolev@example.com" in data["resume_text"]
    assert "korolev@example.com" not in data["text_sent_to_ai"]
    assert data["analyses"][0]["provider"] == "mock"


def test_retention_purge(client, fixture_bytes):
    from app.db import open_session
    from app.models import Candidate
    from app.services.retention import purge_expired

    _, [old, fresh] = _setup(client, fixture_bytes, n=2)
    org = client.get("/api/auth/me").json()["organization_id"]
    assert client.patch("/api/organization", json={"retention_days": 30}).json()["retention_days"] == 30
    with open_session(org) as db:
        db.get(Candidate, old["id"]).created_at = datetime.now(timezone.utc) - timedelta(days=31)
        db.commit()
    assert purge_expired() >= 1
    assert client.get(f"/api/candidates/{old['id']}").status_code == 404
    assert client.get(f"/api/candidates/{fresh['id']}").status_code == 200


def test_zip_upload_and_bad_entries(client, fixture_bytes):
    v = client.post("/api/vacancies", json={"title": "Zip", "requirements": REQS}).json()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("../../etc/a.txt", fixture_bytes("resume_good.txt"))
        zf.writestr("folder/b.txt", fixture_bytes("resume_junior.txt"))
        zf.writestr("photo.png", b"\x89PNG")
        zf.writestr("__MACOSX/._b.txt", b"x")
    r = client.post(f"/api/vacancies/{v['id']}/candidates", files=[("files", ("cvs.zip", buf.getvalue(), "application/zip"))])
    names = sorted(c["file_name"] for c in r.json()["candidates"])
    assert names == ["a.txt", "b.txt"]
    bad = client.post(f"/api/vacancies/{v['id']}/candidates", files=[("files", ("x.zip", b"not zip", "application/zip"))])
    assert bad.json()["errors"][0]["error"].startswith("Файл не похож")


def test_stale_after_requirement_change_and_reanalyze(client, fixture_bytes):
    v, [cand] = _setup(client, fixture_bytes)
    assert client.get(f"/api/vacancies/{v['id']}/candidates").json()[0]["stale"] is False
    client.patch(f"/api/vacancies/{v['id']}", json={"requirements": REQS + [{"text": "Docker", "kind": "nice"}]})
    assert client.get(f"/api/vacancies/{v['id']}/candidates").json()[0]["stale"] is True
    redone = client.post(f"/api/vacancies/{v['id']}/reanalyze").json()
    assert [x["id"] for x in redone] == [cand["id"]]
    after = client.get(f"/api/vacancies/{v['id']}/candidates").json()[0]
    assert after["stale"] is False and after["status"] == "done"
    assert client.post(f"/api/vacancies/{v['id']}/reanalyze").json() == []  # нечего пересчитывать


def test_duplicate_vacancy(client):
    v = client.post("/api/vacancies", json={"title": "Аналитик", "description": "d", "requirements": REQS}).json()
    d = client.post(f"/api/vacancies/{v['id']}/duplicate").json()
    assert d["id"] != v["id"] and d["title"] == "Аналитик (копия)"
    assert [r["text"] for r in d["requirements"]] == [r["text"] for r in REQS]


def test_matrix_xlsx(client, fixture_bytes):
    from openpyxl import load_workbook

    v, _ = _setup(client, fixture_bytes)
    r = client.get(f"/api/vacancies/{v['id']}/matrix.xlsx")
    ws = load_workbook(io.BytesIO(r.content)).active
    assert ws["A1"].value == "Python" and ws["A4"].value == "Алексей Королёв" and ws["E4"].value == "Да"


def test_matrix_xlsx_only_selected(client, fixture_bytes):
    from openpyxl import load_workbook

    v, cands = _setup(client, fixture_bytes, n=3)
    ids = [cands[2]["id"], cands[0]["id"], "чужой-id"]
    r = client.get(f"/api/vacancies/{v['id']}/matrix.xlsx", params={"ids": ",".join(ids)})
    ws = load_workbook(io.BytesIO(r.content)).active
    # Только отмеченные кандидаты, лишние id игнорируются.
    assert ws.max_row == 5


def test_xlsx_formula_injection_escaped():
    from app.services.export import _cell_text

    assert _cell_text("=HYPERLINK(\"x\")") == "'=HYPERLINK(\"x\")" and _cell_text("Иван") == "Иван"


def test_reports_and_permissions(client, new_client, fixture_bytes):
    v, [cand] = _setup(client, fixture_bytes)
    client.put(f"/api/candidates/{cand['id']}/decision", json={"decision": "invite"})
    m = client.get("/api/reports/metrics").json()
    assert m["decided"] == 1 and m["agreement_rate"] == 1.0
    usage = client.get("/api/reports/ai-usage").json()
    assert usage[0]["provider"] == "mock" and usage[0]["analyses"] >= 1

    client.post("/api/users", json={"email": "r2@hra.dev", "temporary_password": "temp-pass-123"})
    rec = new_client(register=False)
    rec.post("/api/auth/login", json={"email": "r2@hra.dev", "password": "temp-pass-123"})
    rec.post("/api/auth/password", json={"current_password": "temp-pass-123", "new_password": "new-pass-456"})
    assert rec.get("/api/audit").status_code == 403
    assert rec.patch("/api/organization", json={"retention_days": 0}).status_code == 403
    assert rec.get("/api/reports/metrics").status_code == 200


def test_unchanged_requirements_keep_ids(client):
    v = client.post("/api/vacancies", json={"title": "Ids", "requirements": REQS}).json()
    before = {r["text"]: r["id"] for r in v["requirements"]}
    after = client.patch(f"/api/vacancies/{v['id']}", json={"requirements": [REQS[1], {"text": "Новое", "kind": "nice"}, REQS[0]]}).json()
    ids = {r["text"]: r["id"] for r in after["requirements"]}
    assert ids["Python от 3 лет"] == before["Python от 3 лет"] and ids["FastAPI или Django"] == before["FastAPI или Django"]
    assert [r["text"] for r in after["requirements"]] == ["FastAPI или Django", "Новое", "Python от 3 лет"]
