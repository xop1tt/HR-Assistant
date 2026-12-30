"""Аналитика найма: воронка, согласие рекрутера с ИИ, время до решения, причины отказов, расход на ИИ.

Считается по кандидатам, загруженным за выбранный период. Расход на ИИ и сроки хранения видит
только владелец: это сведения об организации, а не о работе рекрутера.
"""
import statistics
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select

from ..i18n import tr
from ..models import AIUsage, AuditEvent, Candidate, Organization, User, Vacancy
from ..services import ai_settings
from .deps import Ctx, _aware, ctx

router = APIRouter(prefix="/api")

RECS = ("good", "mid", "bad")
DECISIONS = ("invite", "reserve", "reject")
# Какое решение рекрутера считается согласием с рекомендацией ИИ.
AGREES = {("good", "invite"), ("mid", "reserve"), ("bad", "reject")}
PERIODS = {7, 30, 90, 365, 0}


def _median_hours(cands) -> float | None:
    hours = [(_aware(x.decided_at) - _aware(x.created_at)).total_seconds() / 3600 for x in cands if x.decided_at]
    return round(statistics.median(hours), 1) if hours else None


def _agreement(cands) -> tuple[int, float | None]:
    pairs = [(x.latest_analysis.recommendation, x.decision) for x in cands if x.decision and x.latest_analysis]
    return len(pairs), (round(sum(1 for p in pairs if p in AGREES) / len(pairs), 3) if pairs else None)


def _funnel(cands) -> dict:
    return {
        "uploaded": len(cands),
        "analyzed": sum(1 for x in cands if x.latest_analysis),
        "decided": sum(1 for x in cands if x.decision),
        "invited": sum(1 for x in cands if x.decision == "invite"),
    }


def _matrix(cands) -> dict[str, dict[str, int]]:
    """Матрица «рекомендация ИИ × решение рекрутера»."""
    matrix = {r: dict.fromkeys(DECISIONS, 0) for r in RECS}
    for x in cands:
        a = x.latest_analysis
        if x.decision in DECISIONS and a and a.recommendation in RECS:
            matrix[a.recommendation][x.decision] += 1
    return matrix


def _recruiters(c: Ctx, cands) -> list[dict]:
    users = {u.id: u.name or u.email for u in c.db.scalars(select(User).where(User.organization_id == c.org))}
    by_user: dict[str, list] = defaultdict(list)
    for x in cands:
        # Рекрутер видит в разбивке только себя, владелец — всех.
        if x.decision and x.decided_by and (c.user.role == "admin" or x.decided_by == c.user.id):
            by_user[x.decided_by].append(x)
    rows: list[dict] = [{"name": users.get(uid, tr("удалённый пользователь")), "decided": len(items),
                         "agreement_rate": _agreement(items)[1], "median_hours": _median_hours(items)}
                        for uid, items in by_user.items()]
    return sorted(rows, key=lambda x: -x["decided"])


def _reject_reasons(c: Ctx, cands) -> dict[str, int]:
    """Причина отказа — из последнего решения по кандидату в журнале."""
    rejected = {x.id for x in cands if x.decision == "reject"}
    if not rejected:
        return {}
    events = c.db.scalars(select(AuditEvent).where(AuditEvent.organization_id == c.org,
                                                   AuditEvent.action == "candidate.decision")
                          .order_by(AuditEvent.created_at))
    reasons = {e.object_id: (e.details or {}).get("reason") or "none" for e in events if e.object_id in rejected}
    return dict(Counter(reasons.get(cid, "none") for cid in rejected))


def _by_vacancy(vacancies: dict[str, Vacancy], cands) -> list[dict]:
    groups: dict[str, list] = defaultdict(list)
    for x in cands:
        groups[x.vacancy_id].append(x)
    rows: list[dict] = [{"id": vid, "title": vacancies[vid].title, **_funnel(items),
                         "agreement_rate": _agreement(items)[1], "median_hours": _median_hours(items)}
                        for vid, items in groups.items()]
    return sorted(rows, key=lambda x: -x["uploaded"])


