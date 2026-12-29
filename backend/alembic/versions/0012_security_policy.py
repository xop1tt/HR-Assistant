"""Политика безопасности организации, время последней активности сессии, дата смены пароля

Revision ID: 0012
Revises: 0011
"""
import sqlalchemy as sa

from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("organizations", schema=None) as b:
        b.add_column(sa.Column("security", sa.JSON(), nullable=True))
    with op.batch_alter_table("users", schema=None) as b:
        b.add_column(sa.Column("password_changed_at", sa.DateTime(timezone=True), nullable=True))
    with op.batch_alter_table("auth_sessions", schema=None) as b:
        b.add_column(sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("auth_sessions", schema=None) as b:
        b.drop_column("last_seen_at")
    with op.batch_alter_table("users", schema=None) as b:
        b.drop_column("password_changed_at")
    with op.batch_alter_table("organizations", schema=None) as b:
        b.drop_column("security")
