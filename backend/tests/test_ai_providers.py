"""Этап 3: каталог провайдеров, список моделей, GigaChat, несколько учётных записей одного провайдера."""
import base64
import json

import httpx
import pytest

from app.ai import gigachat
from app.config import get_settings

KEY = "sk-test-0123456789abcd"
# Фиктивный ключ авторизации GigaChat (base64 от «client_id:secret»), собирается в коде.
AUTH = base64.b64encode(b"giga-client:secret-secret").decode()


@pytest.fixture
def secret(monkeypatch):
    monkeypatch.setattr(get_settings(), "secret_key", "test-secret-" + "x" * 32)


@pytest.fixture(autouse=True)
def _clean_tokens():
    gigachat._tokens.clear()
    yield
    gigachat._tokens.clear()


def _resp(code, body=None, url="https://x/"):
    return httpx.Response(code, request=httpx.Request("GET", url), json=body if body is not None else {})


def test_catalog_lists_templates(client):
    r = client.get("/api/ai/catalog")
    assert r.status_code == 200
    ids = [t["id"] for t in r.json()["templates"]]
    assert {"gigachat", "yandex", "cloudru", "vllm", "ollama", "custom"} <= set(ids)
    assert r.json()["private_hosts"] is False


def test_catalog_and_models_admin_only(client, app, secret):
    from tests.conftest import PASSWORD, make_client

    p = client.post("/api/ai/providers", json={"name": "X", "base_url": "https://api.example.com/v1", "api_key": KEY}).json()
    email = "rec-cat@hra.dev"
    client.post("/api/users", json={"email": email, "name": "R", "role": "recruiter", "temporary_password": PASSWORD + "x"})
    rec = make_client(app, register=False)
    try:
        assert rec.post("/api/auth/login", json={"email": email, "password": PASSWORD + "x"}).status_code == 200
        rec.post("/api/auth/password", json={"current_password": PASSWORD + "x", "new_password": PASSWORD + "y"})
        assert rec.get("/api/ai/catalog").status_code == 403
        assert rec.get(f"/api/ai/providers/{p['id']}/models").status_code == 403
    finally:
        rec.__exit__(None, None, None)


def test_models_list_from_provider(client, monkeypatch, secret):
    p = client.post("/api/ai/providers", json={"name": "Cloud", "base_url": "https://api.example.com/v1",
                                               "api_key": KEY, "region": "ru", "template": "cloudru"}).json()
    assert p["kind"] == "openai_compatible" and p["template"] == "cloudru"
    seen = []

    def fake_get(url, headers=None, timeout=None):
        seen.append((url, headers.get("Authorization")))
        return _resp(200, {"data": [{"id": "big"}, {"id": "small"}, {"id": "big"}, {"bad": 1}]})

    monkeypatch.setattr(httpx, "get", fake_get)
    r = client.get(f"/api/ai/providers/{p['id']}/models").json()
    assert r == {"ok": True, "models": ["big", "small"], "message": ""}
    assert seen[-1] == ("https://api.example.com/v1/models", f"Bearer {KEY}")

    monkeypatch.setattr(httpx, "get", lambda url, headers=None, timeout=None: _resp(404))
    r = client.get(f"/api/ai/providers/{p['id']}/models").json()
    assert r["ok"] and r["models"] == [] and "вручную" in r["message"]

    monkeypatch.setattr(httpx, "get", lambda url, headers=None, timeout=None: _resp(401, {"error": "secret details"}))
    r = client.get(f"/api/ai/providers/{p['id']}/models").json()
    assert r["ok"] is False and "ключ" in r["message"] and "secret" not in r["message"]