def _retention(c: Ctx, now: datetime) -> dict:
    org = c.db.get_one(Organization, c.org)
    due = None
    if org.retention_days:
        cutoff = now - timedelta(days=org.retention_days) + timedelta(days=7)
        due = len(c.db.scalars(select(Candidate.id).where(Candidate.organization_id == c.org,
                                                          Candidate.created_at < cutoff)).all())
    return {"days": org.retention_days, "due_7d": due}


@router.get("/reports/analytics")
def analytics(c: Annotated[Ctx, Depends(ctx)], days: int = 30, vacancy_id: str | None = None):
    if days not in PERIODS:
        raise HTTPException(422, "Период: 7, 30, 90, 365 дней или 0 — за всё время")
    now = datetime.now(UTC)
    since = now - timedelta(days=days) if days else None
    vacancies = {v.id: v for v in c.db.scalars(select(Vacancy).where(Vacancy.organization_id == c.org))}
    if vacancy_id and vacancy_id not in vacancies:
        raise HTTPException(404, "Вакансия не найдена")
    q = select(Candidate).where(Candidate.organization_id == c.org)
    if vacancy_id:
        q = q.where(Candidate.vacancy_id == vacancy_id)
    if since:
        q = q.where(Candidate.created_at >= since)
    cands = c.db.scalars(q).all()
    decided, rate = _agreement(cands)
    owner = c.user.role == "admin"
    return {
        "days": days,
        "funnel": _funnel(cands),
        "agreement": {"decided": decided, "rate": rate, "matrix": _matrix(cands)},
        "median_hours_to_decision": _median_hours(cands),
        "recruiters": _recruiters(c, cands),
        "reject_reasons": _reject_reasons(c, cands),
        "vacancies": [] if vacancy_id else _by_vacancy(vacancies, cands),
        "spend": _spend(c, since, cands, vacancy_id) if owner else None,
        "retention": _retention(c, now) if owner else None,
    }


def _spend(c: Ctx, since, cands, vacancy_id: str | None) -> dict:
    """Расход на ИИ: по месяцам за полгода и по моделям за период. По вакансии — только её кандидаты."""
    six = ai_settings.month_start() - timedelta(days=150)
    start = min(since, six) if since else None
    q = select(AIUsage).where(AIUsage.organization_id == c.org)
    if start:
        q = q.where(AIUsage.created_at >= start.replace(day=1, hour=0, minute=0, second=0, microsecond=0))
    rows = c.db.scalars(q).all()
    if vacancy_id:
        ids = {x.id for x in cands}
        rows = [r for r in rows if r.candidate_id in ids]
    months: dict[str, float] = defaultdict(float)
    for r in rows:
        months[_aware(r.created_at).strftime("%Y-%m")] += r.cost
    # Последние шесть месяцев подряд, включая пустые, чтобы на графике не было дыр.
    m, keys = ai_settings.month_start(), []
    for _ in range(6):
        keys.append(m.strftime("%Y-%m"))
        m = (m - timedelta(days=1)).replace(day=1)
    in_period = [r for r in rows if not since or _aware(r.created_at) >= since]
    by_model: dict[str, dict] = defaultdict(lambda: {"calls": 0, "tokens": 0, "cost": 0.0})
    for r in in_period:
        d = by_model[f"{r.provider} · {r.model}"]
        d["calls"] += 1
        d["tokens"] += r.tokens_in + r.tokens_out
        d["cost"] += r.cost
    total = sum(r.cost for r in in_period)
    analyzed = sum(1 for x in cands if x.latest_analysis)
    return {
        "total": round(total, 2),
        "per_candidate": round(total / analyzed, 2) if analyzed else None,
        "by_month": [{"month": k, "cost": round(months.get(k, 0.0), 2)} for k in reversed(keys)],
        "by_model": sorted(({"model": k, **v, "cost": round(v["cost"], 2)} for k, v in by_model.items()),
                           key=lambda x: -x["cost"]),
    }
