"""Важность требований и сводка ИИ по вакансии

Revision ID: 0008
Revises: 0007
"""
import sqlalchemy as sa

from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("requirements", schema=None) as b:
        b.add_column(sa.Column("weight", sa.Integer(), server_default="1", nullable=False))
    with op.batch_alter_table("vacancies", schema=None) as b:
        b.add_column(sa.Column("ai_summary", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("vacancies", schema=None) as b:
        b.drop_column("ai_summary")
    with op.batch_alter_table("requirements", schema=None) as b:
        b.drop_column("weight")
