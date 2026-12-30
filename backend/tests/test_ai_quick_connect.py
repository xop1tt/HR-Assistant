"""Подключение провайдера в один шаг: ключ → модели → пробный запрос → сразу в работу."""
import base64

import httpx
import pytest

from app.ai import catalog, gigachat
from app.api.ai_admin import folder_from
from app.config import get_settings

KEY = "sk-test-0123456789abcdefghijkl"
AUTH = base64.b64encode(b"giga-client:secret-secret-secret").decode()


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


def _fake(monkeypatch, models, fail_models=(), status=200):
    """Провайдер-заглушка: GET /models отдаёт models, POST /chat/completions отвечает, кроме fail_models."""
    seen = {"get": [], "post": []}

    def fake_get(url, headers=None, timeout=None, **kw):
        seen["get"].append((url, dict(headers or {})))
        if status != 200:
            return _resp(status, {"error": "secret details"}, url)
        return _resp(200, {"data": [{"id": m} for m in models]}, url)

    def fake_post(url, json=None, headers=None, timeout=None, data=None, **kw):
        if url == gigachat.OAUTH_URL:
            return _resp(200, {"access_token": "tok", "expires_at": 4102444800000}, url)
        seen["post"].append((url, json.get("model")))
        if json.get("model") in fail_models:
            return _resp(402, {"error": "payment"}, url)
        return _resp(200, {"choices": [{"message": {"content": '{"ok": true}'}}],
                           "usage": {"prompt_tokens": 5, "completion_tokens": 2}}, url)

    monkeypatch.setattr(httpx, "get", fake_get)
    monkeypatch.setattr(httpx, "post", fake_post)
    return seen


def test_pick_models_prefers_template_order():
    t = catalog.BY_ID["gigachat"]
    assert catalog.pick_models(t, ["GigaChat", "GigaChat-2", "GigaChat-2-Max", "GigaChat-2-Pro", "Embeddings"]) == \
        {"fast": "GigaChat-2", "strong": "GigaChat-2-Max"}
    # Список не отдан — модели по умолчанию.
    assert catalog.pick_models(t, []) == {"fast": "GigaChat-2", "strong": "GigaChat-2-Max"}
    # Неизвестный сервис: первая модель для всего, модели для векторов пропускаются.
    assert catalog.pick_models(catalog.BY_ID["custom"], ["nomic-embed-text", "llama3.1:8b"]) == \
        {"fast": "llama3.1:8b", "strong": "llama3.1:8b"}
    y = catalog.BY_ID["yandex"]
    assert catalog.pick_models(y, ["yandexgpt-lite/latest", "yandexgpt/latest"]) == \
        {"fast": "yandexgpt-lite/latest", "strong": "yandexgpt/latest"}
    assert catalog.yandex_model_uri("yandexgpt-lite", "b1gabc") == "gpt://b1gabc/yandexgpt-lite/latest"
    assert catalog.yandex_model_uri("yandexgpt/rc", "b1gabc") == "gpt://b1gabc/yandexgpt/rc"
    assert catalog.yandex_model_uri("gpt://b1gx/yandexgpt/latest", "b1gabc") == "gpt://b1gx/yandexgpt/latest"


def test_folder_from_link_or_code():
    assert folder_from("b1gabcdef0123456789") == "b1gabcdef0123456789"
    assert folder_from("https://aistudio.yandex.cloud/platform/folders/b1gq90dgh25bebiu75o/playground") == "b1gq90dgh25bebiu75o"
    assert folder_from("  ") == ""


def test_quick_connect_gigachat_ready_to_use(client, monkeypatch, secret):
    seen = _fake(monkeypatch, ["GigaChat", "GigaChat-2", "GigaChat-2-Max"])
    r = client.post("/api/ai/quick-connect", json={"template": "gigachat", "api_key": AUTH,
                                                   "options": {"scope": "GIGACHAT_API_PERS"}})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] and body["used"], body
    assert body["models"] == {"fast": "GigaChat-2", "strong": "GigaChat-2-Max"}
    assert body["available"] == ["GigaChat", "GigaChat-2", "GigaChat-2-Max"]
    assert body["provider"]["name"] == "GigaChat" and body["provider"]["status"] == "ok"
    st = client.get("/api/ai/settings").json()
    assert st["source"] == "organization"
    assert st["roles"]["strong"] == {"provider_id": body["provider"]["id"], "model": "GigaChat-2-Max"}
    assert st["roles"]["fast"]["model"] == "GigaChat-2"
    assert seen["post"][-1] == (f"{gigachat.API_URL}/chat/completions", "GigaChat-2-Max")
    # Ключ нигде не виден.
    assert AUTH not in client.get("/api/ai/settings").text and AUTH not in client.get("/api/audit").text
    # Второй раз — второе имя, а не дубль.
    again = client.post("/api/ai/quick-connect", json={"template": "gigachat", "api_key": AUTH}).json()
    assert again["ok"] and again["provider"]["name"] == "GigaChat 2"


