"""Настройки организации, журнал действий и отчёты (только администратор)."""
import statistics
from collections import Counter, defaultdict
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select

from ..audit import audit
from ..models import Analysis, AuditEvent, Candidate, Organization, User
from .deps import Ctx, _aware, admin_ctx, ctx

router = APIRouter(prefix="/api")

# Какое решение рекрутера считается согласием с рекомендацией ИИ.
AGREES = {("good", "invite"), ("mid", "reserve"), ("bad", "reject")}


class OrgOut(BaseModel):
    id: str
    name: str
    retention_days: int


class OrgPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    retention_days: int | None = Field(default=None, ge=0, le=3650)


@router.get("/organization", response_model=OrgOut)
def get_org(c: Ctx = Depends(ctx)):
    o = c.db.get(Organization, c.org)
    return OrgOut(id=o.id, name=o.name, retention_days=o.retention_days)


@router.patch("/organization", response_model=OrgOut)
def update_org(body: OrgPatch, c: Ctx = Depends(admin_ctx)):
    o = c.db.get(Organization, c.org)
    changes = body.model_dump(exclude_none=True)
    for k, v in changes.items():
        setattr(o, k, v)
    audit(c.db, c.org, c.user.id, "organization.update", "organization", o.id, **changes)
    c.db.commit()
    return OrgOut(id=o.id, name=o.name, retention_days=o.retention_days)


class AuditOut(BaseModel):
    id: str
    created_at: datetime
    user_email: str
    action: str
    object_type: str
    object_id: str
    details: dict


@router.get("/audit", response_model=list[AuditOut])
def list_audit(limit: int = 100, before: datetime | None = None, c: Ctx = Depends(admin_ctx)):
    if not 1 <= limit <= 500:
        raise HTTPException(422, "limit от 1 до 500")
    q = select(AuditEvent).where(AuditEvent.organization_id == c.org)
    if before:
        q = q.where(AuditEvent.created_at < before)
    rows = c.db.scalars(q.order_by(AuditEvent.created_at.desc()).limit(limit)).all()
    emails = {u.id: u.email for u in c.db.scalars(select(User).where(User.organization_id == c.org))}
    return [AuditOut(id=r.id, created_at=r.created_at, user_email=emails.get(r.user_id or "", "система"),
                     action=r.action, object_type=r.object_type, object_id=r.object_id, details=r.details)
            for r in rows]


@router.get("/reports/ai-usage")
def ai_usage(c: Ctx = Depends(admin_ctx)):
    """Сколько анализов сделала каждая модель по месяцам: для контроля расходов и отчётности."""
    rows = c.db.execute(select(Analysis.created_at, Analysis.provider, Analysis.model)
                        .where(Analysis.organization_id == c.org)).all()
    counts: Counter = Counter((r.created_at.strftime("%Y-%m"), r.provider, r.model) for r in rows)
    return [{"month": m, "provider": p, "model": mdl, "analyses": n}
            for (m, p, mdl), n in sorted(counts.items(), reverse=True)]


@router.get("/reports/metrics")
def metrics(c: Ctx = Depends(ctx)):
    cands = c.db.scalars(select(Candidate).where(Candidate.organization_id == c.org)).all()
    decided = [x for x in cands if x.decision and x.latest_analysis]
    agree = sum(1 for x in decided if (x.latest_analysis.recommendation, x.decision) in AGREES)
    hours = [(_aware(x.decided_at) - _aware(x.created_at)).total_seconds() / 3600 for x in cands if x.decided_at]
    by_rec: dict[str, Counter] = defaultdict(Counter)
    for x in decided:
        by_rec[x.latest_analysis.recommendation][x.decision] += 1
    return {
        "candidates": len(cands),
        "analyzed": sum(1 for x in cands if x.status == "done"),
        "decided": len(decided),
        "decisions": dict(Counter(x.decision for x in cands if x.decision)),
        "agreement_rate": round(agree / len(decided), 3) if decided else None,
        "median_hours_to_decision": round(statistics.median(hours), 1) if hours else None,
        "decisions_by_recommendation": {k: dict(v) for k, v in by_rec.items()},
    }
