"""Проверки для балансировщика, Docker и мониторинга. Без входа и без данных организаций."""
import logging

from fastapi import APIRouter, Response
from sqlalchemy import text

from ..db import SessionLocal
from ..storage import get_storage

router = APIRouter(prefix="/api")
log = logging.getLogger(__name__)


@router.get("/health")  # nosemgrep: hra-endpoint-without-auth — проверка балансировщика, без данных
def health():
    """Процесс жив. Не трогает БД, чтобы перезапуск базы не перезапускал API."""
    return {"status": "ok"}


@router.get("/ready")  # nosemgrep: hra-endpoint-without-auth — проверка балансировщика, без данных
def ready(response: Response):
    """Готов принимать запросы: доступны база (с применёнными миграциями) и хранилище файлов."""
    checks: dict[str, str] = {}
    db = SessionLocal()
    try:
        db.execute(text("select 1 from alembic_version"))
        checks["database"] = "ok"
    except Exception:
        log.exception("readiness: database")
        checks["database"] = "error"
    finally:
        db.close()
    try:
        get_storage().check()
        checks["storage"] = "ok"
    except Exception:
        log.exception("readiness: storage")
        checks["storage"] = "error"
    ok = all(v == "ok" for v in checks.values())
    if not ok:
        response.status_code = 503
    # Подробности ошибок только в логах: ответ виден без входа.
    return {"status": "ok" if ok else "error", "checks": checks}
