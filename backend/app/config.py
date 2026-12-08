"""Настройки приложения. Всё задаётся переменными окружения с префиксом HRA_."""
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="HRA_", env_file=".env", extra="ignore")

    # SQLite для разработки; в docker-compose — PostgreSQL.
    database_url: str = f"sqlite:///{BASE_DIR / 'data' / 'app.db'}"
    # Локальное хранилище файлов. В проде — S3-совместимое хранилище в РФ.
    storage_dir: Path = BASE_DIR / "data" / "files"
    # Конфиг провайдеров ИИ. Без файла все роли обслуживает мок-модель.
    ai_config_path: Path | None = None
    max_upload_mb: int = 10
    cors_origins: list[str] = ["http://localhost:5173"]
    # Организация по умолчанию для MVP без аутентификации.
    default_org_id: str = "demo"


@lru_cache
def get_settings() -> Settings:
    return Settings()
