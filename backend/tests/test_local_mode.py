"""Локальный режим настольной программы: вход по токену программы, без регистрации и паролей."""
import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def local(app, monkeypatch):
    from app.config import get_settings

    s = get_settings()
    monkeypatch.setattr(s, "local_mode", True)
    monkeypatch.setattr(s, "local_token", "t" * 43)
    c = TestClient(app, headers={"X-Requested-With": "hra"})
    with c:
        yield c


def test_local_login_needs_right_token(local):
    assert local.get("/api/auth/local", params={"token": "wrong"}, follow_redirects=False).status_code == 404
    assert local.get("/api/auth/me").status_code == 401


def test_local_login_opens_workspace_as_owner(local):
    r = local.get("/api/auth/local", params={"token": "t" * 43}, follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/"
    me = local.get("/api/auth/me").json()
    assert me["role"] == "admin" and me["local_mode"] is True
    # Повторный запуск программы — тот же владелец, а не новая организация.
    local.cookies.clear()
    local.get("/api/auth/local", params={"token": "t" * 43}, follow_redirects=False)
    assert local.get("/api/auth/me").json()["id"] == me["id"]
    v = local.post("/api/vacancies", json={"title": "Аналитик", "description": "", "requirements": []})
    assert v.status_code == 201, v.text


def test_local_mode_has_no_signup_login_or_staff(local):
    assert local.get("/api/auth/config").json()["local_mode"] is True
    assert local.get("/api/auth/config").json()["signup_allowed"] is False
    body = {"organization": "X", "email": "a@b.ru", "password": "correct-horse-42"}
    assert local.post("/api/auth/register", json=body).status_code == 403
    assert local.post("/api/auth/login", json={"email": "a@b.ru", "password": "x"}).status_code == 403
    local.get("/api/auth/local", params={"token": "t" * 43}, follow_redirects=False)
    r = local.post("/api/users", json={"email": "r@b.ru", "role": "recruiter", "temporary_password": "correct-horse-42"})
    assert r.status_code == 403


def test_local_endpoint_is_closed_on_server(client):
    from app.config import get_settings

    assert get_settings().local_mode is False
    assert client.get("/api/auth/local", params={"token": ""}, follow_redirects=False).status_code == 404
    assert client.get("/api/auth/me").json()["local_mode"] is False


def test_transfer_starts_in_local_mode(local, monkeypatch):
    from app.services import transfer

    local.get("/api/auth/local", params={"token": "t" * 43}, follow_redirects=False)
    started = []
    monkeypatch.setattr(transfer, "start", lambda *a: started.append(a))
    r = local.post("/api/transfer", json={"server_url": "https://hr.example.ru", "email": "o@x.ru", "password": "p"})
    assert r.status_code == 200 and started[0][1:] == ("https://hr.example.ru", "o@x.ru", "p")
    assert local.get("/api/transfer").status_code == 200
    # Приглашать и принимать данные в локальном режиме нельзя.
    assert local.post("/api/admin/import", json={}).status_code == 403
    assert local.post("/api/users/invites", json={}).status_code == 403


def test_local_mode_ignores_idle_timeout(local):
    """Настольная программа: один человек на своём компьютере, выход при бездействии не применяется."""
    from datetime import datetime, timedelta, timezone

    from app.db import SessionLocal
    from app.models import AuthSession, Organization
    from app.security import token_hash

    local.get("/api/auth/local", params={"token": "t" * 43}, follow_redirects=False)
    me = local.get("/api/auth/me").json()
    db = SessionLocal()
    db.get(Organization, me["organization_id"]).security = {"idle_minutes": 5}
    db.get(AuthSession, token_hash(local.cookies.get("hra_session"))).last_seen_at = \
        datetime.now(timezone.utc) - timedelta(hours=3)
    db.commit()
    db.close()
    assert local.get("/api/auth/me").status_code == 200
    assert local.post("/api/auth/logout-all").status_code == 403
