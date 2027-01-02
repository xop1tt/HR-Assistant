"""Обновление базы с данными: установка со старой версией доходит до текущей и ничего не теряет.

Остальные тесты мигрируют пустую базу, а ошибка переноса данных (новый обязательный столбец, пересборка таблицы
в SQLite, RLS, которая прячет строки от владельца) видна только на заполненной.
"""
import json
import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import JSON, Boolean, DateTime, MetaData, create_engine, func, inspect, make_url, select, table, text

import alembic.command
import alembic.script
from app.config import get_settings
from app.db import engine
from app.migrations import alembic_config, upgrade_db

# С 0004 установки существуют в поле (0.2.0); 0008 — середина пути.
OLD = ["0004", "0008"]
NOW = datetime(2026, 1, 15, 9, 0, tzinfo=UTC)
ORG, USER, VACANCY, CANDIDATE, REQUIREMENT, ANALYSIS = ("org1", *(uuid.UUID(int=i).hex for i in range(1, 6)))


@pytest.fixture
def empty_db(tmp_path):
    """Отдельная пустая база той же СУБД, на которой идут тесты. В PostgreSQL ей владеет роль без прав
    суперпользователя, как в managed-базе: суперпользователь обходит RLS и скрыл бы ошибку."""
    if engine.dialect.name != "postgresql":
        yield f"sqlite:///{tmp_path}/old.db"
        return
    import psycopg
    from psycopg import sql

    admin_url = make_url(get_settings().migrations_database_url)
    name = f"hra_mig_{uuid.uuid4().hex[:10]}"
    who = sql.Identifier(name)
    with psycopg.connect(admin_url.set(drivername="postgresql").render_as_string(hide_password=False), autocommit=True) as admin:
        admin.execute(sql.SQL("create role {} login password {}").format(who, sql.Literal(name)))
        admin.execute(sql.SQL("create database {} owner {}").format(who, who))
        try:
            yield admin_url.set(username=name, password=name, database=name).render_as_string(hide_password=False)
        finally:
            admin.execute(sql.SQL("drop database {} with (force)").format(who))
            admin.execute(sql.SQL("drop owned by {}").format(who))
            admin.execute(sql.SQL("drop role {}").format(who))


def _blank(column):
    """Значение обязательного столбца, о котором тест не знает: схема у старых версий разная."""
    if isinstance(column.type, DateTime):
        return NOW
    if isinstance(column.type, JSON):
        return {}
    if isinstance(column.type, Boolean):
        return False
    return "" if column.type.python_type is str else 0


def _insert(conn, table, **values):
    known = {c.name: c for c in table.columns}
    unknown = set(values) - set(known)
    assert not unknown, f"{table.name}: в старой схеме нет {unknown}"
    row = {n: _blank(c) for n, c in known.items() if not c.nullable and c.server_default is None}
    conn.execute(table.insert().values(**{**row, **values}))


def _fill(url: str) -> dict[str, int]:
    old = create_engine(url)
    meta = MetaData()
    meta.reflect(old)
    t = meta.tables
    with old.begin() as c:
        if old.dialect.name == "postgresql":
            c.execute(text("select set_config('app.organization_id', :o, true)"), {"o": ORG})
        _insert(c, t["organizations"], id=ORG, name="Старая компания")
        _insert(c, t["users"], id=USER, organization_id=ORG, email="old@hra.dev", name="Владелец", role="admin", is_active=True)
        _insert(c, t["vacancies"], id=VACANCY, organization_id=ORG, title="Бухгалтер", description="Описание")
        _insert(c, t["requirements"], id=REQUIREMENT, organization_id=ORG, vacancy_id=VACANCY, text="1С", kind="must")
        _insert(c, t["candidates"], id=CANDIDATE, organization_id=ORG, vacancy_id=VACANCY, file_name="cv.txt",
                storage_key="org1/x", display_name="Тест Тестов", raw_text="Опыт 1С", anonymized_text="Опыт 1С",
                status="done", decision="invite", decided_by=USER, decided_at=NOW)
        _insert(c, t["analyses"], id=ANALYSIS, organization_id=ORG, candidate_id=CANDIDATE, score=80, recommendation="good",
                provider="yandex", model="yandexgpt", prompt_version="2.0",
                result={"summary": "Подходит", "requirements": [{"requirement_id": REQUIREMENT, "status": "yes"}]})
        _insert(c, t["audit_events"], id=uuid.uuid4().hex, organization_id=ORG, user_id=USER, action="vacancy.create",
                object_type="vacancy", object_id=VACANCY)
        counts = {n: c.scalar(select(func.count()).select_from(x)) for n, x in t.items()}
    old.dispose()
    return counts


@pytest.mark.parametrize("revision", OLD)
def test_old_database_is_upgraded_without_losses(empty_db, revision):
    alembic.command.upgrade(alembic_config(empty_db), revision)
    before = _fill(empty_db)
    assert before["candidates"] == before["analyses"] == before["audit_events"] == 1

    upgrade_db(empty_db)

    new = create_engine(empty_db)
    try:
        with new.connect() as c:
            if new.dialect.name == "postgresql":
                c.execute(text("select set_config('app.organization_id', :o, true)"), {"o": ORG})
            after = {n: c.scalar(select(func.count()).select_from(table(n))) for n in before}
            cand = c.execute(text("select display_name, raw_text, decision, decided_by from candidates")).one()
            result = c.scalar(text("select result from analyses"))
            head = c.scalar(text("select version_num from alembic_version"))
        assert after == before
        assert tuple(cand) == ("Тест Тестов", "Опыт 1С", "invite", USER)
        result = json.loads(result) if isinstance(result, str) else result
        assert result["requirements"][0]["status"] == "yes"
        assert head == alembic.script.ScriptDirectory.from_config(alembic_config(empty_db)).get_current_head()
        assert "chat" in {x["name"] for x in inspect(new).get_columns("candidates")}
    finally:
        new.dispose()
    upgrade_db(empty_db)  # повторный запуск ничего не делает: так программа стартует каждый раз
