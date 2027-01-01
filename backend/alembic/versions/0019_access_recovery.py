"""Восстановление доступа: заявка владельцу и одноразовые ссылки для нового пароля

Revision ID: 0019
Revises: 0018
"""
import os

import sqlalchemy as sa

from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("access_requested_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("access_lost_second_step", sa.Boolean(), server_default=sa.false(), nullable=False))
    op.create_table(
        "reset_links",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("organization_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("reset_second_step", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"]),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_reset_links_organization_id"), "reset_links", ["organization_id"], unique=False)
    op.create_index(op.f("ix_reset_links_user_id"), "reset_links", ["user_id"], unique=False)
    # Без RLS, как invites: ссылку ищут по токену до входа. Права — как у них.
    role = os.environ.get("HRA_DB_APP_ROLE")
    if role and op.get_bind().dialect.name == "postgresql":
        if not role.replace("_", "").isalnum():
            raise ValueError(f"Недопустимое имя роли: {role}")
        op.execute(f'GRANT SELECT, INSERT, UPDATE, DELETE ON reset_links TO "{role}"')


def downgrade() -> None:
    op.drop_index(op.f("ix_reset_links_user_id"), table_name="reset_links")
    op.drop_index(op.f("ix_reset_links_organization_id"), table_name="reset_links")
    op.drop_table("reset_links")
    op.drop_column("users", "access_lost_second_step")
    op.drop_column("users", "access_requested_at")
