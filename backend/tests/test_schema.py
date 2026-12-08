"""Схема БД: изоляция организаций с первого дня и совпадение миграций с моделями."""
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import inspect

from app.db import Base, engine

# Единственная таблица без organization_id — сам справочник организаций.
# update_settings: канал обновлений один на весь сервер (одна строка id=1), не данные организации.
GLOBAL_TABLES = {"organizations", "update_settings"}


def test_every_tenant_table_has_organization_id():
    for table in Base.metadata.sorted_tables:
        if table.name in GLOBAL_TABLES:
            continue
        col = table.columns.get("organization_id")
        assert col is not None, f"{table.name}: нет organization_id"
        assert not col.nullable, f"{table.name}.organization_id может быть пустым"
        assert {fk.target_fullname for fk in col.foreign_keys} == {"organizations.id"}, table.name
        assert any(ix.columns.keys()[:1] == ["organization_id"] for ix in table.indexes) or col.index, \
            f"{table.name}: нет индекса по organization_id"


def test_migrated_db_has_organization_id_everywhere(app):
    from fastapi.testclient import TestClient

    with TestClient(app):  # при старте применяются миграции
        pass
    insp = inspect(engine)
    tables = set(insp.get_table_names()) - {"alembic_version"} - GLOBAL_TABLES
    assert tables, "миграции не создали таблиц"
    for name in tables:
        cols = {c["name"]: c for c in insp.get_columns(name)}
        assert "organization_id" in cols and not cols["organization_id"]["nullable"], name


def test_migrations_match_models(app):
    """Модели и миграции не разошлись: новое поле без миграции уронит этот тест."""
    from fastapi.testclient import TestClient

    with TestClient(app):
        pass
    with engine.connect() as conn:
        diff = compare_metadata(MigrationContext.configure(conn), Base.metadata)
    assert diff == [], f"нужна миграция: {diff}"
