"""Row Level Security по organization_id (только PostgreSQL)

Приложение выставляет app.organization_id в начале работы с данными организации
(app/db.py: set_org) и видит только свои строки. Таблицы users, auth_sessions,
organizations и jobs без RLS: по ним идёт вход и работа воркера, приложение
фильтрует их само.

Приложение должно подключаться ролью, которая НЕ владеет таблицами (владелец
обходит политики). Имя этой роли задайте в HRA_DB_APP_ROLE перед миграцией,
тогда ей будут выданы права на таблицы.

Revision ID: 0002
Revises: 0001
"""
import os

from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

RLS_TABLES = ["vacancies", "requirements", "candidates", "analyses", "audit_events"]
ALL_TABLES = RLS_TABLES + ["organizations", "users", "auth_sessions", "jobs"]


def _quote_ident(name: str) -> str:
    if not name.replace("_", "").isalnum():
        raise ValueError(f"Недопустимое имя роли: {name}")
    return '"' + name + '"'


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    for t in RLS_TABLES:
        op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {t} FORCE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY org_isolation ON {t} "
            "USING (organization_id = current_setting('app.organization_id', true)) "
            "WITH CHECK (organization_id = current_setting('app.organization_id', true))"
        )
    role = os.environ.get("HRA_DB_APP_ROLE")
    if role:
        r = _quote_ident(role)
        op.execute(f"GRANT USAGE ON SCHEMA public TO {r}")
        op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {', '.join(ALL_TABLES)} TO {r}")
        # Журнал действий только дополняется.
        op.execute(f"REVOKE UPDATE, DELETE ON audit_events FROM {r}")


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    for t in RLS_TABLES:
        op.execute(f"DROP POLICY IF EXISTS org_isolation ON {t}")
        op.execute(f"ALTER TABLE {t} NO FORCE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {t} DISABLE ROW LEVEL SECURITY")
