"""Справочные цены провайдеров и прикидка стоимости одного запроса к модели.

Это ориентир, а не счёт: фактический расход считается по реальным токенам (раздел «Расход»).
Цены взяты с официальных страниц провайдеров, с НДС, в рублях за 1 млн токенов; они приблизительные
и со временем меняются. У GigaChat и YandexGPT вход и выход тарифицируются по одной ставке.
"""
from typing import TypedDict

# Дата, когда справочные цены сверялись с официальными страницами провайдеров.
CHECKED = "2026-12-30"


class RequestType(TypedDict):
    id: str
    tokens_in: int
    tokens_out: int


# Цена модели: ₽ за 1 млн токенов входа и выхода, плюс справочные подписи.
Reference = TypedDict("Reference", {"model": str, "provider": str,
                                    "in": float, "out": float, "url": str})

# Токены на один запрос каждого типа. Системный промпт измерен по app/ai/prompts.py; текст резюме
# и ответ модели взяты типовыми (резюме ~1500 токенов). Оценка грубая — для порядка величины.
REQUEST_TYPES: list[RequestType] = [
    {"id": "analyze", "tokens_in": 2500, "tokens_out": 1200},
    {"id": "summary", "tokens_in": 1800, "tokens_out": 600},
    {"id": "chat", "tokens_in": 2200, "tokens_out": 500},
]

# Ориентир цен, ₽ за 1 млн токенов. Там, где провайдер не делит вход и выход, in == out.
REFERENCE: list[Reference] = [
    {"model": "GigaChat-2", "provider": "GigaChat", "in": 65.0, "out": 65.0,
     "url": "https://developers.sber.ru/docs/ru/gigachat/tariffs/legal-tariffs"},
    {"model": "GigaChat-2-Pro", "provider": "GigaChat", "in": 500.0, "out": 500.0,
     "url": "https://developers.sber.ru/docs/ru/gigachat/tariffs/legal-tariffs"},
    {"model": "GigaChat-2-Max", "provider": "GigaChat", "in": 650.0, "out": 650.0,
     "url": "https://developers.sber.ru/docs/ru/gigachat/tariffs/legal-tariffs"},
    {"model": "yandexgpt-lite", "provider": "YandexGPT", "in": 200.0, "out": 200.0,
     "url": "https://yandex.cloud/ru/docs/foundation-models/pricing"},
    {"model": "yandexgpt", "provider": "YandexGPT", "in": 1200.0, "out": 1200.0,
     "url": "https://yandex.cloud/ru/docs/foundation-models/pricing"},
]


def request_cost(price: dict) -> dict[str, float]:
    """{тип запроса: ₽} для одной модели по её цене price={"in": …, "out": …} (₽ за 1 млн токенов)."""
    pin, pout = float(price.get("in") or 0), float(price.get("out") or 0)
    return {r["id"]: round((r["tokens_in"] * pin + r["tokens_out"] * pout) / 1_000_000, 4)
            for r in REQUEST_TYPES}


def reference_match(model: str) -> Reference | None:
    """Справочная цена для имени модели по точному совпадению. Имя сверяется целиком, а у Яндекса
    (gpt://<каталог>/<модель>/latest) — как отдельный сегмент пути, чтобы «GigaChat-2-Pro» не получил
    цену «GigaChat-2», а каталог Яндекса не спутался с моделью."""
    m = (model or "").lower().strip()
    segments = set(m.replace(":", "/").split("/"))
    for r in REFERENCE:
        key = r["model"].lower()
        if m == key or key in segments:
            return r
    return None
