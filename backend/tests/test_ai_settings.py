"""Этап 7: свои провайдеры и ключи организации, модели по ролям, бюджет, лимиты и учёт расхода."""
import json

import httpx
import pytest

from app.config import get_settings
from app.db import close_session, open_session
from app.models import AIProvider, AIUsage

REQS = [{"text": "Python от 3 лет", "kind": "must"}, {"text": "FastAPI или Django", "kind": "must"}]
KEY = "sk-test-0123456789abcd"


@pytest.fixture
def secret(monkeypatch):
    monkeypatch.setattr(get_settings(), "secret_key", "test-secret-" + "x" * 32)


def _vacancy(client):
    return client.post("/api/vacancies", json={"title": "Python", "requirements": REQS}).json()


def _upload(client, vid, fixture_bytes, n=1):
    files = [("files", (f"r{i}.txt", fixture_bytes("resume_good.txt") + f"\nРезюме №{i}".encode(), "text/plain")) for i in range(n)]
    return client.post(f"/api/vacancies/{vid}/candidates", files=files)


def _org(client):
    return client.get("/api/auth/me").json()["organization_id"]


def test_usage_recorded_with_server_config(client, fixture_bytes):
    """Без своих настроек работает конфиг сервера (мок), но токены всё равно учитываются."""
    v = _vacancy(client)
    assert _upload(client, v["id"], fixture_bytes).status_code == 201
    assert client.get("/api/ai/status").json()["source"] == "server"
    u = client.get("/api/ai/usage").json()
    assert u["total"]["calls"] == 1 and u["total"]["tokens_in"] > 0 and u["total"]["cost"] == 0
    assert u["by_task"][0]["key"] == "analyze_candidate"
    me = client.get("/api/auth/me").json()
    assert u["by_user"][0]["key"] in (me["name"], me["email"])


def test_provider_key_needs_secret_and_is_encrypted(client, monkeypatch, secret):
    monkeypatch.setattr(get_settings(), "secret_key", "")
    r = client.post("/api/ai/providers", json={"name": "Cloud", "base_url": "https://api.example.com/v1", "api_key": KEY, "region": "ru"})
    assert r.status_code == 409 and "HRA_SECRET_KEY" in r.json()["detail"]
    monkeypatch.setattr(get_settings(), "secret_key", "test-secret-" + "y" * 32)
    r = client.post("/api/ai/providers", json={"name": "Cloud", "base_url": "https://api.example.com/v1", "api_key": KEY, "region": "ru"})
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["has_key"] and p["key_hint"] == KEY[-4:] and "api_key" not in p
    db = open_session(_org(client))
    try:
        row = db.get(AIProvider, p["id"])
        assert row.api_key_enc and KEY not in row.api_key_enc
    finally:
        close_session(db)
    # Ключ не попадает ни в ответ настроек, ни в журнал.
    assert KEY not in client.get("/api/ai/settings").text
    assert KEY not in client.get("/api/audit").text


@pytest.mark.parametrize("url", ["http://api.example.com/v1", "https://127.0.0.1/v1", "https://10.0.0.5/v1",
                                 "https://169.254.169.254/latest", "https://localhost/v1", "ftp://x"])
def test_internal_provider_urls_rejected(client, url):
    r = client.post("/api/ai/providers", json={"name": "X", "base_url": url})
    assert r.status_code == 422


def test_org_provider_routes_roles_and_counts_tokens(client, fixture_bytes, monkeypatch, secret):
    p = client.post("/api/ai/providers", json={"name": "Cloud", "base_url": "https://api.example.com/v1", "api_key": KEY,
                                               "region": "ru"}).json()
    seen = []

    def fake_post(url, json=None, headers=None, timeout=None):
        seen.append((url, json["model"], headers.get("Authorization")))
        return _FakeResp()

    monkeypatch.setattr(httpx, "post", fake_post)
    r = client.put("/api/ai/settings", json={
        "preset": "balanced",
        "roles": {"fast": {"provider_id": p["id"], "model": "small"}, "strong": {"provider_id": p["id"], "model": "big"}},
        "prices": {"big": {"in": 100, "out": 300}, "small": {"in": 10, "out": 30}},
    })
    assert r.status_code == 200, r.text
    assert r.json()["source"] == "organization"
    st = client.get("/api/ai/status").json()
    assert st == {"source": "organization", "roles": {"fast": {"provider": "Cloud", "model": "small"},
                                                       "strong": {"provider": "Cloud", "model": "big"}}}
    v = _vacancy(client)
    cand = _upload(client, v["id"], fixture_bytes).json()["candidates"][0]
    assert client.get(f"/api/candidates/{cand['id']}").json()["status"] == "done"
    assert seen[-1] == ("https://api.example.com/v1/chat/completions", "big", f"Bearer {KEY}")
    u = client.get("/api/ai/usage").json()
    # 1000 входных и 200 выходных токенов по 100 и 300 ₽ за миллион.
    assert u["by_model"][0]["key"] == "Cloud · big" and u["by_model"][0]["cost"] == pytest.approx(0.16)

    # Пресет «экономия» отправляет и отчёт на быструю модель.
    client.put("/api/ai/settings", json={**r.json(), "preset": "economy",
                                         "roles": r.json()["roles"]})
    client.post(f"/api/candidates/{cand['id']}/reanalyze")
    assert seen[-1][1] == "small"
    # Назначенный на роль провайдер не удалить.
    assert client.delete(f"/api/ai/providers/{p['id']}").status_code == 409


