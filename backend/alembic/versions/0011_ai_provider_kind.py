"""Тип подключения провайдера ИИ, шаблон каталога и параметры (GigaChat, Yandex)

Revision ID: 0011
Revises: 0010
"""
import sqlalchemy as sa

from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("ai_providers", schema=None) as b:
        b.add_column(sa.Column("kind", sa.String(32), nullable=False, server_default="openai_compatible"))
        b.add_column(sa.Column("template", sa.String(32), nullable=False, server_default=""))
        b.add_column(sa.Column("options", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("ai_providers", schema=None) as b:
        b.drop_column("options")
        b.drop_column("template")
        b.drop_column("kind")
