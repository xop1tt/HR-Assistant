"""Двухфакторный вход: ключ приложения-аутентификатора и резервные коды

Revision ID: 0018
Revises: 0017
"""
import sqlalchemy as sa

from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None

TEXTS = ("totp_secret_enc", "totp_pending_enc", "backup_codes")


def upgrade() -> None:
    for name in TEXTS:
        op.add_column("users", sa.Column(name, sa.Text(), nullable=False, server_default=""))
    op.add_column("users", sa.Column("totp_enabled_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("totp_last_step", sa.BigInteger(), nullable=False, server_default="0"))


def downgrade() -> None:
    for name in ("totp_last_step", "totp_enabled_at", *TEXTS):
        op.drop_column("users", name)