def test_quick_connect_falls_back_to_fast_model(client, monkeypatch, secret):
    _fake(monkeypatch, ["GigaChat-2", "GigaChat-2-Max"], fail_models={"GigaChat-2-Max"})
    body = client.post("/api/ai/quick-connect", json={"template": "gigachat", "api_key": AUTH}).json()
    assert body["ok"], body
    assert body["models"] == {"fast": "GigaChat-2", "strong": "GigaChat-2"}


def test_quick_connect_bad_key_saves_nothing(client, monkeypatch, secret):
    _fake(monkeypatch, [], status=401)
    body = client.post("/api/ai/quick-connect", json={"template": "cloudru", "api_key": KEY}).json()
    assert body["ok"] is False and body["field"] == "key" and "ключ" in body["message"] and "Cloud.ru" in body["message"]
    assert "secret details" not in body["message"]
    assert client.get("/api/ai/settings").json()["providers"] == []


def test_quick_connect_needs_key_and_folder(client, monkeypatch, secret):
    _fake(monkeypatch, ["x"])
    r = client.post("/api/ai/quick-connect", json={"template": "cloudru"}).json()
    assert r["ok"] is False and r["field"] == "key"
    r = client.post("/api/ai/quick-connect", json={"template": "yandex", "api_key": "AQVN" + "a" * 30}).json()
    assert r["ok"] is False and r["field"] == "folder_id"
    r = client.post("/api/ai/quick-connect", json={"template": "nope", "api_key": KEY})
    assert r.status_code == 422


def test_quick_connect_yandex_builds_model_uri(client, monkeypatch, secret):
    seen = _fake(monkeypatch, [])
    body = client.post("/api/ai/quick-connect", json={
        "template": "yandex", "api_key": "AQVN" + "a" * 30,
        "options": {"folder_id": "https://aistudio.yandex.cloud/platform/folders/b1gq90dgh25bebiu75o"}}).json()
    assert body["ok"], body
    assert body["models"] == {"fast": "gpt://b1gq90dgh25bebiu75o/yandexgpt-lite/latest",
                              "strong": "gpt://b1gq90dgh25bebiu75o/yandexgpt/latest"}
    assert body["provider"]["options"] == {"folder_id": "b1gq90dgh25bebiu75o"}
    assert seen["get"][-1][1]["OpenAI-Project"] == "b1gq90dgh25bebiu75o"


def test_quick_connect_own_server_needs_address(client, monkeypatch, secret):
    _fake(monkeypatch, ["llama"])
    r = client.post("/api/ai/quick-connect", json={"template": "vllm"}).json()
    assert r["ok"] is False and r["field"] == "url"


def test_quick_connect_without_secret(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "secret_key", "")
    r = client.post("/api/ai/quick-connect", json={"template": "cloudru", "api_key": KEY}).json()
    assert r["ok"] is False and "HRA_SECRET_KEY" in r["message"]


def test_quick_connect_admin_only(client, app, secret):
    from tests.conftest import PASSWORD, make_client

    email = "rec-qc@hra.dev"
    client.post("/api/users", json={"email": email, "name": "R", "role": "recruiter", "temporary_password": PASSWORD + "x"})
    rec = make_client(app, register=False)
    try:
        assert rec.post("/api/auth/login", json={"email": email, "password": PASSWORD + "x"}).status_code == 200
        rec.post("/api/auth/password", json={"current_password": PASSWORD + "x", "new_password": PASSWORD + "y"})
        assert rec.post("/api/ai/quick-connect", json={"template": "cloudru", "api_key": KEY}).status_code == 403
    finally:
        rec.__exit__(None, None, None)


