"""Самостоятельная регистрация сотрудников: режимы «выключено / с одобрением / сразу»,
домены рабочей почты, одобрение и отклонение заявки, журнал. И cookie сеанса по http/https."""
import uuid

import pytest

from tests.conftest import PASSWORD, first


@pytest.fixture(autouse=True)
def _no_join_limit():
    from app.security import login_limiter

    login_limiter._fails.clear()


def _domain() -> str:
    return f"c{uuid.uuid4().hex[:10]}.ru"


def _join(c, email, password=PASSWORD, name="Ирина"):
    return c.post("/api/auth/join", json={"name": name, "email": email, "password": password})


def test_join_closed_by_default(client, new_client):
    d = _domain()
    assert client.get("/api/organization/security").json()["signup_mode"] == "off"
    r = _join(new_client(register=False), f"ira@{d}")
    assert r.status_code == 403 and "приглашение" in r.json()["detail"]


def test_join_open_mode_by_domain(client, new_client):
    d = _domain()
    r = client.patch("/api/organization/security", json={"signup_mode": "open", "signup_domains": [d.upper(), "@" + d]})
    assert r.status_code == 200 and r.json()["signup_domains"] == [d]
    assert new_client(register=False).get("/api/auth/config").json()["join_allowed"] is True

    c = new_client(register=False)
    assert _join(c, f"ira@other-{d}").status_code == 403
    assert _join(c, f"ira@{d}", password="short1").status_code == 422
    r = _join(c, f"Ira@{d}")
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["pending"] is False and body["user"]["role"] == "recruiter" and body["user"]["email"] == f"ira@{d}"
    assert c.get("/api/auth/me").status_code == 200
    assert _join(new_client(register=False), f"ira@{d}").status_code == 409

    events = [e for e in client.get("/api/audit").json() if e["action"] == "auth.signup"]
    assert events and events[0]["details"]["mode"] == "open"


def test_join_with_approval(client, new_client):
    d = _domain()
    client.patch("/api/organization/security", json={"signup_mode": "approval", "signup_domains": [d]})
    c = new_client(register=False)
    r = _join(c, f"petr@{d}", name="Пётр")
    assert r.status_code == 201 and r.json()["pending"] is True and r.json()["user"] is None
    assert "hra_session" not in r.headers.get("set-cookie", "")
    assert c.get("/api/auth/me").status_code == 401

    r = c.post("/api/auth/login", json={"email": f"petr@{d}", "password": PASSWORD})
    assert r.status_code == 403 and "одобрения" in r.json()["detail"]
    # Неверный пароль не раскрывает, что заявка есть.
    assert c.post("/api/auth/login", json={"email": f"petr@{d}", "password": "wrong-pass-9"}).status_code == 401

    users = client.get("/api/users").json()
    pending = first(u for u in users if u["email"] == f"petr@{d}")
    assert pending["signup_pending"] is True
    r = client.post(f"/api/users/{pending['id']}/approve")
    assert r.status_code == 200 and r.json()["signup_pending"] is False
    assert client.post(f"/api/users/{pending['id']}/approve").status_code == 404
    r = c.post("/api/auth/login", json={"email": f"petr@{d}", "password": PASSWORD})
    assert r.status_code == 200 and r.json()["role"] == "recruiter"
    actions = [e["action"] for e in client.get("/api/audit").json()]
    assert "user.approve" in actions


def test_reject_signup(client, new_client):
    d = _domain()
    client.patch("/api/organization/security", json={"signup_mode": "approval", "signup_domains": [d]})
    _join(new_client(register=False), f"spam@{d}")
    uid = first(u["id"] for u in client.get("/api/users").json() if u["email"] == f"spam@{d}")
    assert client.delete(f"/api/users/{uid}/signup").status_code == 204
    assert all(u["email"] != f"spam@{d}" for u in client.get("/api/users").json())
    # После отклонения адрес свободен.
    assert _join(new_client(register=False), f"spam@{d}").status_code == 201
    # Отклонить можно только заявку, а не действующего сотрудника.
    me = client.get("/api/auth/me").json()["id"]
    assert client.delete(f"/api/users/{me}/signup").status_code == 404


def test_join_scoped_to_admin_org(client, new_client):
    d = _domain()
    client.patch("/api/organization/security", json={"signup_mode": "approval", "signup_domains": [d]})
    _join(new_client(register=False), f"x@{d}")
    uid = first(u["id"] for u in client.get("/api/users").json() if u["email"] == f"x@{d}")
    other = new_client(org="Other")
    assert other.post(f"/api/users/{uid}/approve").status_code == 404
    assert other.delete(f"/api/users/{uid}/signup").status_code == 404


def test_any_domain_needs_single_org(client, new_client):
    # На сервере уже несколько организаций (тесты создают их), поэтому без списка доменов
    # нельзя понять, куда просится человек: регистрация не проходит.
    client.patch("/api/organization/security", json={"signup_mode": "open", "signup_domains": []})
    assert _join(new_client(register=False), f"who@{_domain()}").status_code == 403
    client.patch("/api/organization/security", json={"signup_mode": "off"})


def test_single_org_any_domain(monkeypatch):
    from app.api import auth

    class Org:
        def __init__(self):
            self.security = {"signup_mode": "open", "signup_domains": []}

    class DB:
        @staticmethod
        def scalars(_q):
            return [Org()]

        @staticmethod
        def scalar(_q):
            return 1

    assert auth._join_org(DB(), "a@anything.org")[0].__class__ is Org

    class DB2(DB):
        @staticmethod
        def scalar(_q):
            return 2

    assert auth._join_org(DB2(), "a@anything.org") is None


def test_security_patch_validates_signup(client):
    assert client.patch("/api/organization/security", json={"signup_mode": "maybe"}).status_code == 422
    assert client.patch("/api/organization/security", json={"signup_domains": ["not a domain"]}).status_code == 422
    assert client.patch("/api/organization/security", json={"signup_domains": [f"d{i}.ru" for i in range(21)]}).status_code == 422
    # Остальная политика при этом не сбрасывается.
    client.patch("/api/organization/security", json={"password_min_length": 14})
    r = client.patch("/api/organization/security", json={"signup_mode": "approval", "signup_domains": ["мояфирма.рф"]})
    assert r.json()["password_min_length"] == 14 and r.json()["signup_domains"] == ["xn--80aplbin0a1g.xn--p1ai"]


def test_session_cookie_secure_follows_origin(new_client, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "cookie_secure", True)
    c = new_client(register=False)
    email = f"o-{uuid.uuid4().hex[:6]}@hra.dev"
    r = c.post("/api/auth/register", json={"organization": "O", "email": email, "password": PASSWORD},
               headers={"Origin": "https://hr.example.ru"})
    assert "secure" in r.headers["set-cookie"].lower()
    # Сервер открыт по http: cookie с Secure браузер не сохранит, вход «пролетал» бы обратно на экран входа.
    r = c.post("/api/auth/login", json={"email": email, "password": PASSWORD}, headers={"Origin": "http://10.0.0.5:8000"})
    assert r.status_code == 200 and "secure" not in r.headers["set-cookie"].lower()
    r = c.post("/api/auth/login", json={"email": email, "password": PASSWORD})
    assert "secure" in r.headers["set-cookie"].lower()
    monkeypatch.setattr(get_settings(), "cookie_secure", False)
    r = c.post("/api/auth/login", json={"email": email, "password": PASSWORD}, headers={"Origin": "https://x.ru"})
    assert "secure" not in r.headers["set-cookie"].lower()
