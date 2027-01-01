"""Настройки приложения. Всё задаётся переменными окружения с префиксом HRA_."""
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="HRA_", env_file=".env", extra="ignore")

    # SQLite для разработки; в проде — PostgreSQL под ролью без прав владельца таблиц (для RLS).
    database_url: str = f"sqlite:///{BASE_DIR / 'data' / 'app.db'}"
    # Миграции выполняются ролью-владельцем. По умолчанию та же строка подключения.
    migrations_database_url: str | None = None
    # Применять миграции при старте API. В проде лучше отдельным шагом: python -m app.migrations
    auto_migrate: bool = True

    # Хранилище файлов: local (папка) или s3 (S3-совместимое хранилище в РФ).
    storage_backend: Literal["local", "s3"] = "local"
    storage_dir: Path = BASE_DIR / "data" / "files"
    s3_bucket: str = ""
    s3_endpoint_url: str | None = None  # например https://storage.yandexcloud.net
    s3_region: str = "ru-central1"
    s3_prefix: str = "resumes/"
    s3_server_side_encryption: str | None = "AES256"  # None, если хранилище не поддерживает
    # Создавать бакет командой python -m app.storage (только локальный стенд; в облаке бакет создаётся заранее).
    s3_create_bucket: bool = False
    # Ключи S3 берутся из стандартных AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY.

    # Фоновые задачи: inline — сразу в процессе API (разработка, тесты); queue — отдельный воркер.
    jobs_mode: Literal["inline", "queue"] = "inline"
    worker_poll_seconds: float = 2.0

    # OCR для сканов PDF (нужен tesseract с языковыми пакетами).
    ocr_enabled: bool = True
    ocr_languages: str = "rus+eng"
    ocr_max_pages: int = 10
    # Поиск имён людей моделью Natasha при обезличивании (если пакет установлен: requirements-ner.txt).
    ner_enabled: bool = True

    # Конфиг провайдеров ИИ. Без файла все роли обслуживает мок-модель.
    ai_config_path: Path | None = None
    # Мок-модель по ключевым словам вместо настоящей (разработка и тесты). В работе — выключено:
    # без подключённой модели анализа нет, и программа говорит об этом прямо.
    ai_demo: bool = False
    # Ключ шифрования API-ключей, которые администраторы вводят в настройках ИИ.
    # Любая длинная случайная строка (например, openssl rand -hex 32). Без него ключи не сохраняются.
    secret_key: str = ""
    # Разрешить адреса провайдеров по http и во внутренней сети (свой vLLM на сервере компании).
    # В SaaS оставьте выключенным: иначе через настройки ИИ можно обращаться к внутренним адресам.
    ai_allow_private_hosts: bool = False
    # Файл с корневыми сертификатами (PEM) для запросов к провайдерам ИИ, например сертификаты
    # НУЦ Минцифры для GigaChat. Пусто — системное хранилище сертификатов.
    ai_ca_bundle: Path | None = None
    max_upload_mb: int = 10
    # Проверять HTTPS по системному хранилищу сертификатов, а не по certifi (app/netconfig.py): нужно, если
    # прокси компании подменяет сертификаты. В локальном движке настольной программы включено всегда.
    system_certificates: bool = False

    # Площадки с резюме (hh.ru, SuperJob). Адреса можно заменить на прокси компании или тестовый стенд.
    # Учётные записи работодателя и ключи приложений задаются в интерфейсе: «Настройки → Источники резюме».
    hh_api_url: str = "https://api.hh.ru"
    hh_oauth_url: str = "https://hh.ru/oauth/authorize"
    superjob_api_url: str = "https://api.superjob.ru"
    superjob_oauth_url: str = "https://www.superjob.ru/authorize/"
    # Файл с корневыми сертификатами (PEM) для запросов к площадкам, если сервер компании подменяет TLS.
    sources_ca_bundle: Path | None = None
    sources_timeout_seconds: float = 20.0

    # Локальный режим настольной программы: один пользователь на своём компьютере, без сервера.
    # Движок слушает только 127.0.0.1, вход — по одноразовому для запуска токену от программы.
    local_mode: bool = False
    local_token: str = ""
    # Токен для /api/metrics (Prometheus). Пусто — эндпоинт выключен.
    metrics_token: str = ""
    # Папка со сборкой фронтенда: движок сам раздаёт интерфейс (в проде это делает Caddy).
    static_dir: Path | None = None
    # Папка отчётов о сбоях фоновых задач и запуска (app/crashes.py). Задаёт настольная программа.
    crash_dir: Path | None = None
    cors_origins: list[str] = []

    # Вход. Регистрация новой организации: всегда разрешена для самой первой,
    # дальше — только если allow_signup (например, для SaaS).
    allow_signup: bool = False
    # Код первого запуска: если задан, первую организацию (и её администратора) можно создать только с ним.
    # Без кода первым администратором станет любой, кто первым откроет только что развёрнутый сервер.
    setup_token: str = ""
    # Документация API (/api/docs, /api/openapi.json). На сервере в интернете её лучше выключить:
    # она перечисляет все адреса API для любого посетителя.
    api_docs: bool = True
    # Адрес, по которому сотрудники открывают программу: https://hr.company.ru. Из него строятся ссылки в письмах.
    # Взять его из запроса нельзя: заголовок Host подделывается, и ссылка увела бы на чужой сайт.
    public_url: str = ""
    # Почта сервера для писем о восстановлении доступа. Без адреса сервера почты писем нет, остаётся заявка владельцу.
    smtp_host: str = ""
    smtp_port: int = 465
    # ssl — сразу шифрованное соединение (обычно порт 465), starttls — порт 587, none — без шифрования,
    # только для почтового сервера внутри своей сети.
    smtp_security: Literal["ssl", "starttls", "none"] = "ssl"
    smtp_user: str = ""
    smtp_password: str = ""
    # Адрес отправителя; пусто — smtp_user.
    smtp_from: str = ""
    session_ttl_hours: int = 12
    cookie_secure: bool = True  # в разработке по http выставьте HRA_COOKIE_SECURE=false
    login_max_attempts: int = 5
    login_window_seconds: int = 900

    @field_validator("ai_config_path", "ai_ca_bundle", "sources_ca_bundle", "s3_endpoint_url", "static_dir", "crash_dir", mode="before")
    @classmethod
    def _empty_is_none(cls, v):
        # Пустая переменная окружения (например, из docker compose) — то же, что не задана.
        return None if v == "" else v


@lru_cache
def get_settings() -> Settings:
    return Settings()