def test_catalog_has_plain_help(client):
    t = {x["id"]: x for x in client.get("/api/ai/catalog").json()["templates"]}
    for tid in ("gigachat", "yandex", "cloudru"):
        assert t[tid]["key_url"].startswith("https://") and t[tid]["key_steps"] and t[tid]["blurb"]


def test_quick_connect_bad_address_plain_message(client, monkeypatch, secret):
    _fake(monkeypatch, ["x"])
    r = client.post("/api/ai/quick-connect", json={"template": "custom", "base_url": "ftp://x/v1"}).json()
    assert r["ok"] is False and r["field"] == "url" and "https://" in r["message"]


def test_yandex_models_list_as_uris(client, monkeypatch, secret):
    _fake(monkeypatch, ["yandexgpt-lite/latest", "yandexgpt/latest"])
    body = client.post("/api/ai/quick-connect", json={"template": "yandex", "api_key": "AQVN" + "a" * 30,
                                                      "options": {"folder_id": "b1gabcdefghij12"}}).json()
    assert body["ok"], body
    assert body["available"] == ["gpt://b1gabcdefghij12/yandexgpt-lite/latest", "gpt://b1gabcdefghij12/yandexgpt/latest"]
    r = client.get(f"/api/ai/providers/{body['provider']['id']}/models").json()
    assert r["models"] == body["available"]


def test_pick_models_without_list_uses_defaults():
    tpl = {"default_models": {"strong": "big"}, "models": {}}
    assert catalog.pick_models(tpl, []) == {"fast": "big", "strong": "big"}
    assert catalog.pick_models({"default_models": {"fast": "small"}}, []) == {"fast": "small", "strong": "small"}
    assert catalog.pick_models({}, ["text-embedding-3", "whisper-1", "llm-x"]) == {"fast": "llm-x", "strong": "llm-x"}


def test_ollama_on_this_computer_in_desktop_program():
    local, server = (catalog.template("ollama", local_mode=m) for m in (True, False))
    assert local["base_url"] == "http://localhost:11434/v1" and "note" not in local
    assert not server["base_url"] and server["sample_url"].endswith(":11434/v1") and "note" in server


@pytest.mark.parametrize(("error", "field", "text"), [
    (httpx.ConnectError("refused"), "", "Проверьте интернет"),
    (httpx.ReadTimeout("t"), "", "Проверьте интернет"),
    (500, "", ""),
])
def test_quick_connect_when_provider_is_down(client, monkeypatch, secret, error, field, text):
    def fake_get(url, **_):
        if isinstance(error, Exception):
            raise error
        return _resp(error, url=url)

    monkeypatch.setattr(httpx, "get", fake_get)
    r = client.post("/api/ai/quick-connect", json={"template": "cloudru", "api_key": KEY}).json()
    assert r["ok"] is False and r["field"] == field and text in r["message"] and r["message"]
    assert client.get("/api/ai/settings").json()["providers"] == []


def test_quick_connect_own_server_problems(client, monkeypatch, secret):
    body = {"template": "custom", "base_url": "https://llm.example.com/v1"}
    monkeypatch.setattr(httpx, "get", lambda *_, **__: (_ for _ in ()).throw(httpx.ConnectError("refused")))
    r = client.post("/api/ai/quick-connect", json=body).json()
    assert (r["ok"], r["field"]) == (False, "url")  # свой сервер: скорее всего, ошибка в адресе
    _fake(monkeypatch, [])
    r = client.post("/api/ai/quick-connect", json=body).json()
    assert r["field"] == "url" and "впишите название модели" in r["message"]
    r = client.post("/api/ai/quick-connect", json={"template": "gigachat", "api_key": AUTH, "options": {"scope": "НЕТ"}}).json()
    assert (r["ok"], r["field"]) == (False, "scope")


def test_quick_connect_without_putting_to_work(client, monkeypatch, secret):
    _fake(monkeypatch, ["m1"])
    body = {"template": "custom", "base_url": "https://llm.example.com/v1", "use_now": False}
    r = client.post("/api/ai/quick-connect", json=body).json()
    assert r["ok"] and r["used"] is False and r["message"] == "Готово: провайдер подключён."
    # Второй такой же получает номер; зарубежный при политике «только РФ» в работу не идёт.
    r = client.post("/api/ai/quick-connect", json={**body, "use_now": True}).json()
    assert r["provider"]["name"].endswith("2")
    if r["provider"]["region"] == "foreign":
        assert r["used"] is False and "резюме ему не отправляются" in r["message"]