def test_yandex_folder_header(client, monkeypatch, secret):
    r = client.post("/api/ai/providers", json={"name": "Yandex", "base_url": "https://llm.api.cloud.yandex.net/v1",
                                               "api_key": KEY, "template": "yandex", "json_mode": False,
                                               "options": {"folder_id": "b1gabc123"}})
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["options"] == {"folder_id": "b1gabc123"} and p["region"] == "ru"
    seen = {}

    def fake_get(url, headers=None, timeout=None):
        seen.update(headers)
        return _resp(200, {"data": []})

    monkeypatch.setattr(httpx, "get", fake_get)
    client.get(f"/api/ai/providers/{p['id']}/models")
    assert seen["OpenAI-Project"] == "b1gabc123" and seen["x-data-logging-enabled"] == "false"
    bad = client.post("/api/ai/providers", json={"name": "Y", "base_url": "https://llm.api.cloud.yandex.net/v1",
                                                 "options": {"folder_id": "../etc"}})
    assert bad.status_code == 422


def test_gigachat_token_cached_and_used(client, monkeypatch, secret):
    r = client.post("/api/ai/providers", json={"name": "GigaChat", "base_url": gigachat.API_URL, "kind": "gigachat",
                                               "template": "gigachat", "api_key": AUTH, "json_mode": False,
                                               "options": {"scope": "GIGACHAT_API_CORP", "folder_id": "ignored"}})
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["kind"] == "gigachat" and p["options"] == {"scope": "GIGACHAT_API_CORP"} and p["region"] == "ru"
    oauth, chat = [], []

    def fake_post(url, json=None, headers=None, timeout=None, data=None):
        if url == gigachat.OAUTH_URL:
            oauth.append((data, headers["Authorization"], headers["RqUID"]))
            return _resp(200, {"access_token": f"tok{len(oauth)}", "expires_at": 4102444800000}, url)
        chat.append((url, headers["Authorization"], json.get("response_format")))
        return _resp(200, {"choices": [{"message": {"content": '{"ok": true}'}}],
                           "usage": {"prompt_tokens": 5, "completion_tokens": 2}}, url)

    monkeypatch.setattr(httpx, "post", fake_post)
    for _ in range(2):
        t = client.post(f"/api/ai/providers/{p['id']}/test", json={"model": "GigaChat-2-Max"}).json()
        assert t["ok"], t
    assert len(oauth) == 1 and oauth[0][0] == {"scope": "GIGACHAT_API_CORP"} and oauth[0][1] == f"Basic {AUTH}"
    assert chat[-1] == (f"{gigachat.API_URL}/chat/completions", "Bearer tok1", None)
    # Ключ авторизации не уходит ни в ответ, ни в журнал.
    assert AUTH not in client.get("/api/ai/settings").text and AUTH not in client.get("/api/audit").text


def test_gigachat_token_refreshed_after_401(monkeypatch):
    calls = {"oauth": 0, "chat": 0}

    def fake_post(url, json=None, headers=None, timeout=None, data=None):
        if url == gigachat.OAUTH_URL:
            calls["oauth"] += 1
            return _resp(200, {"access_token": f"tok{calls['oauth']}", "expires_at": 4102444800}, url)
        calls["chat"] += 1
        if headers["Authorization"] == "Bearer tok1":
            return _resp(401, {}, url)
        return _resp(200, {"choices": [{"message": {"content": "{}"}}]}, url)

    monkeypatch.setattr(httpx, "post", fake_post)
    from app.ai.base import LLMRequest, ProviderError
    g = gigachat.GigaChatProvider(name="g", model="GigaChat", auth_key=AUTH)
    req = LLMRequest(task="t", system="s", user="u")
    with pytest.raises(ProviderError) as e:
        g.complete_json(req)
    assert e.value.kind == "auth"
    assert g.complete_json(req).content == "{}"
    assert calls["oauth"] == 2


