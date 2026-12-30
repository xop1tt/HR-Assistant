"""Примерная стоимость запроса в настройках ИИ: справочные цены, расчёт по моделям организации
и дешёвый пресет по умолчанию у новой организации."""
import pytest

from app.ai import pricing
from app.config import get_settings
from app.db import close_session, open_session
from app.services.ai_settings import ensure_settings_row

KEY = "sk-test-0123456789abcd"


@pytest.fixture
def secret(monkeypatch):
    monkeypatch.setattr(get_settings(), "secret_key", "test-secret-" + "x" * 32)


def test_request_cost_math():
    # Вход == выход (как у GigaChat/Yandex): анализ = (2500+1200) токенов * ставка / 1 млн.
    c = pricing.request_cost({"in": 65, "out": 65})
    assert c["analyze"] == pytest.approx((2500 + 1200) * 65 / 1_000_000)
    # Разные ставки входа и выхода считаются раздельно.
    c2 = pricing.request_cost({"in": 100, "out": 300})
    assert c2["analyze"] == pytest.approx((2500 * 100 + 1200 * 300) / 1_000_000)


def test_reference_match_prefers_longer_name():
    assert pricing.reference_match("GigaChat-2-Max")["model"] == "GigaChat-2-Max"
    assert pricing.reference_match("GigaChat-2")["model"] == "GigaChat-2"
    # Яндекс отдаёт модель как gpt://<каталог>/<модель>/latest.
    assert pricing.reference_match("gpt://b1gxxx/yandexgpt-lite/latest")["model"] == "yandexgpt-lite"
    assert pricing.reference_match("gpt://b1gxxx/yandexgpt/latest")["model"] == "yandexgpt"
    assert pricing.reference_match("нет-такой-модели") is None
    # Отдельная модель не наследует цену похожей по имени.
    assert pricing.reference_match("GigaChat-2-Pro")["model"] == "GigaChat-2-Pro"
    assert pricing.reference_match("GigaChat-2-Turbo") is None


def test_new_org_defaults_to_economy(client):
    # Новая организация по умолчанию на самом дешёвом пресете: отчёты пишет быстрая модель.
    assert client.get("/api/ai/settings").json()["preset"] == "economy"


def test_pricing_reference_table(client):
    body = client.get("/api/ai/pricing").json()
    assert body["approximate"] is True
    assert body["checked"] == pricing.CHECKED
    by_model = {x["model"]: x for x in body["reference"]}
    assert set(by_model) >= {"GigaChat-2", "GigaChat-2-Max", "yandexgpt-lite", "yandexgpt"}
    assert by_model["GigaChat-2"]["costs"]["analyze"] == pytest.approx((2500 + 1200) * 65 / 1_000_000)
    assert by_model["GigaChat-2-Max"]["costs"]["analyze"] == pytest.approx((2500 + 1200) * 650 / 1_000_000)
    # У новой организации без своих моделей «выбранного» ещё нет.
    assert body["selected"] == []


def test_pricing_selected_uses_entered_prices(client, secret):
    p = client.post("/api/ai/providers", json={"name": "Cloud", "base_url": "https://api.example.com/v1",
                                               "api_key": KEY, "region": "ru"}).json()
    client.put("/api/ai/settings", json={
        "preset": "economy",
        "roles": {"fast": {"provider_id": p["id"], "model": "small"},
                  "strong": {"provider_id": p["id"], "model": "big"}},
        "prices": {"big": {"in": 100, "out": 300}, "small": {"in": 10, "out": 30}}})
    body = client.get("/api/ai/pricing").json()
    sel = {s["model"]: s for s in body["selected"]}
    assert sel["small"]["source"] == "entered"
    assert sel["small"]["costs"]["analyze"] == pytest.approx((2500 * 10 + 1200 * 30) / 1_000_000)
    assert sel["big"]["source"] == "entered"
    # При пресете «экономия» анализ идёт быстрой моделью.
    assert body["analysis_role"] == "fast"


def test_pricing_keeps_a_free_side(client, secret):
    """Введённый ноль — это бесплатно: прикидка обязана совпасть с «Расходом», где он тоже ноль."""
    p = client.post("/api/ai/providers", json={"name": "Cloud", "base_url": "https://api.example.com/v1",
                                               "api_key": KEY, "region": "ru"}).json()
    client.put("/api/ai/settings", json={
        "preset": "economy", "roles": {"fast": {"provider_id": p["id"], "model": "GigaChat-2"}},
        "prices": {"GigaChat-2": {"in": 100, "out": 0}}})
    sel = client.get("/api/ai/pricing").json()["selected"][0]
    assert (sel["in"], sel["out"], sel["source"]) == (100, 0, "entered")
    assert sel["costs"]["analyze"] == pytest.approx(2500 * 100 / 1_000_000)


def test_pricing_unknown_model_has_no_cost(client, secret):
    p = client.post("/api/ai/providers", json={"name": "Loc", "base_url": "https://api.example.com/v1",
                                               "api_key": KEY, "region": "ru"}).json()
    # Модель без своей цены и без справочной: стоимость посчитать не из чего.
    client.put("/api/ai/settings", json={"preset": "economy",
                                         "roles": {"fast": {"provider_id": p["id"], "model": "mystery-7b"}}})
    sel = client.get("/api/ai/pricing").json()["selected"]
    assert sel and sel[0]["model"] == "mystery-7b"
    assert sel[0]["source"] == "unknown" and sel[0]["costs"] is None


def test_existing_org_keeps_its_choice_on_update(client, secret):
    # Организация, настроенная до смены умолчания: свой провайдер, свои модели, старый пресет «balanced».
    # Выкатка новой версии не должна молча переключить её на «экономию» или сбросить выбранные модели.
    p = client.post("/api/ai/providers", json={"name": "Cloud", "base_url": "https://api.example.com/v1",
                                               "api_key": KEY, "region": "ru"}).json()
    client.put("/api/ai/settings", json={
        "preset": "balanced",
        "roles": {"fast": {"provider_id": p["id"], "model": "small"},
                  "strong": {"provider_id": p["id"], "model": "big"}}})
    org = client.get("/api/auth/me").json()["organization_id"]
    db = open_session(org)
    try:
        # ensure_settings_row зовётся на каждом запросе; для существующей строки он ничего не трогает.
        row = ensure_settings_row(db, org)
        assert row.preset == "balanced"
        assert row.roles["strong"]["model"] == "big"
        assert row.roles["fast"]["model"] == "small"
    finally:
        close_session(db)
    # И по API видно то же самое — пресет и модели не переписаны.
    assert client.get("/api/ai/settings").json()["preset"] == "balanced"
