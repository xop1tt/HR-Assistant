"""Локальный режим настольной программы: первый вход по токену программы, затем по логину и паролю."""
from datetime import UTC

import pytest
from fastapi.testclient import TestClient

from tests.conftest import PASSWORD


@pytest.fixture
def local(app, monkeypatch):
    from app.config import get_settings

    s = get_settings()
    monkeypatch.setattr(s, "local_mode", True)
    monkeypatch.setattr(s, "local_token", "t" * 43)
    c = TestClient(app, headers={"X-Requested-With": "hra"})
    with c:
        yield c
    # База общая для всех тестов: возвращаем владельца программы в состояние «не настроен».
    from sqlalchemy import update

    from app.api.auth import LOCAL_EMAIL
    from app.db import SessionLocal
    from app.models import User

    db = SessionLocal()
    db.execute(update(User).where(User.recovery_hash.is_not(None)).values(
        email=LOCAL_EMAIL, recovery_hash=None, totp_enabled_at=None))
    db.commit()
    db.close()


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


def test_local_mode_has_no_signup_or_staff(local):
    assert local.get("/api/auth/config").json()["local_mode"] is True
    assert local.get("/api/auth/config").json()["signup_allowed"] is False
    body = {"organization": "X", "email": "a@b.ru", "password": PASSWORD}
    assert local.post("/api/auth/register", json=body).status_code == 403
    assert local.post("/api/auth/login", json={"email": "a@b.ru", "password": "x"}).status_code == 401
    local.get("/api/auth/local", params={"token": "t" * 43}, follow_redirects=False)
    r = local.post("/api/users", json={"email": "r@b.ru", "role": "recruiter", "temporary_password": PASSWORD})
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
    assert r.status_code == 200 and started[0][1:] == ("https://hr.example.ru", "o@x.ru", "p", "")
    assert local.get("/api/transfer").status_code == 200
    # Приглашать и принимать данные в локальном режиме нельзя.
    assert local.post("/api/admin/import", json={}).status_code == 403
    assert local.post("/api/users/invites", json={}).status_code == 403


def test_local_mode_ignores_idle_timeout(local):
    """Настольная программа: один человек на своём компьютере, выход при бездействии не применяется."""
    from datetime import datetime, timedelta

    from app.db import SessionLocal
    from app.models import AuthSession, Organization
    from app.security import token_hash

    local.get("/api/auth/local", params={"token": "t" * 43}, follow_redirects=False)
    me = local.get("/api/auth/me").json()
    db = SessionLocal()
    db.get(Organization, me["organization_id"]).security = {"idle_minutes": 5}
    db.get(AuthSession, token_hash(local.cookies.get("hra_session"))).last_seen_at = \
        datetime.now(UTC) - timedelta(hours=3)
    db.commit()
    db.close()
    assert local.get("/api/auth/me").status_code == 200


TOKEN = {"token": "t" * 43}
SETUP = {"login": "Maks", "name": "Макс", "password": PASSWORD}


def _setup(local) -> str:
    local.get("/api/auth/local", params=TOKEN, follow_redirects=False)
    me = local.get("/api/auth/me").json()
    assert me["setup_required"] is True
    r = local.post("/api/auth/local/setup", json=SETUP)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["user"]["setup_required"] is False and out["user"]["email"] == "maks" and out["user"]["name"] == "Макс"
    return out["recovery_code"]


def test_first_run_setup_then_password_login(local):
    code = _setup(local)
    assert len(code) == 23 and code.count("-") == 3
    # Повторно мастер не запускается.
    assert local.post("/api/auth/local/setup", json=SETUP).status_code == 409
    # После настройки токен запуска больше не входит сам: нужен пароль.
    local.cookies.clear()
    local.get("/api/auth/local", params=TOKEN, follow_redirects=False)
    assert local.get("/api/auth/me").status_code == 401
    assert local.post("/api/auth/login", json={"email": "maks", "password": "wrong-pass-1"}).status_code == 401
    r = local.post("/api/auth/login", json={"email": " MAKS ", "password": SETUP["password"]})
    assert r.status_code == 200
    # Без «запомнить» cookie живёт до закрытия программы.
    assert "max-age" not in r.headers["set-cookie"].lower()
    local.cookies.clear()
    r = local.post("/api/auth/login", json={"email": "maks", "password": SETUP["password"], "remember": True})
    assert "max-age=2592000" in r.headers["set-cookie"].lower()
    assert local.get("/api/auth/me").json()["email"] == "maks"
    assert local.post("/api/auth/logout").status_code == 204
    assert local.get("/api/auth/me").status_code == 401


