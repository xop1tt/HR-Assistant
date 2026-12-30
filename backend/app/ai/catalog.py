"""Каталог провайдеров ИИ для окна «Добавить провайдера».

Шаблон заполняет всё за пользователя: адрес, тип, где обрабатываются данные, где взять ключ
и какие модели взять для анализа. Пользователь видит только понятные подписи и поле для ключа;
остальное можно поправить в «Для опытных».

Модели не зашиты намертво: при подключении программа спрашивает у провайдера список (GET /models)
и выбирает из него по списку предпочтений (`models`). Если провайдер список не отдаёт, берутся
`default_models`.
"""
import copy

from . import gigachat

TEMPLATES: list[dict] = [
    {
        "id": "gigachat", "title": "GigaChat", "vendor": "Сбер",
        "blurb": "Нейросеть Сбера. Данные остаются в России. Вход через Сбер ID.",
        "kind": "gigachat", "base_url": gigachat.API_URL, "region": "ru", "json_mode": False,
        "key_url": "https://developers.sber.ru/studio/workspaces/my-space/get/gigachat-api",
        "key_steps": ["Войдите через Сбер ID", "Нажмите «Получить ключ» или «Сгенерировать ключ»",
                      "Скопируйте ключ авторизации и вернитесь сюда"],
        "key_label": "Ключ авторизации",
        "key_help": "Длинная строка из личного кабинета GigaChat. Остальное программа сделает сама.",
        # Ключ авторизации — base64 от «client_id:client_secret»: длинная строка без пробелов.
        "key_pattern": r"^[A-Za-z0-9+/]{40,}={0,2}$",
        "options": {"scope": {"label": "Кто платит за GigaChat", "choices": [
            {"value": "GIGACHAT_API_PERS", "label": "Я сам, как частное лицо"},
            {"value": "GIGACHAT_API_B2B", "label": "Компания или ИП, купленный пакет"},
            {"value": "GIGACHAT_API_CORP", "label": "Компания или ИП, оплата по факту"},
        ], "default": "GIGACHAT_API_PERS"}},
        "models": {"fast": ["gigachat-2", "gigachat"],
                   "strong": ["gigachat-2-max", "gigachat-max", "gigachat-2-pro", "gigachat-pro", "gigachat-2", "gigachat"]},
        "default_models": {"fast": "GigaChat-2", "strong": "GigaChat-2-Max"},
        "note": "Если программа не может соединиться со Сбером из-за сертификата, администратор сервера задаёт "
                "HRA_AI_CA_BUNDLE с сертификатами НУЦ Минцифры.",
    },
    {
        "id": "yandex", "title": "YandexGPT", "vendor": "Яндекс",
        "blurb": "Нейросеть Яндекса. Данные остаются в России. Нужен аккаунт Яндекс Облака с привязанной картой.",
        "kind": "openai_compatible", "base_url": "https://llm.api.cloud.yandex.net/v1", "region": "ru",
        "json_mode": False,
        "key_url": "https://aistudio.yandex.cloud/platform/",
        "key_steps": ["Войдите в Яндекс AI Studio", "Нажмите «Создать API-ключ» справа вверху, затем «Создать»",
                      "Скопируйте секретный ключ (он показывается один раз) и вернитесь сюда"],
        "key_label": "Секретный ключ",
        "key_help": "Строка, которая начинается с AQVN.",
        # Секрет API-ключа Яндекс Облака начинается с AQVN.
        "key_pattern": r"^AQVN[A-Za-z0-9_\-]{20,}$",
        "options": {"folder_id": {"label": "Код каталога", "placeholder": "b1g…",
                                  "help": "Начинается с b1g. Можно вставить и адрес страницы AI Studio: код найдём в нём сами."}},
        "model_hint": "gpt://<каталог>/yandexgpt/latest",
        "models": {"fast": ["yandexgpt-lite", "yandexgpt-5-lite"],
                   "strong": ["yandexgpt/", "yandexgpt-5.1", "yandexgpt-5-pro", "aliceai-llm", "yandexgpt"]},
        "default_models": {"fast": "yandexgpt-lite", "strong": "yandexgpt"},
        "note": "Запись запросов на стороне Яндекса программа отключает сама.",
    },
    {
        "id": "cloudru", "title": "Cloud.ru", "vendor": "Cloud.ru",
        "blurb": "Открытые нейросети (Qwen, GLM и другие) в облаке Cloud.ru. Данные остаются в России.",
        "kind": "openai_compatible", "base_url": "https://foundation-models.api.cloud.ru/v1", "region": "ru",
        "json_mode": False,
        "key_url": "https://console.cloud.ru/",
        "key_steps": ["Войдите в личный кабинет Cloud.ru", "Откройте Foundation Models и создайте API-ключ",
                      "Скопируйте ключ и вернитесь сюда"],
        "key_label": "API-ключ", "key_help": "Ключ из личного кабинета Cloud.ru.",
        "key_pattern": r"^[A-Za-z0-9_\-.=]{24,}$",
        "options": {},
        "models": {"fast": ["qwen3-next", "gpt-oss-20b", "qwen3-30b", "glm-4.5-air"],
                   "strong": ["qwen3-235b", "gpt-oss-120b", "glm-4.6", "glm-4.5", "deepseek"]},
    },
    {
        "id": "ollama", "title": "Ollama", "vendor": "В сети компании",
        "blurb": "Нейросеть работает у вас, без интернета. Ollama должна быть уже установлена.",
        "kind": "openai_compatible", "base_url": "http://ai.example.com:11434/v1", "region": "ru", "json_mode": True,
        "key_label": "Ключ", "key_help": "Обычно не нужен: оставьте пустым.", "needs_key": False,
        "options": {},
        "note": "Адрес внутри сети компании работает, только если администратор сервера включил "
                "HRA_AI_ALLOW_PRIVATE_HOSTS.",
        "private": True,
    },
    {
        "id": "vllm", "title": "Свой сервер vLLM", "vendor": "Сервер компании",
        "blurb": "Нейросеть на сервере вашей компании. Адрес подскажет администратор.",
        "kind": "openai_compatible", "base_url": "http://ai.example.com:8000/v1", "region": "ru", "json_mode": True,
        "key_label": "Ключ", "key_help": "Нужен, только если на сервере задан ключ (--api-key).", "needs_key": False,
        "options": {},
        "note": "Адрес внутри сети компании работает, только если администратор сервера включил "
                "HRA_AI_ALLOW_PRIVATE_HOSTS.",
        "private": True,
    },
    {
        "id": "custom", "title": "Другой сервис", "vendor": "",
        "blurb": "Любой сервис с API в формате OpenAI. Понадобятся адрес и ключ.",
        "kind": "openai_compatible", "base_url": "", "region": "", "json_mode": True,
        "key_label": "API-ключ", "key_help": "", "options": {}, "needs_key": False,
    },
]

