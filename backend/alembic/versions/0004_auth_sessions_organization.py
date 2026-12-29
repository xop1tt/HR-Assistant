"""organization_id в auth_sessions

После этой миграции organization_id есть во всех таблицах, кроме самой
organizations (проверяет tests/test_schema.py). Сессии заполняются по
организации пользователя.

Revision ID: 0004
Revises: 0003
"""
import os

import sqlalchemy as sa

from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("auth_sessions", schema=None) as batch_op:
        batch_op.add_column(sa.Column("organization_id", sa.String(length=64), nullable=True))
    op.execute(
        "UPDATE auth_sessions SET organization_id = "
        "(SELECT users.organization_id FROM users WHERE users.id = auth_sessions.user_id)"
    )
    op.execute("DELETE FROM auth_sessions WHERE organization_id IS NULL")
    with op.batch_alter_table("auth_sessions", schema=None) as batch_op:
        batch_op.alter_column("organization_id", existing_type=sa.String(length=64), nullable=False)
        batch_op.create_foreign_key("fk_auth_sessions_organization_id", "organizations",
                                    ["organization_id"], ["id"])
        batch_op.create_index(batch_op.f("ix_auth_sessions_organization_id"), ["organization_id"], unique=False)
    # Проверка готовности (/api/ready) читает версию схемы ролью приложения.
    role = os.environ.get("HRA_DB_APP_ROLE")
    if role and op.get_bind().dialect.name == "postgresql":
        if not role.replace("_", "").isalnum():
            raise ValueError(f"Недопустимое имя роли: {role}")
        op.execute(f'GRANT SELECT ON alembic_version TO "{role}"')


def downgrade() -> None:
    with op.batch_alter_table("auth_sessions", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_auth_sessions_organization_id"))
        batch_op.drop_constraint("fk_auth_sessions_organization_id", type_="foreignkey")
        batch_op.drop_column("organization_id")
