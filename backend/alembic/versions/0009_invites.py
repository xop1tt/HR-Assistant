"""Приглашения сотрудников по ссылке

Revision ID: 0009
Revises: 0008
"""
import os

import sqlalchemy as sa

from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "invites",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("organization_id", sa.String(length=64), nullable=False),
        sa.Column("role", sa.String(length=16), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("created_by", sa.String(length=32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("used_by", sa.String(length=32), nullable=False),
        sa.Column("revoked", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_invites_organization_id"), "invites", ["organization_id"], unique=False)
    # Без RLS, как users и auth_sessions: приглашение ищут по токену до входа. Права — как у них.
    role = os.environ.get("HRA_DB_APP_ROLE")
    if role and op.get_bind().dialect.name == "postgresql":
        if not role.replace("_", "").isalnum():
            raise ValueError(f"Недопустимое имя роли: {role}")
        op.execute(f'GRANT SELECT, INSERT, UPDATE, DELETE ON invites TO "{role}"')


def downgrade() -> None:
    op.drop_index(op.f("ix_invites_organization_id"), table_name="invites")
    op.drop_table("invites")
