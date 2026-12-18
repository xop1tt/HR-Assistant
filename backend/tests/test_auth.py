from tests.conftest import PASSWORD


def test_requires_login(new_client):
    c = new_client(register=False)
    assert c.get("/api/vacancies").status_code == 401
    assert c.get("/api/auth/me").status_code == 401


def test_csrf_header_required(client):
    from fastapi.testclient import TestClient

    raw = TestClient(client.app, cookies=client.cookies)
    assert raw.post("/api/vacancies", json={"title": "x"}).status_code == 403


def test_cookie_flags(new_client):
    c = new_client(register=False)
    r = c.post("/api/auth/register", json={"organization": "O", "email": "flags@hra.dev", "password": PASSWORD})
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie and "path=/api" in cookie


def test_login_logout_and_wrong_password(client, new_client):
    c = new_client(register=False)
    assert c.post("/api/auth/login", json={"email": client.email, "password": "wrong-pass-1"}).status_code == 401
    r = c.post("/api/auth/login", json={"email": client.email.upper(), "password": PASSWORD})
    assert r.status_code == 200 and r.json()["role"] == "admin"
    assert c.get("/api/auth/me").status_code == 200
    assert c.post("/api/auth/logout").status_code == 204
    assert c.get("/api/auth/me").status_code == 401


def test_login_rate_limit(client, new_client):
    c = new_client(register=False)
    for _ in range(5):
        c.post("/api/auth/login", json={"email": client.email, "password": "wrong-pass-1"})
    r = c.post("/api/auth/login", json={"email": client.email, "password": PASSWORD})
    assert r.status_code == 429


def test_weak_password_rejected(new_client):
    c = new_client(register=False)
    r = c.post("/api/auth/register", json={"organization": "O", "email": "weak@hra.dev", "password": "12345678901"})
    assert r.status_code == 422


def test_admin_creates_recruiter_who_must_change_password(client, new_client):
    r = client.post("/api/users", json={"email": "rec@hra.dev", "temporary_password": "temp-pass-123", "role": "recruiter"})
    assert r.status_code == 201
    rec = new_client(register=False)
    assert rec.post("/api/auth/login", json={"email": "rec@hra.dev", "password": "temp-pass-123"}).status_code == 200
    assert rec.get("/api/vacancies").status_code == 403  # сначала сменить пароль
    assert rec.post("/api/auth/password", json={"current_password": "temp-pass-123", "new_password": "new-pass-456"}).status_code == 204
    assert rec.get("/api/vacancies").status_code == 200
    assert rec.get("/api/users").status_code == 403  # не админ
    # Видит вакансии своей организации.
    v = client.post("/api/vacancies", json={"title": "Общая"}).json()
    assert rec.get(f"/api/vacancies/{v['id']}").status_code == 200


def test_disabled_user_loses_sessions(client, new_client):
    u = client.post("/api/users", json={"email": "off@hra.dev", "temporary_password": "temp-pass-123"}).json()
    other = new_client(register=False)
    other.post("/api/auth/login", json={"email": "off@hra.dev", "password": "temp-pass-123"})
    assert client.patch(f"/api/users/{u['id']}", json={"is_active": False}).status_code == 200
    assert other.get("/api/auth/me").status_code == 401
    assert other.post("/api/auth/login", json={"email": "off@hra.dev", "password": "temp-pass-123"}).status_code == 401


def test_admin_cannot_demote_self(client):
    me = client.get("/api/auth/me").json()
    assert client.patch(f"/api/users/{me['id']}", json={"role": "recruiter"}).status_code == 400


def test_users_are_scoped_to_org(client, new_client):
    other = new_client(org="Чужая")
    ids = {u["id"] for u in other.get("/api/users").json()}
    me = client.get("/api/auth/me").json()
    assert me["id"] not in ids
    assert other.patch(f"/api/users/{me['id']}", json={"name": "x"}).status_code == 404


def test_security_headers(client):
    r = client.get("/api/health")
    assert r.headers["x-frame-options"] == "DENY" and r.headers["x-content-type-options"] == "nosniff"
