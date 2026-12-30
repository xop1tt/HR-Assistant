"""Слой ИИ: регион и лимиты провайдера, проверка доступности, политика ПДн, кэш анализов

Revision ID: 0007
Revises: 0006
"""
import sqlalchemy as sa

from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("ai_providers", schema=None) as b:
        b.add_column(sa.Column("region", sa.String(length=16), server_default="ru", nullable=False))
        b.add_column(sa.Column("max_concurrency", sa.Integer(), server_default="4", nullable=False))
        b.add_column(sa.Column("json_mode", sa.Boolean(), server_default=sa.true(), nullable=False))
        b.add_column(sa.Column("status", sa.String(length=16), server_default="unknown", nullable=False))
        b.add_column(sa.Column("status_error", sa.String(length=255), server_default="", nullable=False))
        b.add_column(sa.Column("checked_at", sa.DateTime(timezone=True), nullable=True))
    with op.batch_alter_table("ai_settings", schema=None) as b:
        b.add_column(sa.Column("pd_policy", sa.String(length=16), server_default="ru_only", nullable=False))
    with op.batch_alter_table("analyses", schema=None) as b:
        b.add_column(sa.Column("input_hash", sa.String(length=64), server_default="", nullable=False))
        b.create_index(b.f("ix_analyses_input_hash"), ["input_hash"], unique=False)
    _backfill_regions()


RU_HOST_MARKS = ("yandex", "cloud.ru", "sber", "gigachat", "selectel", "mts", "vk.com", "vkcloud", ".ru")


def guess_region(url: str) -> str:
    """Копия app.services.ai_settings.guess_region на момент миграции: миграции не зависят от кода приложения."""
    import ipaddress
    from urllib.parse import urlparse

    host = (urlparse(url).hostname or "").lower()
    if not host or host == "localhost" or host.endswith((".local", ".localhost", ".internal")):
        return "ru"
    try:
        if not ipaddress.ip_address(host).is_global:
            return "ru"
    except ValueError:
        pass
    return "ru" if any(m in host for m in RU_HOST_MARKS) else "foreign"


def _backfill_regions() -> None:
    """Регион уже добавленных провайдеров — по адресу. Чтобы обновление не остановило работающие анализы,
    организациям, у которых роли уже назначены зарубежным провайдерам, ставится политика «любые»."""
    bind = op.get_bind()
    pg = bind.dialect.name == "postgresql"
    if pg:
        # FORCE RLS скрывает строки и от владельца таблицы, пока не задана организация: на время заполнения снимаем.
        for t in ("ai_providers", "ai_settings"):
            op.execute(f"ALTER TABLE {t} NO FORCE ROW LEVEL SECURITY")
    try:
        _backfill(bind)
    finally:
        if pg:
            for t in ("ai_providers", "ai_settings"):
                op.execute(f"ALTER TABLE {t} FORCE ROW LEVEL SECURITY")


def _backfill(bind) -> None:
    import json

    foreign = set()
    for pid, url in bind.execute(sa.text("SELECT id, base_url FROM ai_providers")).all():
        if guess_region(url) == "foreign":
            foreign.add(pid)
            bind.execute(sa.text("UPDATE ai_providers SET region = 'foreign' WHERE id = :id"), {"id": pid})
    if not foreign:
        return
    for sid, roles in bind.execute(sa.text("SELECT id, roles FROM ai_settings")).all():
        roles = json.loads(roles) if isinstance(roles, str) else (roles or {})  # noqa: PLW2901
        if any((r or {}).get("provider_id") in foreign for r in roles.values()):
            bind.execute(sa.text("UPDATE ai_settings SET pd_policy = 'any' WHERE id = :id"), {"id": sid})


def downgrade() -> None:
    with op.batch_alter_table("analyses", schema=None) as b:
        b.drop_index(b.f("ix_analyses_input_hash"))
        b.drop_column("input_hash")
    with op.batch_alter_table("ai_settings", schema=None) as b:
        b.drop_column("pd_policy")
    with op.batch_alter_table("ai_providers", schema=None) as b:
        for col in ("checked_at", "status_error", "status", "json_mode", "max_concurrency", "region"):
            b.drop_column(col)
