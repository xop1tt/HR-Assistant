"""Политика безопасности организации: выход при бездействии, требования к паролю, срок действия пароля,
завершение сеансов, учёт просмотров карточек и выгрузка журнала."""
import csv
import io
import uuid
from datetime import UTC, datetime, timedelta

from tests.conftest import PASSWORD, first, make_client
from tests.test_api import _create_vacancy

STAFF_PASSWORD = f"Bb2-{uuid.uuid4().hex[:12]}"  # новый при каждом запуске, как PASSWORD


def _db():
    from app.db import SessionLocal

    return SessionLocal()


def _session_row(client):
    from app.models import AuthSession
    from app.security import token_hash

    return AuthSession, token_hash(client.cookies.get("hra_session"))


def _shift_seen(client, minutes: int):
    Model, sid = _session_row(client)
    db = _db()
    s = db.get(Model, sid)
    s.last_seen_at = datetime.now(UTC) - timedelta(minutes=minutes)
    db.commit()
    db.close()


def _seen(client):
    Model, sid = _session_row(client)
    db = _db()
    v = db.get(Model, sid).last_seen_at
    db.close()
    return v if v.tzinfo else v.replace(tzinfo=UTC)


def _staff(app, admin, role="recruiter", password=STAFF_PASSWORD):
    email = f"u-{uuid.uuid4().hex[:8]}@hra.dev"
    r = admin.post("/api/users", json={"email": email, "name": "Тест", "role": role, "temporary_password": password})
    assert r.status_code == 201, r.text
    c = make_client(app, register=False)
    assert c.post("/api/auth/login", json={"email": email, "password": password}).status_code == 200
    assert c.post("/api/auth/password", json={"current_password": password, "new_password": "New-pass-2026!"}).status_code == 204
    return c, r.json()["id"], email


def test_defaults_and_validation(client):
    p = client.get("/api/organization/security").json()
    assert p["idle_minutes"] == 0 and p["password_min_length"] == 10 and p["password_classes"] == 2
    assert p["password_max_age_days"] == 0 and p["session_hours"] == 12
    for bad in ({"idle_minutes": 3}, {"idle_minutes": 1000}, {"password_min_length": 8}, {"password_classes": 5},
                {"password_max_age_days": 10}):
        assert client.patch("/api/organization/security", json=bad).status_code == 422, bad
    r = client.patch("/api/organization/security", json={"idle_minutes": 30, "password_max_age_days": 0})
    assert r.status_code == 200 and r.json()["idle_minutes"] == 30
    events = client.get("/api/audit").json()
    assert events[0]["action"] == "organization.security" and events[0]["details"]["idle_minutes"] == 30


def test_policy_admin_only(app, client):
    staff, _, _ = _staff(app, client)
    assert staff.get("/api/organization/security").status_code == 403
    assert staff.patch("/api/organization/security", json={"idle_minutes": 5}).status_code == 403
    staff.__exit__(None, None, None)


def test_idle_timeout(client):
    client.patch("/api/organization/security", json={"idle_minutes": 15})
    _shift_seen(client, 10)
    assert client.get("/api/auth/me").status_code == 200
    _shift_seen(client, 16)
    r = client.get("/api/auth/me")
    assert r.status_code == 401 and "бездействия" in r.json()["detail"]
    # Сессия удалена: повторный запрос тоже не пройдёт, даже если время поправить.
    assert client.get("/api/vacancies").status_code == 401


def test_background_refresh_does_not_extend_session(client):
    client.patch("/api/organization/security", json={"idle_minutes": 15})
    _shift_seen(client, 10)
    before = _seen(client)
    # Интерфейс сообщает, что человек ничего не делает 9 минут: время активности почти не сдвигается.
    assert client.get("/api/today", headers={"X-HRA-Idle": "540"}).status_code == 200
    assert abs((_seen(client) - before).total_seconds()) < 90
    # Действие человека продлевает.
    assert client.get("/api/today", headers={"X-HRA-Idle": "0"}).status_code == 200
    assert datetime.now(UTC) - _seen(client) < timedelta(seconds=5)


def test_idle_off_by_default(client):
    _shift_seen(client, 600)
    assert client.get("/api/auth/me").status_code == 200


def test_password_policy_applies(app, client):
    client.patch("/api/organization/security", json={"password_min_length": 14, "password_classes": 3})
    me = client.get("/api/auth/me").json()
    assert "14" in me["password_rules"] and "3 группы" in me["password_rules"]
    weak = client.post("/api/users", json={"email": f"w-{uuid.uuid4().hex[:6]}@hra.dev", "temporary_password": "short-pass1"})
    assert weak.status_code == 422 and "14" in weak.json()["detail"]
    two = client.post("/api/users", json={"email": f"w-{uuid.uuid4().hex[:6]}@hra.dev", "temporary_password": "lowercase-only-42"})
    # строчные + цифры + символ «-» = три группы: проходит
    assert two.status_code == 201, two.text
    only_two = client.post("/api/users", json={"email": f"w-{uuid.uuid4().hex[:6]}@hra.dev", "temporary_password": "lowercaseonly42"})
    assert only_two.status_code == 422 and "групп" in only_two.json()["detail"]
    # Приглашение показывает правила до регистрации и проверяет пароль по ним.
    inv = client.post("/api/users/invites", json={}).json()
    info = client.get(f"/api/auth/invite/{inv['token']}").json()
    assert "14" in info["password_rules"]
    guest = make_client(app, register=False)
    r = guest.post(f"/api/auth/invite/{inv['token']}", json={"email": f"g-{uuid.uuid4().hex[:6]}@hra.dev", "password": "correcthorse42"})
    assert r.status_code == 422
    guest.__exit__(None, None, None)


