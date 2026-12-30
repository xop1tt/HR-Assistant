"""Приглашения сотрудников по ссылке."""
from datetime import UTC

from tests.conftest import PASSWORD


def _invite(client, **body):
    r = client.post("/api/users/invites", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_invite_flow(client, new_client):
    inv = _invite(client)
    assert inv["token"] and inv["role"] == "recruiter"
    assert [x["id"] for x in client.get("/api/users/invites").json()] == [inv["id"]]
    assert all(x["token"] is None for x in client.get("/api/users/invites").json())

    guest = new_client(register=False)
    info = guest.get(f"/api/auth/invite/{inv['token']}").json()
    assert info["organization_name"] == "Org" and info["role"] == "recruiter"
    r = guest.post(f"/api/auth/invite/{inv['token']}", json={"name": "Рекрутер", "email": "rec-invite@hra.dev", "password": PASSWORD})
    assert r.status_code == 201, r.text
    me = guest.get("/api/auth/me").json()
    assert me["role"] == "recruiter" and me["organization_id"] == client.get("/api/auth/me").json()["organization_id"]
    # Рекрутер видит вакансии своей организации.
    v = client.post("/api/vacancies", json={"title": "Общая", "requirements": [{"text": "Python"}]}).json()
    assert any(x["id"] == v["id"] for x in guest.get("/api/vacancies").json())
    # Ссылка одноразовая.
    other = new_client(register=False)
    assert other.get(f"/api/auth/invite/{inv['token']}").status_code == 404
    assert other.post(f"/api/auth/invite/{inv['token']}", json={"email": "x@hra.dev", "password": PASSWORD}).status_code == 404
    assert client.get("/api/users/invites").json() == []
    # Приглашать может только владелец.
    assert guest.post("/api/users/invites", json={}).status_code == 403


def test_invite_bound_to_email_and_revocable(client, new_client):
    inv = _invite(client, email="Boss@hra.dev", role="admin")
    guest = new_client(register=False)
    r = guest.post(f"/api/auth/invite/{inv['token']}", json={"email": "other@hra.dev", "password": PASSWORD})
    assert r.status_code == 403
    assert client.delete(f"/api/users/invites/{inv['id']}").status_code == 204
    assert guest.get(f"/api/auth/invite/{inv['token']}").status_code == 404


def test_invite_rejects_weak_password_and_bad_token(client, new_client):
    inv = _invite(client)
    guest = new_client(register=False)
    assert guest.post(f"/api/auth/invite/{inv['token']}", json={"email": "weak@hra.dev", "password": "123"}).status_code == 422
    assert guest.get("/api/auth/invite/not-a-token").status_code == 404
    # После неудачной попытки ссылка ещё действует.
    assert guest.get(f"/api/auth/invite/{inv['token']}").status_code == 200


def test_expired_invite(client, new_client):
    from datetime import datetime, timedelta

    from app.db import SessionLocal
    from app.models import Invite
    from app.security import token_hash

    inv = _invite(client, days=1)
    with SessionLocal() as db:
        db.get(Invite, token_hash(inv["token"])).expires_at = datetime.now(UTC) - timedelta(minutes=1)
        db.commit()
    assert new_client(register=False).get(f"/api/auth/invite/{inv['token']}").status_code == 404
