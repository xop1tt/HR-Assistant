"""Перенос данных из программы на сервер: сбор порций на компьютере и приём на сервере."""
import json

import httpx
import pytest

from app.db import close_session, open_session
from app.services import transfer


class FakeServer:
    """Сервер, который принимает вход и запоминает порции."""

    def __init__(self, role="admin", login_status=200):
        self.role, self.login_status, self.batches = role, login_status, []

    def post(self, path, json=None, headers=None, timeout=None):
        if path == "/api/auth/login":
            return httpx.Response(self.login_status, json={"role": self.role})
        self.batches.append(json)
        return httpx.Response(200, json={"added": len(json["candidates"]), "skipped": 0})


def _org(c):
    return c.get("/api/auth/me").json()["organization_id"]


def _make_data(client, fixture_bytes):
    reqs = [{"text": "Python от 3 лет", "kind": "must", "weight": 3}, {"text": "Docker", "kind": "nice"}]
    v = client.post("/api/vacancies", json={"title": "Python", "requirements": reqs}).json()
    files = [("files", ("good.txt", fixture_bytes("resume_good.txt"), "text/plain")),
             ("files", ("junior.txt", fixture_bytes("resume_junior.txt"), "text/plain"))]
    cands = client.post(f"/api/vacancies/{v['id']}/candidates", files=files).json()["candidates"]
    client.put(f"/api/candidates/{cands[0]['id']}/decision", json={"decision": "invite"})
    return v, cands


def _collect(client, server=None):
    server = server or FakeServer()
    org = _org(client)
    db = open_session(org)
    try:
        transfer.push(db, org, server, "owner@x.ru", "pw", transfer.Progress())
    finally:
        close_session(db)
    return server.batches


def test_transfer_roundtrip(client, new_client, fixture_bytes):
    v, cands = _make_data(client, fixture_bytes)
    before = client.get(f"/api/candidates/{cands[0]['id']}").json()
    batches = _collect(client)
    assert len(batches) == 1 and len(batches[0]["candidates"]) == 2
    assert batches[0]["vacancy"]["requirements"][0]["weight"] == 3
    json.dumps(batches)  # всё сериализуется
    # На «сервере» другая организация; исходную вакансию удаляем, чтобы id были свободны.
    assert client.delete(f"/api/vacancies/{v['id']}").status_code == 204
    server = new_client(org="Сервер")
    r = server.post("/api/admin/import", json=batches[0])
    assert r.status_code == 200, r.text
    assert r.json() == {"added": 2, "skipped": 0}
    got = server.get(f"/api/candidates/{cands[0]['id']}").json()
    assert got["score"] == before["score"] and got["decision"] == "invite" and got["status"] == "done"
    assert got["analysis"]["result"]["summary"] == before["analysis"]["result"]["summary"]
    assert server.get(f"/api/candidates/{cands[0]['id']}/file").content == fixture_bytes("resume_good.txt")
    assert [x["weight"] for x in server.get(f"/api/vacancies/{v['id']}").json()["requirements"]] == [3, 1]
    # Повтор ничего не дублирует.
    assert server.post("/api/admin/import", json=batches[0]).json() == {"added": 0, "skipped": 2}
    # Чужая организация не может «перехватить» уже перенесённую вакансию.
    other = new_client(org="Другая")
    assert other.post("/api/admin/import", json=batches[0]).status_code == 422


def test_transfer_needs_owner_account(client, fixture_bytes):
    _make_data(client, fixture_bytes)
    with pytest.raises(transfer.TransferError, match="владельца"):
        _collect(client, FakeServer(role="recruiter"))
    with pytest.raises(transfer.TransferError, match="email или пароль"):
        _collect(client, FakeServer(login_status=401))


def test_server_url_rules():
    assert transfer.check_server_url("https://hr.example.ru/app") == "https://hr.example.ru"
    assert transfer.check_server_url("http://192.168.1.10:8000") == "http://192.168.1.10:8000"
    with pytest.raises(transfer.TransferError):
        transfer.check_server_url("http://hr.example.ru")
    with pytest.raises(transfer.TransferError):
        transfer.check_server_url("ftp://x")


def test_transfer_endpoints_by_mode(client):
    # Сервер (не локальный режим): запуск переноса недоступен, приём — только владельцу.
    r = client.post("/api/transfer", json={"server_url": "https://x.ru", "email": "a@b.ru", "password": "p"})
    assert r.status_code == 403
    assert client.post("/api/admin/import", json={"vacancy": {}}).status_code == 422


def test_import_rejects_ids_that_are_not_uuid(client):
    # Из идентификаторов строится путь к файлу: «../» не должен уводить в чужую папку.
    vid = "a" * 32
    bad = {"vacancy": {"id": vid, "title": "P"},
           "candidates": [{"id": "../../other/x", "file": "", "status": "done"}]}
    assert client.post("/api/admin/import", json=bad).status_code == 422
    assert client.post("/api/admin/import", json={"vacancy": {"id": "../x"}}).status_code == 422


class Broken(FakeServer):
    """Сервер, который ломается при входе или на приёме данных."""

    def __init__(self, on_login=None, on_import=None):
        super().__init__()
        self.on_login, self.on_import = on_login, on_import

    def post(self, path, json=None, headers=None, timeout=None):
        answer = self.on_login if path == "/api/auth/login" else self.on_import
        if isinstance(answer, Exception):
            raise answer
        return answer or super().post(path, json, headers, timeout)