KINDS = ("openai_compatible", "gigachat")
# Адрес-образец в шаблонах своих серверов: подсказка, а не настоящий сервер.
SAMPLE_HOST = "ai.example.com"
BY_ID = {t["id"]: t for t in TEMPLATES}

# Ollama на этом же компьютере: в настольной программе адрес известен заранее.
LOCAL_OLLAMA_URL = "http://localhost:11434/v1"


def templates(local_mode: bool = False) -> list[dict]:
    """Шаблоны для интерфейса. В настольной программе Ollama сразу смотрит на этот компьютер."""
    out = copy.deepcopy(TEMPLATES)
    if local_mode:
        for t in out:
            if t["id"] == "ollama":
                t["base_url"] = LOCAL_OLLAMA_URL
                t["vendor"] = "На этом компьютере"
                t.pop("note", None)
    return out


def template(template_id: str, local_mode: bool = False) -> dict | None:
    return next((t for t in templates(local_mode) if t["id"] == template_id), None)


def _skip(name: str) -> bool:
    # Модели для векторов, речи и картинок для анализа резюме не годятся.
    n = name.lower()
    return any(w in n for w in ("embed", "rerank", "whisper", "tts", "image", "vision-only"))


def pick_models(tpl: dict, available: list[str]) -> dict[str, str]:
    """Модели для быстрой и сильной задач: первая подходящая по списку предпочтений шаблона,
    иначе первая модель провайдера; если провайдер список не отдал — модели по умолчанию."""
    usable = [m for m in available if not _skip(m)]
    defaults = tpl.get("default_models") or {}
    prefs = tpl.get("models") or {}
    out: dict[str, str] = {}
    for role in ("fast", "strong"):
        chosen = ""
        for want in prefs.get(role, []):
            want = want.lower()  # noqa: PLW2901
            # Точное совпадение важнее вхождения: «gigachat-2» не должен выбрать «gigachat-2-max».
            exact = [m for m in usable if m.lower() == want or m.lower().endswith("/" + want)]
            part = [m for m in usable if want in m.lower()]
            if exact or part:
                chosen = (exact or part)[0]
                break
        out[role] = chosen or (usable[0] if usable else defaults.get(role, ""))
    if not out["fast"]:
        out["fast"] = out["strong"]
    if not out["strong"]:
        out["strong"] = out["fast"]
    return out


def yandex_model_uri(model: str, folder_id: str) -> str:
    """YandexGPT ждёт модель в виде gpt://<каталог>/<модель>/latest."""
    if not model or "://" in model or not folder_id:
        return model
    return f"gpt://{folder_id}/{model}" + ("" if "/" in model else "/latest")
