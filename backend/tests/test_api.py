import threading
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from sqlalchemy import select, text

from app.db import SessionLocal, engine, is_postgres, set_org
from app.models import Candidate, Vacancy
from tests.conftest import first


def _create_vacancy(client, fixture_text):
    desc = fixture_text("vacancy.txt")
    extracted = client.post("/api/vacancies/extract-requirements", json={"description": desc})
    assert extracted.status_code == 200
    reqs = extracted.json()["requirements"]
    assert len(reqs) == 6
    r = client.post("/api/vacancies", json={"title": "Python-разработчик", "description": desc, "requirements": reqs})
    assert r.status_code == 201
    return r.json()


def test_full_flow(client, fixture_text, fixture_bytes):
    v = _create_vacancy(client, fixture_text)
    files = [
        ("files", ("korolev.txt", fixture_bytes("resume_good.txt"), "text/plain")),
        ("files", ("smirnova.txt", fixture_bytes("resume_junior.txt"), "text/plain")),
        ("files", ("scan.png", b"\x89PNG", "image/png")),
    ]
    up = client.post(f"/api/vacancies/{v['id']}/candidates", files=files)
    assert up.status_code == 201, up.text
    body = up.json()
    assert len(body["candidates"]) == 2 and body["errors"][0]["file_name"] == "scan.png"

    # Фоновые задачи TestClient выполняет сразу после ответа.
    cands = client.get(f"/api/vacancies/{v['id']}/candidates").json()
    assert [c["status"] for c in cands] == ["done", "done"]
    best = cands[0]
    assert best["display_name"] == "Алексей Королёв" and best["recommendation"] == "good"
    assert cands[1]["recommendation"] == "bad"

    detail = client.get(f"/api/candidates/{best['id']}").json()
    assert "korolev@example.com" not in detail["anonymized_text"]
    assert detail["analysis"]["provider"] == "mock"
    assert len(detail["analysis"]["result"]["requirements"]) == 6
    assert detail["removed_personal_data"]["email"] == 1
    # Цитаты-основания найдены в обезличенном тексте и указывают на него.
    checks = {x["requirement_id"]: x for x in detail["analysis"]["result"]["requirements"]}
    assert detail["evidence_spans"]
    for rid, (start, end) in detail["evidence_spans"].items():
        assert checks[rid]["status"] != "unknown"
        assert 0 <= start < end <= len(detail["anonymized_text"])

    m = client.get(f"/api/vacancies/{v['id']}/matrix").json()
    assert len(m["requirements"]) == 6 and len(m["rows"]) == 2
    assert {c["status"] for c in m["rows"][0]["cells"]} <= {"yes", "claimed", "no", "unknown"}

    d = client.put(f"/api/candidates/{best['id']}/decision", json={"decision": "invite"}).json()
    assert d["decision"] == "invite" and d["decided_at"]
    assert client.put(f"/api/candidates/{best['id']}/decision", json={"decision": "hire"}).status_code == 422
    # Отказ с причиной: причина из фиксированного списка, комментарий в журнале.
    worst = cands[1]
    r = client.put(f"/api/candidates/{worst['id']}/decision",
                   json={"decision": "reject", "reason": "experience", "comment": " мало опыта с FastAPI "})
    assert r.status_code == 200 and r.json()["decision"] == "reject"
    assert client.put(f"/api/candidates/{worst['id']}/decision",
                      json={"decision": "reject", "reason": "возраст"}).status_code == 422
    ev = [e for e in client.get("/api/audit").json() if e["action"] == "candidate.decision" and e["object_id"] == worst["id"]]
    assert ev and ev[0]["details"]["reason"] == "experience" and ev[0]["details"]["comment"] == "мало опыта с FastAPI"

    assert client.post(f"/api/candidates/{best['id']}/reanalyze").status_code == 200
    detail2 = client.get(f"/api/candidates/{best['id']}").json()
    assert detail2["status"] == "done"

    f = client.get(f"/api/candidates/{best['id']}/file")
    assert f.status_code == 200 and f.content == fixture_bytes("resume_good.txt")

    summary = first(x for x in client.get("/api/vacancies").json() if x["id"] == v["id"])
    assert summary["candidates_total"] == 2 and summary["candidates_good"] == 1


def test_organization_isolation(client, new_client, fixture_text):
    v = _create_vacancy(client, fixture_text)
    other = new_client(org="Другая компания")
    assert other.get(f"/api/vacancies/{v['id']}").status_code == 404
    assert all(x["id"] != v["id"] for x in other.get("/api/vacancies").json())


