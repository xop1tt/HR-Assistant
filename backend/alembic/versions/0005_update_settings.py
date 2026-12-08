"""update settings: канал обновлений и автоскачивание

Revision ID: 0005
Revises: 0004
"""
import os

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "update_settings",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("channel", sa.String(16), nullable=False, server_default="stable"),
        sa.Column("auto_download", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("last_check_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=False, server_default=""),
        sa.Column("available", sa.JSON(), nullable=True),
        sa.Column("downloaded_version", sa.String(64), nullable=True),
        sa.Column("state", sa.String(16), nullable=False, server_default="idle"),
        sa.Column("updated_by", sa.String(32), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("channel in ('stable', 'beta')", name="ck_update_settings_channel"),
        sa.CheckConstraint("id = 1", name="ck_update_settings_single_row"),
    )
    role = os.environ.get("HRA_DB_APP_ROLE")
    if role and op.get_bind().dialect.name == "postgresql":
        if not role.replace("_", "").isalnum():
            raise ValueError(f"Недопустимое имя роли: {role}")
        op.execute(f'GRANT SELECT, INSERT, UPDATE ON update_settings TO "{role}"')


def downgrade() -> None:
    op.drop_table("update_settings")
