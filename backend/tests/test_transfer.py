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