def test_upload_requires_requirements(client):
    v = client.post("/api/vacancies", json={"title": "Пустая"}).json()
    r = client.post(f"/api/vacancies/{v['id']}/candidates", files=[("files", ("a.txt", b"x", "text/plain"))])
    assert r.status_code == 400


def test_update_and_delete(client, fixture_text):
    v = _create_vacancy(client, fixture_text)
    r = client.patch(f"/api/vacancies/{v['id']}", json={"requirements": [{"text": "Go", "kind": "nice"}]}).json()
    assert [x["text"] for x in r["requirements"]] == ["Go"]
    assert client.delete(f"/api/vacancies/{v['id']}").status_code == 204
    assert client.get(f"/api/vacancies/{v['id']}").status_code == 404


def test_audit_is_written(client, fixture_text):
    from app.db import open_session
    from app.models import AuditEvent

    v = _create_vacancy(client, fixture_text)
    with open_session(client.get("/api/auth/me").json()["organization_id"]) as db:
        actions = [a.action for a in db.query(AuditEvent).filter(AuditEvent.object_id == v["id"])]
    assert actions == ["vacancy.create"]


def test_ai_status(client):
    assert client.get("/api/ai/status").json()["roles"]["strong"]["provider"] == "mock"


def test_duplicate_resume_is_not_uploaded_twice(client, fixture_text, fixture_bytes):
    v = _create_vacancy(client, fixture_text)
    good = fixture_bytes("resume_good.txt")
    same_other_format = good.decode("utf-8").upper().replace("\n", "  \n").encode("cp1251")
    up = client.post(f"/api/vacancies/{v['id']}/candidates", files=[
        ("files", ("korolev.txt", good, "text/plain")),
        ("files", ("korolev-copy.txt", same_other_format, "text/plain")),
    ]).json()
    assert len(up["candidates"]) == 1
    assert up["errors"][0]["file_name"] == "korolev-copy.txt" and "уже загружено" in up["errors"][0]["error"]
    again = client.post(f"/api/vacancies/{v['id']}/candidates", files=[("files", ("k.txt", good, "text/plain"))]).json()
    assert again["candidates"] == [] and "уже загружено" in again["errors"][0]["error"]
    # В другую вакансию то же резюме загружается: это другой отбор.
    v2 = _create_vacancy(client, fixture_text)
    other = client.post(f"/api/vacancies/{v2['id']}/candidates", files=[("files", ("k.txt", good, "text/plain"))]).json()
    assert len(other["candidates"]) == 1


def test_same_resume_from_two_uploads_at_once_is_saved_once(client, fixture_text, fixture_bytes, monkeypatch):
    """Двойное нажатие: вторая загрузка проходит целиком, пока первая ещё разбирает тот же файл."""
    from app.api import routes
    from app.services import retention

    url = f"/api/vacancies/{_create_vacancy(client, fixture_text)['id']}/candidates"
    files = [("files", ("k.txt", fixture_bytes("resume_good.txt"), "text/plain"))]
    real, deleted, inner = routes.anonymize, [], []

    def slow(text):
        if not inner:  # первая загрузка уже проверила повторы и ещё ничего не записала
            inner.append(None)
            inner.append(client.post(url, files=files).json())
        return real(text)

    monkeypatch.setattr(routes, "anonymize", slow)
    def broken(key):
        deleted.append(key)
        raise OSError("хранилище недоступно")

    monkeypatch.setattr(retention, "get_storage", lambda: SimpleNamespace(delete=broken))
    late = client.post(url, files=files)
    assert late.status_code == 201, late.text
    assert len(inner[1]["candidates"]) == 1
    assert late.json()["candidates"] == [] and "уже загружено" in late.json()["errors"][0]["error"]
    assert len(client.get(url).json()) == 1
    assert len(deleted) == 1  # файл непринятой копии удаляется, а сбой хранилища не портит уже готовый ответ


