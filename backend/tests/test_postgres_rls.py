"""Проверка RLS на настоящем PostgreSQL. Запуск всего набора тестов на PostgreSQL:

  HRA_DATABASE_URL=postgresql+psycopg://hra_app:...@localhost/hra_test \\
  HRA_MIGRATIONS_DATABASE_URL=postgresql+psycopg://hra_owner:...@localhost/hra_test \\
  HRA_DB_APP_ROLE=hra_app pytest
"""
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.db import SessionLocal, engine, set_org

pytestmark = pytest.mark.skipif(engine.dialect.name != "postgresql", reason="нужен PostgreSQL")


def test_app_role_is_not_table_owner():
    with engine.connect() as conn:
        owner = conn.execute(text("select tableowner from pg_tables where tablename = 'vacancies'")).scalar()
        me = conn.execute(text("select current_user")).scalar()
    assert owner != me, "приложение должно подключаться не владельцем таблиц, иначе RLS не работает"


def test_rls_hides_and_blocks_other_org(client, new_client):
    v = client.post("/api/vacancies", json={"title": "Секретная", "requirements": [{"text": "Go", "kind": "must"}]}).json()
    org_a = client.get("/api/auth/me").json()["organization_id"]
    other = new_client(org="Чужая")
    org_b = other.get("/api/auth/me").json()["organization_id"]

    db = SessionLocal()
    try:
        # Без организации — ничего не видно, даже без фильтра в запросе.
        set_org(db, "")
        assert db.execute(text("select count(*) from vacancies")).scalar() == 0
        # Под чужой организацией строка не видна и не меняется.
        set_org(db, org_b)
        assert db.execute(text("select count(*) from vacancies where id = :id"), {"id": v["id"]}).scalar() == 0
        assert db.execute(text("update vacancies set title = 'взлом' where id = :id"), {"id": v["id"]}).rowcount == 0
        # Вставить строку в чужую организацию нельзя.
        with pytest.raises(DBAPIError):
            db.execute(text("insert into vacancies (id, organization_id, title, description, created_at) "
                            "values ('x1', :org, 't', '', now())"), {"org": org_a})
        db.rollback()
        # Журнал действий только дополняется.
        set_org(db, org_a)
        with pytest.raises(DBAPIError):
            db.execute(text("delete from audit_events"))
        db.rollback()
        set_org(db, org_a)
        assert db.execute(text("select title from vacancies where id = :id"), {"id": v["id"]}).scalar() == "Секретная"
    finally:
        db.rollback()
        db.close()
