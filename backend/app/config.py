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

    # Конфиг провайдеров ИИ. Без файла все роли обслуживает мок-модель.
    ai_config_path: Path | None = None
    max_upload_mb: int = 10
    cors_origins: list[str] = []

    # Вход. Регистрация новой организации: всегда разрешена для самой первой,
    # дальше — только если allow_signup (например, для SaaS).
    allow_signup: bool = False
    session_ttl_hours: int = 12
    cookie_secure: bool = True  # в разработке по http выставьте HRA_COOKIE_SECURE=false
    login_max_attempts: int = 5
    login_window_seconds: int = 900

    # Обновления. Канал (stable/beta) и автоскачивание выбирает администратор в настройках;
    # здесь — откуда брать и куда класть. Скачанный архив устанавливает deploy/update.sh.
    updates_enabled: bool = True
    update_manifest_url: str = "https://xop1tt.github.io/HR-Assistant/updates/{channel}.json"
    # Архивы принимаются только по ссылкам с этим началом (плюс тег релиза).
    update_download_prefix: str = "https://github.com/xop1tt/HR-Assistant/releases/download/"
    updates_dir: Path = BASE_DIR / "data" / "updates"
    update_check_hours: float = 6.0
    update_max_mb: int = 500
    # Открытый ключ Ed25519 (PEM) для проверки подписи манифеста. По умолчанию —
    # app/updates/release-signing.pub из репозитория. Без ключа обновления не скачиваются.
    update_public_key: str | None = None
    # Версия установки. По умолчанию из файла backend/VERSION, который кладёт сборка релиза.
    version: str | None = None

    @field_validator("ai_config_path", "s3_endpoint_url", mode="before")
    @classmethod
    def _empty_is_none(cls, v):
        # Пустая переменная окружения (например, из docker compose) — то же, что не задана.
        return None if v == "" else v


@lru_cache
def get_settings() -> Settings:
    return Settings()