@pytest.mark.parametrize(("server", "text"), [
    (Broken(on_login=httpx.ConnectError("x")), "Сервер не отвечает: ConnectError"),
    (Broken(on_login=httpx.Response(502)), r"ошибкой при входе \(502\)"),
    (Broken(on_import=httpx.ReadTimeout("x")), "продолжит с того же места"),
    (Broken(on_import=httpx.Response(422, json={"detail": "Неверный формат данных"})), r"\(422\): Неверный формат данных"),
    (Broken(on_import=httpx.Response(502, text="Bad gateway")), r"Сервер не принял данные \(502\)$"),
])
def test_transfer_failures_are_explained(client, fixture_bytes, server, text):
    _make_data(client, fixture_bytes)
    with pytest.raises(transfer.TransferError, match=text):
        _collect(client, server)


def test_candidate_without_file_is_still_transferred(client, fixture_bytes, monkeypatch):
    """Файл мог удалиться по сроку хранения: текст и анализ всё равно переносятся."""
    _make_data(client, fixture_bytes)
    real, keys = transfer.get_storage(), []

    class FirstFileIsGone:
        @staticmethod
        def get(key):
            keys.append(key)
            if len(keys) == 1:
                raise FileNotFoundError(key)
            return real.get(key)

    monkeypatch.setattr(transfer, "get_storage", FirstFileIsGone)
    first, second = _collect(client)[0]["candidates"]
    assert first["file"] == "" and first["analyses"] and first["anonymized_text"]
    assert second["file"]


@pytest.fixture
def local_mode(monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "local_mode", True)
    transfer.progress.reset()
    yield
    transfer.progress.reset()


def _wait_transfer(client):
    import time

    for _ in range(500):
        s = client.get("/api/transfer").json()
        if s["state"] != "running":
            return s
        time.sleep(0.01)
    raise AssertionError("перенос не закончился")


BODY = {"server_url": "https://hr.example.ru", "email": "owner@example.ru", "password": "p"}


def test_transfer_runs_in_background(client, fixture_bytes, monkeypatch, request):
    _make_data(client, fixture_bytes)
    request.getfixturevalue("local_mode")
    opened = {}

    class Client(FakeServer):
        def __init__(self, **kw):
            super().__init__()
            opened.update(kw)

        def __enter__(self):
            return self

        def __exit__(self, *_):
            """Закрывать нечего."""

    monkeypatch.setattr(httpx, "Client", Client)
    r = client.post("/api/transfer", json=BODY)
    assert r.status_code == 200 and r.json()["server"] == "https://hr.example.ru"
    done = _wait_transfer(client)
    assert opened["base_url"] == "https://hr.example.ru" and opened["follow_redirects"] is False
    assert (done["state"], done["vacancies"], done["vacancies_total"], done["candidates"], done["candidates_total"]) == ("done", 1, 1, 2, 2)
    assert client.post("/api/admin/import", json={}).status_code == 403  # принимает только сервер


@pytest.mark.parametrize(("exc", "text"), [
    (transfer.TransferError("Сервер не принял email или пароль"), "Сервер не принял email или пароль"),
    (RuntimeError("подробности с ключом"), "Сбой переноса: RuntimeError"),
])
def test_background_failure_is_shown(client, monkeypatch, local_mode, exc, text):
    def push(*_):
        raise exc

    monkeypatch.setattr(transfer, "push", push)
    client.post("/api/transfer", json=BODY)
    s = _wait_transfer(client)
    assert (s["state"], s["error"]) == ("error", text)


def test_second_transfer_is_refused(client, local_mode):
    transfer.progress.state = "running"
    r = client.post("/api/transfer", json=BODY)
    assert r.status_code == 422 and r.json()["detail"] == "Перенос уже идёт"


VID, CID = "b" * 32, "c" * 32


def _batch(cand=None, analysis=None, **vacancy):
    c = {"id": CID, "status": "done", "file": "", "consent": "?", "file_name": "", "analyses": [], **(cand or {})}
    if analysis is not None:
        c["analyses"] = [{"result": {}, "score": 50, "recommendation": "mid", **analysis}]
    return {"vacancy": {"id": VID, "title": "", **vacancy}, "candidates": [c]}


@pytest.mark.parametrize(("batch", "text"), [
    (_batch({"decision": "hire"}), "Неверное решение"),
    (_batch(analysis={"result": "x"}), "Неверный формат анализа"),
    (_batch(analysis={"score": "много"}), "Неверный балл"),
    (_batch(analysis={"recommendation": "great"}), "Неверная рекомендация"),
    (_batch({"created_at": "вчера"}), "Неверный формат данных"),
    (_batch(requirements=[{"kind": "must"}]), "Неверный формат данных"),
])
def test_import_rejects_broken_batches(client, batch, text):
    r = client.post("/api/admin/import", json=batch)
    assert r.status_code == 422 and text in r.json()["detail"]
    assert client.get("/api/vacancies").json() == []  # ничего не осталось наполовину


def test_import_fills_gaps_and_requeues_unfinished(client):
    batch = _batch({"status": "processing", "source": "avito", "source_url": "javascript:alert(1)", "raw_text": "Python 5 лет"},
                   requirements=[{"text": "Python", "kind": "?", "weight": 9}])
    batch["candidates"].append({"id": "d" * 32, "consent": "withdrawn"})
    r = client.post("/api/admin/import", json=batch)
    assert r.json() == {"added": 1, "skipped": 1}, r.text  # отозвавшие согласие не переносятся
    v = client.get(f"/api/vacancies/{VID}").json()
    assert v["title"] == "Без названия" and [(x["kind"], x["weight"]) for x in v["requirements"]] == [("must", 3)]
    c = client.get(f"/api/candidates/{CID}").json()
    assert (c["file_name"], c["source"], c["source_url"], c["consent"]) == ("resume", "upload", "", "unknown")
    assert c["status"] != "processing"
    client.delete(f"/api/vacancies/{VID}")
