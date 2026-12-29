"""Локальная учётная запись: код восстановления пароля

Revision ID: 0016
Revises: 0015
"""
import sqlalchemy as sa

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("recovery_hash", sa.String(length=255), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "recovery_hash")