def test_new_password_must_differ(client):
    r = client.post("/api/auth/password", json={"current_password": PASSWORD, "new_password": PASSWORD})
    assert r.status_code == 422 and "отличаться" in r.json()["detail"]


def test_password_expiry(app, client):
    client.patch("/api/organization/security", json={"password_max_age_days": 30})
    staff, uid, email = _staff(app, client)
    from app.models import User

    db = _db()
    db.get(User, uid).password_changed_at = datetime.now(UTC) - timedelta(days=31)
    db.commit()
    db.close()
    again = make_client(app, register=False)
    me = again.post("/api/auth/login", json={"email": email, "password": "New-pass-2026!"}).json()
    assert me["must_change_password"] is True and me["password_expired"] is True
    assert again.get("/api/vacancies").status_code == 403
    assert again.post("/api/auth/password", json={"current_password": "New-pass-2026!",
                                                  "new_password": "Fresh-pass-2026!"}).status_code == 204
    assert again.get("/api/vacancies").status_code == 200
    actions = [e["action"] for e in client.get("/api/audit").json()]
    assert "auth.password_expired" in actions
    for c in (staff, again):
        c.__exit__(None, None, None)


def test_logout_everywhere(app, client):
    other = make_client(app, register=False)
    assert other.post("/api/auth/login", json={"email": client.email, "password": PASSWORD}).status_code == 200
    assert other.post("/api/auth/logout-all").status_code == 204
    assert other.get("/api/auth/me").status_code == 401
    assert client.get("/api/auth/me").status_code == 401
    other.__exit__(None, None, None)


def test_admin_ends_staff_sessions(app, client):
    staff, uid, _ = _staff(app, client)
    users = {u["id"]: u for u in client.get("/api/users").json()}
    assert users[uid]["active_sessions"] == 1
    r = client.post(f"/api/users/{uid}/sessions/end")
    assert r.status_code == 200 and r.json()["active_sessions"] == 0
    assert staff.get("/api/auth/me").status_code == 401
    me = client.get("/api/auth/me").json()
    assert client.post(f"/api/users/{me['id']}/sessions/end").status_code == 400
    # Сотрудник не может завершать чужие сеансы, чужая организация не видна.
    staff2, _, _ = _staff(app, client)
    assert staff2.post(f"/api/users/{me['id']}/sessions/end").status_code == 403
    outsider = make_client(app, org="Другая")
    assert outsider.post(f"/api/users/{uid}/sessions/end").status_code == 404
    events = [e for e in client.get("/api/audit").json() if e["action"] == "user.sessions_end"]
    assert events and events[0]["details"]["sessions"] == 1
    for c in (staff, staff2, outsider):
        c.__exit__(None, None, None)


def test_candidate_view_is_audited_once(client, fixture_text, fixture_bytes):
    v = _create_vacancy(client, fixture_text)
    up = client.post(f"/api/vacancies/{v['id']}/candidates",
                     files=[("files", ("k.txt", fixture_bytes("resume_good.txt"), "text/plain"))]).json()
    cid = up["candidates"][0]["id"]
    for _ in range(3):
        assert client.get(f"/api/candidates/{cid}").status_code == 200
    views = [e for e in client.get("/api/audit").json() if e["action"] == "candidate.view"]
    assert len(views) == 1 and views[0]["object_id"] == cid


def test_audit_export_csv(app, client):
    from app.db import set_org
    from app.models import AuditEvent

    me = client.get("/api/auth/me").json()
    db = _db()
    set_org(db, me["organization_id"])  # RLS в PostgreSQL: писать можно только в свою организацию
    db.add(AuditEvent(organization_id=me["organization_id"], user_id=me["id"], action="vacancy.update",
                      object_type="vacancy", object_id="=HYPERLINK(\"http://x\")", details={"title": "+cmd"}))
    db.commit()
    db.close()
    today = datetime.now(UTC).date().isoformat()
    r = client.get(f"/api/audit/export?date_from={today}&date_to={today}")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert "attachment" in r.headers["content-disposition"]
    text = r.content.decode("utf-8")
    assert text.startswith("﻿")
    rows = list(csv.reader(io.StringIO(text.lstrip("﻿")), delimiter=";"))
    assert rows[0][0] == "Время (UTC)"
    bad = first(x for x in rows if x[2] == "vacancy.update")
    assert bad[4].startswith("'=") and bad[5] == "title=+cmd"
    assert not any(cell.startswith(("=", "+", "@")) for row in rows for cell in row)
    # Выгрузка сама попадает в журнал; сотрудник её получить не может; период проверяется.
    assert client.get("/api/audit").json()[0]["action"] == "audit.export"
    assert client.get("/api/audit/export?date_from=2026-02-01&date_to=2026-01-01").status_code == 422
    staff, _, _ = _staff(app, client)
    assert staff.get("/api/audit/export").status_code == 403
    staff.__exit__(None, None, None)
