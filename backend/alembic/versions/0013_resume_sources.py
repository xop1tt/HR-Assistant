"""Площадки с резюме (hh.ru, SuperJob) и происхождение кандидата

Revision ID: 0013
Revises: 0012
"""
import os

import sqlalchemy as sa

from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "resume_sources",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("organization_id", sa.String(length=64), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("name", sa.String(length=64), nullable=False),
        sa.Column("enabled", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("client_id", sa.String(length=255), nullable=False),
        sa.Column("client_secret_enc", sa.Text(), nullable=False),
        sa.Column("key_hint", sa.String(length=8), nullable=False),
        sa.Column("redirect_uri", sa.String(length=512), nullable=False),
        sa.Column("options", sa.JSON(), nullable=True),
        sa.Column("access_token_enc", sa.Text(), nullable=False),
        sa.Column("refresh_token_enc", sa.Text(), nullable=False),
        sa.Column("token_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("account", sa.JSON(), nullable=True),
        sa.Column("status", sa.String(length=16), server_default="disconnected", nullable=False),
        sa.Column("status_error", sa.String(length=255), server_default="", nullable=False),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_resume_sources_organization_id"), "resume_sources", ["organization_id"], unique=False)
    with op.batch_alter_table("candidates", schema=None) as b:
        b.add_column(sa.Column("source", sa.String(length=16), server_default="upload", nullable=False))
        b.add_column(sa.Column("source_ref", sa.String(length=128), server_default="", nullable=False))
        b.add_column(sa.Column("source_url", sa.String(length=512), server_default="", nullable=False))
        b.add_column(sa.Column("source_account_id", sa.String(length=32), nullable=True))
        b.create_index(b.f("ix_candidates_source_ref"), ["source_ref"], unique=False)

    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("ALTER TABLE resume_sources ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE resume_sources FORCE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY org_isolation ON resume_sources "
        "USING (organization_id = current_setting('app.organization_id', true)) "
        "WITH CHECK (organization_id = current_setting('app.organization_id', true))"
    )
    role = os.environ.get("HRA_DB_APP_ROLE")
    if role:
        if not role.replace("_", "").isalnum():
            raise ValueError(f"Недопустимое имя роли: {role}")
        op.execute(f'GRANT SELECT, INSERT, UPDATE, DELETE ON resume_sources TO "{role}"')


def downgrade() -> None:
    with op.batch_alter_table("candidates", schema=None) as b:
        b.drop_index(b.f("ix_candidates_source_ref"))
        b.drop_column("source_account_id")
        b.drop_column("source_url")
        b.drop_column("source_ref")
        b.drop_column("source")
    op.drop_index(op.f("ix_resume_sources_organization_id"), table_name="resume_sources")
    op.drop_table("resume_sources")
