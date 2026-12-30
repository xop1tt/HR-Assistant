"""Проверка доступности провайдеров ИИ организаций.

Воркер раз в несколько минут опрашивает каждого провайдера лёгким запросом (список моделей, без токенов).
Лежащий провайдер маршрутизатор ставит последним: если настроен резерв, анализы сразу идут туда,
а не ждут таймаута. Статус виден в настройках ИИ.
"""
import logging
import time
from datetime import UTC, datetime

from sqlalchemy import select

from ..ai.base import ProviderError
from ..db import SessionLocal, open_session
from ..models import AIProvider, Organization
from . import ai_settings

log = logging.getLogger(__name__)

INTERVAL = 300.0  # секунд между проверками
_schedule = {"next": 0.0}


def check_provider(p: AIProvider) -> tuple[str, str]:
    """(status, error): ok — отвечает; down — недоступен или ключ не принят."""
    try:
        ai_settings.provider_for(p, "").ping()
    except ProviderError as exc:
        if exc.kind == "rate_limit":
            return "ok", ""  # отвечает, просто занят
        return "down", ai_settings.provider_error_text(exc)
    return "ok", ""


def check_all() -> int:
    with SessionLocal() as db:
        orgs = list(db.scalars(select(Organization.id)))
    checked = 0
    for org_id in orgs:
        db = open_session(org_id)
        try:
            for p in db.scalars(select(AIProvider).where(AIProvider.organization_id == org_id)):
                p.status, p.status_error = check_provider(p)
                p.checked_at = datetime.now(UTC)
                checked += 1
            db.commit()
        except Exception:
            log.exception("health check failed for org %s", org_id)
            db.rollback()
        finally:
            db.close()
    return checked


def maybe_check() -> None:
    """Вызывается из цикла воркера; сама решает, пора ли."""
    if time.monotonic() < _schedule["next"]:
        return
    _schedule["next"] = time.monotonic() + INTERVAL
    n = check_all()
    if n:
        log.info("AI providers checked: %s", n)