def test_gigachat_bad_auth_key(monkeypatch):
    monkeypatch.setattr(httpx, "post", lambda url, **kw: _resp(401, {"message": "Authorization error"}, url))
    from app.ai.base import LLMRequest, ProviderError
    g = gigachat.GigaChatProvider(name="g", model="GigaChat", auth_key="bad")
    with pytest.raises(ProviderError) as e:
        g.complete_json(LLMRequest(task="t", system="s", user="u"))
    assert e.value.kind == "auth"
    with pytest.raises(ProviderError) as e:
        gigachat.GigaChatProvider(name="g", model="GigaChat", auth_key="").complete_json(LLMRequest(task="t", system="s", user="u"))
    assert e.value.kind == "key"


def test_ca_bundle_passed_to_httpx(monkeypatch, tmp_path):
    bundle = tmp_path / "ca.pem"
    bundle.write_text("-----BEGIN CERTIFICATE-----\n")
    monkeypatch.setattr(get_settings(), "ai_ca_bundle", bundle)
    seen = {}

    def fake_post(url, json=None, headers=None, timeout=None, data=None, verify=None):
        seen[url] = verify
        if url == gigachat.OAUTH_URL:
            return _resp(200, {"access_token": "t"}, url)
        return _resp(200, {"choices": [{"message": {"content": "{}"}}]}, url)

    monkeypatch.setattr(httpx, "post", fake_post)
    from app.ai.base import LLMRequest
    gigachat.GigaChatProvider(name="g", model="m", auth_key=AUTH).complete_json(LLMRequest(task="t", system="s", user="u"))
    assert set(seen.values()) == {str(bundle)} and len(seen) == 2


def test_two_accounts_of_one_provider_on_different_roles(client, monkeypatch, secret):
    """Две учётные записи одного провайдера (разные ключи) — на разные роли."""
    a = client.post("/api/ai/providers", json={"name": "Cloud · отдел подбора", "base_url": "https://api.example.com/v1",
                                               "api_key": KEY, "region": "ru", "template": "cloudru"}).json()
    b = client.post("/api/ai/providers", json={"name": "Cloud · резерв", "base_url": "https://api.example.com/v1",
                                               "api_key": KEY[::-1], "region": "ru", "template": "cloudru"}).json()
    r = client.put("/api/ai/settings", json={"roles": {"fast": {"provider_id": a["id"], "model": "small"},
                                                       "strong": {"provider_id": a["id"], "model": "big"},
                                                       "fallback": {"provider_id": b["id"], "model": "big"}}})
    assert r.status_code == 200, r.text
    st = client.get("/api/ai/status").json()
    assert st["roles"]["fallback"]["provider"] == "Cloud · резерв"


def test_update_kind_resets_status(client, secret):
    p = client.post("/api/ai/providers", json={"name": "X", "base_url": "https://api.example.com/v1", "api_key": KEY}).json()
    r = client.put(f"/api/ai/providers/{p['id']}", json={"name": "X", "base_url": "https://api.example.com/v1",
                                                          "kind": "gigachat", "options": {"scope": "GIGACHAT_API_B2B"}})
    assert r.status_code == 200 and r.json()["kind"] == "gigachat" and r.json()["options"]["scope"] == "GIGACHAT_API_B2B"
    assert r.json()["has_key"]  # ключ сохранился
    assert client.put(f"/api/ai/providers/{p['id']}", json={"name": "X", "base_url": "https://api.example.com/v1",
                                                             "kind": "other"}).status_code == 422


def test_server_config_gigachat(tmp_path, monkeypatch):
    from app.ai.router import AIRouter
    cfg = {"providers": [{"name": "giga", "type": "gigachat", "model": "GigaChat", "auth_key_env": "GIGA_KEY",
                          "scope": "GIGACHAT_API_B2B"}], "roles": {"fast": "giga", "strong": "giga"}}
    path = tmp_path / "ai.json"
    path.write_text(json.dumps(cfg))
    monkeypatch.setenv("GIGA_KEY", AUTH)
    r = AIRouter.from_config(path)
    p = r.roles["fast"]
    assert isinstance(p, gigachat.GigaChatProvider) and p.scope == "GIGACHAT_API_B2B" and p.auth_key == AUTH
