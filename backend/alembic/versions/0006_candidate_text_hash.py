"""Отпечаток текста резюме для поиска дубликатов

Revision ID: 0006
Revises: 0005
"""
import hashlib
import re

import sqlalchemy as sa

from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def _fingerprint(text: str) -> str:
    # Та же формула, что app.services.extraction.text_fingerprint (копия: миграция не зависит от кода приложения).
    words = re.findall(r"\w+", (text or "").lower().replace("ё", "е"))
    return hashlib.sha256(" ".join(words).encode()).hexdigest()


def upgrade() -> None:
    with op.batch_alter_table("candidates", schema=None) as batch_op:
        batch_op.add_column(sa.Column("text_hash", sa.String(length=64), server_default="", nullable=False))
        batch_op.create_index(batch_op.f("ix_candidates_text_hash"), ["text_hash"], unique=False)
    conn = op.get_bind()
    pg = conn.dialect.name == "postgresql"
    if pg:
        # FORCE RLS скрывает строки и от владельца таблицы, пока не задана организация: на время заполнения снимаем.
        op.execute("ALTER TABLE candidates NO FORCE ROW LEVEL SECURITY")
    cand = sa.table("candidates", sa.column("id", sa.String), sa.column("raw_text", sa.Text),
                    sa.column("text_hash", sa.String))
    rows = conn.execute(sa.select(cand.c.id, cand.c.raw_text)).fetchall()
    for cid, text in rows:
        conn.execute(cand.update().where(cand.c.id == cid).values(text_hash=_fingerprint(text)))
    if pg:
        op.execute("ALTER TABLE candidates FORCE ROW LEVEL SECURITY")


def downgrade() -> None:
    with op.batch_alter_table("candidates", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f("ix_candidates_text_hash"))
        batch_op.drop_column("text_hash")
