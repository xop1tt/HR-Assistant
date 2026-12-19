"""Убрать результаты мок-модели: в работе программа показывает только анализ настоящей модели

Мок-модель (сопоставление по ключевым словам) раньше включалась сама, если модель ИИ не подключена.
Её оценки выглядели как настоящие. Теперь без модели анализа нет, а прежние оценки мок-модели
удаляются: кандидат без настоящего анализа получает понятную причину и кнопку «Повторить анализ».

Revision ID: 0015
Revises: 0014
"""
import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None

MOCK = "mock"
REASON = ("Прежняя оценка была сделана демонстрационной моделью без нейросети и удалена. "
          "Подключите модель ИИ в «Настройки → ИИ и расходы» и нажмите «Повторить анализ».")
TABLES = ("analyses", "candidates", "vacancies")


def upgrade() -> None:
    bind = op.get_bind()
    pg = bind.dialect.name == "postgresql"
    if pg:
        # FORCE RLS скрывает строки и от владельца таблицы, пока не задана организация: на время чистки снимаем.
        for t in TABLES:
            op.execute(f"ALTER TABLE {t} NO FORCE ROW LEVEL SECURITY")
    try:
        _clean(bind)
    finally:
        if pg:
            for t in TABLES:
                op.execute(f"ALTER TABLE {t} FORCE ROW LEVEL SECURITY")


def _clean(bind) -> None:
    import json

    touched = [r[0] for r in bind.execute(
        sa.text("SELECT DISTINCT candidate_id FROM analyses WHERE provider = :p"), {"p": MOCK}).all()]
    bind.execute(sa.text("DELETE FROM analyses WHERE provider = :p"), {"p": MOCK})
    for cid in touched:
        left = bind.execute(sa.text("SELECT COUNT(*) FROM analyses WHERE candidate_id = :c"), {"c": cid}).scalar()
        if not left:
            bind.execute(sa.text("UPDATE candidates SET status = 'error', error = :e WHERE id = :c"),
                         {"e": REASON, "c": cid})
    # Сводка ИИ по пулу вакансии, составленная мок-моделью.
    for vid, summary in bind.execute(sa.text("SELECT id, ai_summary FROM vacancies WHERE ai_summary IS NOT NULL")).all():
        data = json.loads(summary) if isinstance(summary, str) else (summary or {})
        if data.get("provider") == MOCK:
            bind.execute(sa.text("UPDATE vacancies SET ai_summary = NULL WHERE id = :v"), {"v": vid})


def downgrade() -> None:
    # Удалённые оценки мок-модели не восстанавливаются: их можно получить заново в демо-режиме (HRA_AI_DEMO).
    pass
