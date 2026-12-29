"""Миграции схемы (Alembic). Запуск вручную: python -m app.migrations"""
from pathlib import Path

from alembic.config import Config

from alembic import command

from .config import get_settings

ROOT = Path(__file__).resolve().parent.parent


def alembic_config(url: str | None = None) -> Config:
    # Без чтения alembic.ini: в нём кириллица, а configparser берёт кодировку системы
    # (ASCII/cp1251 в собранном движке настольной программы). Нужен только путь к миграциям.
    cfg = Config()
    cfg.set_main_option("script_location", str(ROOT / "alembic"))
    s = get_settings()
    cfg.set_main_option("sqlalchemy.url", (url or s.migrations_database_url or s.database_url).replace("%", "%%"))
    return cfg


def upgrade_db(url: str | None = None) -> None:
    command.upgrade(alembic_config(url), "head")


if __name__ == "__main__":
    upgrade_db()