class _FakeResp:
    status_code = 200

    def raise_for_status(self):
        """Ответ успешный: исключения нет."""

    @staticmethod
    def json():
        # Отвечаем валидным отчётом: все требования «нет данных».
        content = {"summary": "ok", "requirements": [], "strengths": [], "risks": [], "contradictions": [],
                   "interview_questions": []}
        return {"choices": [{"message": {"content": json.dumps(content)}}],
                "usage": {"prompt_tokens": 1000, "completion_tokens": 200}}


def test_monthly_budget_blocks_new_analyses(client, fixture_bytes):
    v = _vacancy(client)
    org = _org(client)
    client.put("/api/ai/settings", json={"monthly_budget": 10, "warn_percent": 80})
    db = open_session(org)
    try:
        db.add(AIUsage(organization_id=org, task="analyze_candidate", provider="p", model="m", cost=8.5))
        db.commit()
    finally:
        close_session(db)
    b = client.get("/api/ai/budget").json()
    assert b["warn"] and not b["exceeded"] and b["percent"] == 85
    db = open_session(org)
    try:
        db.add(AIUsage(organization_id=org, task="analyze_candidate", provider="p", model="m", cost=2))
        db.commit()
    finally:
        close_session(db)
    assert client.get("/api/ai/budget").json()["exceeded"]
    r = _upload(client, v["id"], fixture_bytes)
    assert r.status_code == 409 and "бюджет" in r.json()["detail"]
    assert client.post("/api/vacancies/extract-requirements", json={"description": "Нужен Python"}).status_code == 409


def test_user_daily_limit(client, new_client, fixture_bytes):
    client.put("/api/ai/settings", json={"user_daily_limit": 2})
    v = _vacancy(client)
    r = _upload(client, v["id"], fixture_bytes, n=3).json()
    assert len(r["candidates"]) == 2
    assert len(r["errors"]) == 1 and "лимит" in r["errors"][0]["error"].lower()
    assert client.get("/api/ai/budget").json()["used_24h"] == 2
    assert client.post(f"/api/candidates/{r['candidates'][0]['id']}/reanalyze").status_code == 429


def test_settings_admin_only(client, app):
    from tests.conftest import PASSWORD, make_client

    email = "rec-ai@hra.dev"
    client.post("/api/users", json={"email": email, "name": "R", "role": "recruiter", "temporary_password": PASSWORD + "x"})
    rec = make_client(app, register=False)
    try:
        assert rec.post("/api/auth/login", json={"email": email, "password": PASSWORD + "x"}).status_code == 200
        rec.post("/api/auth/password", json={"current_password": PASSWORD + "x", "new_password": PASSWORD + "y"})
        assert rec.get("/api/ai/settings").status_code == 403
        assert rec.put("/api/ai/settings", json={}).status_code == 403
        assert rec.get("/api/ai/budget").status_code == 200
    finally:
        rec.__exit__(None, None, None)


def test_provider_test_reports_fixed_message(client, monkeypatch, secret):
    p = client.post("/api/ai/providers", json={"name": "Cloud", "base_url": "https://api.example.com/v1", "api_key": KEY,
                                               "region": "ru"}).json()

    def fake_post(url, json=None, headers=None, timeout=None):
        req = httpx.Request("POST", url)
        return httpx.Response(401, request=req, text="internal details")

    monkeypatch.setattr(httpx, "post", fake_post)
    r = client.post(f"/api/ai/providers/{p['id']}/test", json={"model": "m"}).json()
    assert r["ok"] is False and "ключ" in r["message"] and "internal" not in r["message"]


def _provider_id(client, **kw):
    r = client.post("/api/ai/providers", json={"name": "P", "base_url": "https://llm.example.com/v1", "region": "ru", **kw})
    assert r.status_code == 201, r.text
    return r.json()["id"]


@pytest.mark.parametrize("patch", [{"region": "mars"}, {"kind": "telnet"}, {"template": "нет такого"}, {"options": {"scope": "НЕТ"}}])
def test_provider_form_rejects_unknown_values(client, secret, patch):
    r = client.post("/api/ai/providers", json={"name": "P", "base_url": "https://llm.example.com/v1", **patch})
    assert r.status_code == 422


@pytest.mark.parametrize("patch", [{"pd_policy": "?"}, {"preset": "?"}, {"roles": {"boss": None}},
                                   {"roles": {"fast": {"provider_id": "чужой", "model": "m"}}}])
def test_settings_reject_unknown_values(client, secret, patch):
    assert client.put("/api/ai/settings", json=patch).status_code == 422


def test_provider_in_use_cannot_be_removed_or_moved_abroad(client, secret):
    pid = _provider_id(client)
    roles = {"fast": {"provider_id": pid, "model": "m"}, "strong": None}
    assert client.put("/api/ai/settings", json={"roles": roles}).status_code == 200
    r = client.delete(f"/api/ai/providers/{pid}")
    assert r.status_code == 409 and "назначен на роль" in r.json()["detail"]
    r = client.put(f"/api/ai/providers/{pid}", json={"name": "P", "base_url": "https://llm.example.com/v1", "region": "foreign"})
    assert r.status_code == 409 and "только РФ" in r.json()["detail"]
    assert client.put("/api/ai/settings", json={"roles": {}}).status_code == 200
    assert client.delete(f"/api/ai/providers/{pid}").status_code == 204
    assert client.delete(f"/api/ai/providers/{pid}").status_code == 404


def test_usage_of_other_months(client):
    assert client.get("/api/ai/usage?month=2020-12").json()["total"]["calls"] == 0
    r = client.get("/api/ai/usage?month=декабрь")
    assert r.status_code == 422 and "ГГГГ-ММ" in r.json()["detail"]
