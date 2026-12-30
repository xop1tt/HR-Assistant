"""Чат с моделью по резюме кандидата

Revision ID: 0017
Revises: 0016
"""
import sqlalchemy as sa

from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("candidates", sa.Column("chat", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("candidates", "chat")