@pytest.mark.skipif(engine.dialect.name != "postgresql", reason="нужен PostgreSQL")
def test_upload_waits_for_another_server_process(client, fixture_text, fixture_bytes, monkeypatch):
    """Второй процесс сервера уже пишет то же резюме, но ещё не закончил: сверка повторов дожидается его."""
    from app.services.extraction import extract_text, text_fingerprint

    vacancy = _create_vacancy(client, fixture_text)["id"]
    org = client.get("/api/auth/me").json()["organization_id"]
    data = fixture_bytes("resume_good.txt")
    files = [("files", ("k.txt", data, "text/plain"))]
    waiting = text("select count(*) from pg_locks where not granted")
    with SessionLocal() as other, ThreadPoolExecutor(1) as pool:
        set_org(other, org)
        other.execute(select(Vacancy.id).where(Vacancy.id == vacancy).with_for_update(key_share=True))
        other.add(Candidate(organization_id=org, vacancy_id=vacancy, file_name="k.txt", storage_key="x", display_name="Копия",
                            raw_text="", anonymized_text="", text_hash=text_fingerprint(extract_text(data, "k.txt")), status="done"))
        other.flush()
        upload = pool.submit(client.post, f"/api/vacancies/{vacancy}/candidates", files=files)
        deadline = time.monotonic() + 20
        while not other.scalar(waiting) and not upload.done():
            assert time.monotonic() < deadline
            time.sleep(0.05)
        other.commit()
        body = upload.result(20).json()
    assert body["candidates"] == [] and "уже загружено (Алексей Королёв)" in body["errors"][0]["error"]


def test_upload_does_not_lock_the_database_while_files_are_parsed(client, fixture_text, fixture_bytes, monkeypatch):
    """Пока разбирается второй файл пачки, остальные могут писать: решение по кандидату не ждёт конца загрузки."""
    from app.api import routes

    vacancy = _create_vacancy(client, fixture_text)
    real, parsed = routes.extract_text, []

    def parse(data, name):
        parsed.append(name)
        with SessionLocal() as db:
            if not is_postgres(db):  # в SQLite пишет кто-то один: замок загрузки был бы виден сразу
                db.execute(text("PRAGMA busy_timeout = 100"))
                db.execute(text("BEGIN IMMEDIATE"))
                db.rollback()
                db.execute(text("PRAGMA busy_timeout = 30000"))  # соединение вернётся в пул
        return real(data, name)

    monkeypatch.setattr(routes, "extract_text", parse)
    files = [("files", (f"{i}.txt", fixture_bytes("resume_good.txt") + f"\nПроект {i}".encode(), "text/plain")) for i in range(3)]
    r = client.post(f"/api/vacancies/{vacancy['id']}/candidates", files=files)
    assert r.status_code == 201, r.text
    assert len(parsed) == 3 and [c["file_name"] for c in r.json()["candidates"]] == ["0.txt", "1.txt", "2.txt"]


def test_upload_returns_the_connection_while_files_are_parsed(client, fixture_text, fixture_bytes, monkeypatch):
    """Соединений с базой 15: если загрузка держит своё, пока ищет имена, полтора десятка загрузок останавливают всех."""
    from app.api import routes
    from app.db import engine

    url = f"/api/vacancies/{_create_vacancy(client, fixture_text)['id']}/candidates"
    busy = []

    def watch(name):
        real = getattr(routes, name)
        monkeypatch.setattr(routes, name, lambda *args: (busy.append(engine.pool.checkedout()), real(*args))[1])

    watch("extract_text")
    watch("anonymize")
    files = [("files", (f"{i}.txt", fixture_bytes("resume_good.txt") + f"\nПроект {i}".encode(), "text/plain")) for i in range(2)]
    r = client.post(url, files=files)
    assert r.status_code == 201, r.text
    assert len(r.json()["candidates"]) == 2
    assert busy == [0, 0, 0, 0]


def test_names_are_searched_in_two_threads_at_most(client, fixture_text, fixture_bytes, monkeypatch):
    """Поиск имён занимает процессор целиком: чем больше загрузок считают сразу, тем дольше ждут остальные запросы."""
    from app.api import routes

    url = f"/api/vacancies/{_create_vacancy(client, fixture_text)['id']}/candidates"
    real, lock, now, most = routes.anonymize, threading.Lock(), [0], [0]

    def count(text):
        with lock:
            now[0] += 1
            most[0] = max(most[0], now[0])
        time.sleep(0.1)
        try:
            return real(text)
        finally:
            with lock:
                now[0] -= 1

    def upload(i):
        body = fixture_bytes("resume_good.txt") + f"\nПроект {i}".encode()
        return client.post(url, files=[("files", (f"{i}.txt", body, "text/plain"))]).status_code

    monkeypatch.setattr(routes, "anonymize", count)
    with client, ThreadPoolExecutor(6) as pool:  # with client: один цикл событий на все запросы, как в работе
        assert list(pool.map(upload, range(6))) == [201] * 6
    assert most[0] == 2
