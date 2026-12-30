"""Мониторинг: метрики для Prometheus и состояние системы для владельца.

/api/metrics — текстовый формат Prometheus, включается переменной HRA_METRICS_TOKEN
(запрос с заголовком Authorization: Bearer <токен>). Только агрегаты без персональных данных:
очередь задач, число организаций, счётчики маршрутизатора ИИ этого процесса, статусы провайдеров.
/api/admin/system — то же для своей организации, доступно владельцу.
"""
import hmac
import time
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import PlainTextResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..ai import router as ai_router
from ..config import get_settings
from ..models import AIProvider, AIUsage, Candidate, Job, Organization
from ..version import current_version
from .deps import Ctx, admin_ctx, get_db

router = APIRouter(prefix="/api")
STARTED = time.time()


def _aware(d: datetime | None) -> datetime | None:
    return d if d is None or d.tzinfo else d.replace(tzinfo=UTC)


def _queue(db: Session, org: str | None = None) -> dict:
    q = select(Job.status, func.count()).group_by(Job.status)
    oldest = select(func.min(Job.created_at)).where(Job.status == "queued")
    failed = select(func.count()).select_from(Job).where(
        Job.status == "failed", Job.created_at >= datetime.now(UTC) - timedelta(hours=24))
    if org:
        q = q.where(Job.organization_id == org)
        oldest = oldest.where(Job.organization_id == org)
        failed = failed.where(Job.organization_id == org)
    counts = dict(db.execute(q).all())
    first = _aware(db.scalar(oldest))
    return {"queued": counts.get("queued", 0), "running": counts.get("running", 0),
            "failed_24h": db.scalar(failed) or 0,
            "oldest_queued_seconds": int((datetime.now(UTC) - first).total_seconds()) if first else 0}


def _esc(v: str) -> str:
    return v.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")


@router.get("/metrics", include_in_schema=False)  # nosemgrep: hra-endpoint-without-auth — свой токен метрик (HRA_METRICS_TOKEN)
def prometheus(db: Annotated[Session, Depends(get_db)], authorization: Annotated[str, Header()] = ""):
    token = get_settings().metrics_token
    if not token:
        raise HTTPException(404, "Not Found")
    # Сравниваем байты: compare_digest над строкой с не-ASCII символами бросает TypeError (был бы 500 без входа).
    if not hmac.compare_digest(authorization.encode(), f"Bearer {token}".encode()):
        raise HTTPException(401, "Нужен токен метрик")
    q = _queue(db)
    lines = [
        "# HELP hra_up Сервер отвечает.", "# TYPE hra_up gauge", "hra_up 1",
        f'hra_info{{version="{_esc(current_version())}"}} 1',
        "# TYPE hra_uptime_seconds gauge", f"hra_uptime_seconds {int(time.time() - STARTED)}",
        "# TYPE hra_organizations gauge", f"hra_organizations {db.scalar(select(func.count()).select_from(Organization)) or 0}",
        "# HELP hra_jobs Задачи в очереди по состоянию.", "# TYPE hra_jobs gauge",
        f'hra_jobs{{status="queued"}} {q["queued"]}', f'hra_jobs{{status="running"}} {q["running"]}',
        "# TYPE hra_jobs_failed_24h gauge", f"hra_jobs_failed_24h {q['failed_24h']}",
        "# HELP hra_queue_oldest_seconds Сколько ждёт самая старая задача.", "# TYPE hra_queue_oldest_seconds gauge",
        f"hra_queue_oldest_seconds {q['oldest_queued_seconds']}",
        "# HELP hra_ai_events_total События маршрутизатора ИИ в этом процессе.", "# TYPE hra_ai_events_total counter",
    ]
    for (provider, event), n in sorted(ai_router.STATS.items()):
        lines.append(f'hra_ai_events_total{{provider="{_esc(provider)}",event="{_esc(event)}"}} {n}')
    return PlainTextResponse("\n".join(lines) + "\n", media_type="text/plain; version=0.0.4")


@router.get("/admin/system")
def system_status(c: Annotated[Ctx, Depends(admin_ctx)]):
    """Состояние для владельца: очередь, ошибки анализа и расход за сутки, провайдеры ИИ."""
    since = datetime.now(UTC) - timedelta(hours=24)
    cand = dict(c.db.execute(select(Candidate.status, func.count()).where(Candidate.organization_id == c.org)
                             .group_by(Candidate.status)).all())
    calls, tin, tout, cost = c.db.execute(
        select(func.count(), func.coalesce(func.sum(AIUsage.tokens_in), 0), func.coalesce(func.sum(AIUsage.tokens_out), 0),
               func.coalesce(func.sum(AIUsage.cost), 0)).where(AIUsage.organization_id == c.org, AIUsage.created_at >= since)).one()
    providers = [{"name": p.name, "status": p.status or "unknown", "error": p.status_error or "", "checked_at": p.checked_at}
                 for p in c.db.scalars(select(AIProvider).where(AIProvider.organization_id == c.org).order_by(AIProvider.created_at))]
    # Счётчики маршрутизатора общие для процесса: на сервере с несколькими организациями в них есть
    # и чужие провайдеры. Показываем только свои и провайдеров из конфига сервера.
    from ..services import analysis as analysis_service

    visible = {p["name"] for p in providers}
    visible |= {r["provider"] for r in analysis_service.get_router().describe().values()}
    stats: dict[str, dict[str, int]] = {}
    for (provider, event), n in ai_router.STATS.items():
        if provider in visible:
            stats.setdefault(provider, {})[event] = n
    s = get_settings()
    return {
        "version": current_version(), "uptime_seconds": int(time.time() - STARTED),
        "mode": "local" if s.local_mode else "server", "jobs_mode": s.jobs_mode,
        "database": "postgresql" if s.database_url.startswith("postgresql") else "sqlite",
        "queue": _queue(c.db, c.org),
        "candidates": {"processing": cand.get("processing", 0) + cand.get("uploaded", 0), "error": cand.get("error", 0),
                       "done": cand.get("done", 0)},
        "ai_24h": {"calls": calls, "tokens_in": int(tin), "tokens_out": int(tout), "cost": float(cost)},
        "providers": providers, "router": stats, "metrics_enabled": bool(s.metrics_token),
    }