def test_setup_checks_login_and_password(local):
    local.get("/api/auth/local", params=TOKEN, follow_redirects=False)
    assert local.post("/api/auth/local/setup", json={**SETUP, "login": "a b"}).status_code == 422
    assert local.post("/api/auth/local/setup", json={**SETUP, "password": "short"}).status_code == 422
    assert local.get("/api/auth/me").json()["setup_required"] is True


def test_recovery_code_resets_password(local):
    code = _setup(local)
    vac = local.post("/api/vacancies", json={"title": "Аналитик", "description": "", "requirements": []}).json()
    local.cookies.clear()
    bad = {"login": "maks", "recovery_code": "AAAAA-BBBBB-CCCCC-DDDDD", "new_password": "new-horse-777"}
    assert local.post("/api/auth/recover", json=bad).status_code == 401
    r = local.post("/api/auth/recover", json={**bad, "recovery_code": code.lower().replace("-", " ")})
    assert r.status_code == 200, r.text
    new_code = r.json()["recovery_code"]
    assert new_code != code
    # Вошли сразу, данные на месте; старый код больше не действует, новый пароль работает.
    assert local.get(f"/api/vacancies/{vac['id']}").status_code == 200
    assert local.post("/api/auth/recover", json={**bad, "recovery_code": code}).status_code == 401
    local.cookies.clear()
    assert local.post("/api/auth/login", json={"email": "maks", "password": "new-horse-777"}).status_code == 200


def test_new_recovery_code_needs_password(local):
    code = _setup(local)
    assert local.post("/api/auth/recovery-code", json={"password": "wrong-pass-1"}).status_code == 400
    r = local.post("/api/auth/recovery-code", json={"password": SETUP["password"]})
    assert r.status_code == 200 and r.json()["recovery_code"] != code
    local.cookies.clear()
    old = {"login": "maks", "recovery_code": code, "new_password": "new-horse-777"}
    assert local.post("/api/auth/recover", json=old).status_code == 401


def test_profile_name_and_login(local):
    _setup(local)
    assert local.patch("/api/auth/me", json={"name": "Максим"}).json()["name"] == "Максим"
    assert local.patch("/api/auth/me", json={"login": "max2"}).status_code == 400  # без пароля
    r = local.patch("/api/auth/me", json={"login": "max2", "current_password": SETUP["password"]})
    assert r.status_code == 200 and r.json()["email"] == "max2"
    # Владелец с новым логином остаётся тем же человеком: токен запуска не создаёт второго.
    local.cookies.clear()
    local.get("/api/auth/local", params=TOKEN, follow_redirects=False)
    assert local.post("/api/auth/login", json={"email": "max2", "password": SETUP["password"]}).status_code == 200


def test_local_only_endpoints_closed_on_server(client):
    assert client.post("/api/auth/recover", json={"login": "a", "recovery_code": "b", "new_password": "c"}).status_code == 404


def test_avatar_upload_and_delete(local):
    import io

    from PIL import Image

    _setup(local)
    buf = io.BytesIO()
    Image.new("RGB", (400, 300), "red").save(buf, "PNG")
    r = local.put("/api/me/avatar", files={"file": ("me.png", buf.getvalue(), "image/png")})
    assert r.status_code == 200 and r.json()["avatar_version"] == 1
    assert local.get("/api/auth/me").json()["avatar_version"] == 1
    img = Image.open(io.BytesIO(local.get("/api/me/avatar").content))
    assert img.size == (256, 256)
    assert local.delete("/api/me/avatar").json()["avatar_version"] == 0
    assert local.get("/api/me/avatar").status_code == 404
