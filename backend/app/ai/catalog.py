"""Каталог шаблонов провайдеров ИИ для формы «Добавить учётную запись».

Шаблон только заполняет форму: адрес, тип, регион и подсказки. Всё можно поправить вручную.
Названия моделей сюда не зашиты: список подгружается у провайдера (GET /models),
а если провайдер его не отдаёт, модель вводят вручную.
"""
from . import gigachat

TEMPLATES: list[dict] = [
    {
        "id": "gigachat", "title": "GigaChat", "vendor": "Сбер",
        "kind": "gigachat", "base_url": gigachat.API_URL, "region": "ru", "json_mode": False,
        "key_label": "Ключ авторизации (Authorization key)",
        "key_help": "В личном кабинете GigaChat API: проект → «Получить ключ». Токен доступа программа получает сама.",
        "options": {"scope": {"label": "Тип доступа", "choices": [
            {"value": "GIGACHAT_API_PERS", "label": "Физическое лицо"},
            {"value": "GIGACHAT_API_B2B", "label": "Юрлицо или ИП, пакеты"},
            {"value": "GIGACHAT_API_CORP", "label": "Юрлицо или ИП, оплата по факту"},
        ], "default": "GIGACHAT_API_PERS"}},
        "note": "Если сервер не доверяет сертификату Сбера, администратор сервера задаёт HRA_AI_CA_BUNDLE "
                "с сертификатами НУЦ Минцифры.",
    },
    {
        "id": "yandex", "title": "YandexGPT", "vendor": "Yandex AI Studio",
        "kind": "openai_compatible", "base_url": "https://llm.api.cloud.yandex.net/v1", "region": "ru",
        "json_mode": False,
        "key_label": "API-ключ сервисного аккаунта",
        "key_help": "Сервисный аккаунт с ролью ai.languageModels.user, API-ключ этого аккаунта.",
        "options": {"folder_id": {"label": "Идентификатор каталога", "placeholder": "b1g…"}},
        "model_hint": "gpt://<каталог>/yandexgpt/latest",
        "note": "Логирование запросов на стороне Яндекса программа отключает сама.",
    },
    {
        "id": "cloudru", "title": "Cloud.ru Foundation Models", "vendor": "Cloud.ru",
        "kind": "openai_compatible", "base_url": "https://foundation-models.api.cloud.ru/v1", "region": "ru",
        "json_mode": False,
        "key_label": "API-ключ", "key_help": "Создаётся в личном кабинете Cloud.ru для сервиса Foundation Models.",
        "options": {},
    },
    {
        "id": "vllm", "title": "Свой сервер vLLM", "vendor": "Сервер компании",
        "kind": "openai_compatible", "base_url": "http://адрес-сервера:8000/v1", "region": "ru", "json_mode": True,
        "key_label": "Ключ (если задан --api-key)", "key_help": "Можно оставить пустым, если сервер без ключа.",
        "options": {},
        "note": "Адрес внутри сети компании работает, только если администратор сервера включил "
                "HRA_AI_ALLOW_PRIVATE_HOSTS.",
        "private": True,
    },
    {
        "id": "ollama", "title": "Ollama", "vendor": "Сервер компании",
        "kind": "openai_compatible", "base_url": "http://адрес-сервера:11434/v1", "region": "ru", "json_mode": True,
        "key_label": "Ключ", "key_help": "Обычно не нужен.",
        "options": {},
        "note": "Адрес внутри сети компании работает, только если администратор сервера включил "
                "HRA_AI_ALLOW_PRIVATE_HOSTS.",
        "private": True,
    },
    {
        "id": "custom", "title": "Другой OpenAI-совместимый", "vendor": "",
        "kind": "openai_compatible", "base_url": "", "region": "", "json_mode": True,
        "key_label": "API-ключ", "key_help": "", "options": {},
    },
]

KINDS = ("openai_compatible", "gigachat")
BY_ID = {t["id"]: t for t in TEMPLATES}
