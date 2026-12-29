"""Настройки организации, журнал действий и отчёты (только администратор)."""
import csv
import io
import statistics
from collections import Counter, defaultdict
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select

from ..audit import audit
from ..config import get_settings
from ..i18n import tr
from ..models import Analysis, AuditEvent, Candidate, Organization, User
from ..security import (
    SECURITY_LIMITS,
    SECURITY_ZERO_OFF,
    SIGNUP_DOMAINS_MAX,
    SIGNUP_MODES,
    normalize_domain,
    security_policy,
    signup_policy,
)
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
def get_org(c: Annotated[Ctx, Depends(ctx)]):
    o = c.db.get_one(Organization, c.org)
    return OrgOut(id=o.id, name=o.name, retention_days=o.retention_days)


@router.patch("/organization", response_model=OrgOut)
def update_org(body: OrgPatch, c: Annotated[Ctx, Depends(admin_ctx)]):
    o = c.db.get_one(Organization, c.org)
    changes = body.model_dump(exclude_none=True)
    for k, v in changes.items():
        setattr(o, k, v)
    audit(c.db, c.org, c.user.id, "organization.update", "organization", o.id, **changes)
    c.db.commit()
    return OrgOut(id=o.id, name=o.name, retention_days=o.retention_days)


class SecurityPolicy(BaseModel):
    idle_minutes: int
    password_min_length: int
    password_classes: int
    password_max_age_days: int
    # Самостоятельная регистрация сотрудников: off | approval | open и домены рабочей почты.
    signup_mode: str = "off"
    signup_domains: list[str] = []
    # Только для чтения: верхняя граница сессии из настроек сервера (HRA_SESSION_TTL_HOURS).
    session_hours: int = 0
    local_mode: bool = False


class SecurityPatch(BaseModel):
    idle_minutes: int | None = None
    password_min_length: int | None = None
    password_classes: int | None = None
    password_max_age_days: int | None = None
    signup_mode: str | None = None
    signup_domains: list[str] | None = None

    @model_validator(mode="after")
    def _ranges(self):
        if self.signup_mode is not None and self.signup_mode not in SIGNUP_MODES:
            raise ValueError("signup_mode: off, approval или open")
        if self.signup_domains is not None:
            if len(self.signup_domains) > SIGNUP_DOMAINS_MAX:
                raise ValueError(f"Не больше {SIGNUP_DOMAINS_MAX} доменов")
            clean = []
            for d in self.signup_domains:
                n = normalize_domain(d)
                if n is None:
                    raise ValueError(f"Неверный домен: {d[:80]}")
                if n not in clean:
                    clean.append(n)
            self.signup_domains = clean
        for k, (lo, hi) in SECURITY_LIMITS.items():
            v = getattr(self, k)
            if v is None or (v == 0 and k in SECURITY_ZERO_OFF):
                continue
            if not lo <= v <= hi:
                raise ValueError(f"{k}: от {lo} до {hi}" + (" или 0" if k in SECURITY_ZERO_OFF else ""))
        return self


def _security_out(o: Organization) -> SecurityPolicy:
    s = get_settings()
    return SecurityPolicy(**security_policy(o.security), **signup_policy(o.security),
                          session_hours=s.session_ttl_hours, local_mode=s.local_mode)


@router.get("/organization/security", response_model=SecurityPolicy)
def get_security(c: Annotated[Ctx, Depends(admin_ctx)]):
    return _security_out(c.db.get_one(Organization, c.org))


@router.patch("/organization/security", response_model=SecurityPolicy)
def update_security(body: SecurityPatch, c: Annotated[Ctx, Depends(admin_ctx)]):
    o = c.db.get_one(Organization, c.org)
    changes = body.model_dump(exclude_none=True)
    if get_settings().local_mode and changes.get("signup_mode", "off") != "off":
        raise HTTPException(403, "Регистрация сотрудников появится после подключения к серверу")
    o.security = {**security_policy(o.security), **signup_policy(o.security), **changes}
    audit(c.db, c.org, c.user.id, "organization.security", "organization", o.id, **changes)
    c.db.commit()
    return _security_out(o)


class AuditOut(BaseModel):
    id: str
    created_at: datetime
    user_email: str
    action: str
    object_type: str
    object_id: str
    details: dict


@router.get("/audit", response_model=list[AuditOut])
def list_audit(c: Annotated[Ctx, Depends(admin_ctx)], limit: int = 100, before: datetime | None = None):
    if not 1 <= limit <= 500:
        raise HTTPException(422, "limit от 1 до 500")
    q = select(AuditEvent).where(AuditEvent.organization_id == c.org)
    if before:
        q = q.where(AuditEvent.created_at < before)
    rows = c.db.scalars(q.order_by(AuditEvent.created_at.desc()).limit(limit)).all()
    emails = {u.id: u.email for u in c.db.scalars(select(User).where(User.organization_id == c.org))}
    return [AuditOut(id=r.id, created_at=r.created_at, user_email=emails.get(r.user_id or "", tr("система")),
                     action=r.action, object_type=r.object_type, object_id=r.object_id, details=r.details)
            for r in rows]


# Первый символ, с которого Excel и LibreOffice начинают формулу: такие значения экранируем апострофом.
_FORMULA = ("=", "+", "-", "@", "\t", "\r")
AUDIT_EXPORT_MAX = 100_000


def _cell(v) -> str:
    text = v if isinstance(v, str) else str(v)
    return "'" + text if text.startswith(_FORMULA) else text


@router.get("/audit/export")
def export_audit(c: Annotated[Ctx, Depends(admin_ctx)], date_from: date | None = None, date_to: date | None = None):
    """Журнал действий за период в CSV (UTF-8 с BOM, разделитель «;» — так его открывает Excel в русской локали).
    Даты включительно, по UTC. Сама выгрузка тоже попадает в журнал."""
    if date_from and date_to and date_from > date_to:
        raise HTTPException(422, "Начало периода позже конца")
    q = select(AuditEvent).where(AuditEvent.organization_id == c.org)
    if date_from:
        q = q.where(AuditEvent.created_at >= datetime.combine(date_from, time.min, UTC))
    if date_to:
        q = q.where(AuditEvent.created_at < datetime.combine(date_to + timedelta(days=1), time.min, UTC))
    rows = c.db.scalars(q.order_by(AuditEvent.created_at).limit(AUDIT_EXPORT_MAX + 1)).all()
    if len(rows) > AUDIT_EXPORT_MAX:
        raise HTTPException(422, f"Больше {AUDIT_EXPORT_MAX:,} записей: выберите период короче".replace(",", " "))
    emails = {u.id: u.email for u in c.db.scalars(select(User).where(User.organization_id == c.org))}
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";", lineterminator="\r\n")
    w.writerow([tr(x) for x in ("Время (UTC)", "Пользователь", "Действие", "Объект", "ID объекта", "Подробности")])
    for r in rows:
        when = r.created_at if r.created_at.tzinfo else r.created_at.replace(tzinfo=UTC)
        details = "; ".join(f"{k}={v}" for k, v in sorted((r.details or {}).items()))
        w.writerow([_cell(x) for x in (when.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S"),
                                       emails.get(r.user_id or "", tr("система")), r.action, r.object_type,
                                       r.object_id, details)])
    audit(c.db, c.org, c.user.id, "audit.export", "organization", c.org, rows=len(rows),
          date_from=date_from.isoformat() if date_from else "", date_to=date_to.isoformat() if date_to else "")
    c.db.commit()
    name = f"audit_{date_from or 'start'}_{date_to or datetime.now(UTC).date()}.csv"
    return Response("\ufeff" + buf.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"})


@router.get("/reports/ai-usage")
def ai_usage(c: Annotated[Ctx, Depends(admin_ctx)]):
    """Сколько анализов сделала каждая модель по месяцам: для контроля расходов и отчётности."""
    rows = c.db.execute(select(Analysis.created_at, Analysis.provider, Analysis.model)
                        .where(Analysis.organization_id == c.org)).all()
    counts: Counter = Counter((r.created_at.strftime("%Y-%m"), r.provider, r.model) for r in rows)
    return [{"month": m, "provider": p, "model": mdl, "analyses": n}
            for (m, p, mdl), n in sorted(counts.items(), reverse=True)]


@router.get("/reports/metrics")
def metrics(c: Annotated[Ctx, Depends(ctx)]):
    cands = c.db.scalars(select(Candidate).where(Candidate.organization_id == c.org)).all()
    decided = [(x.latest_analysis.recommendation, x) for x in cands if x.decision and x.latest_analysis]
    agree = sum((rec, x.decision) in AGREES for rec, x in decided)
    hours = [(_aware(x.decided_at) - _aware(x.created_at)).total_seconds() / 3600 for x in cands if x.decided_at]
    by_rec: dict[str, Counter] = defaultdict(Counter)
    for rec, x in decided:
        by_rec[rec][x.decision] += 1
    return {
        "candidates": len(cands),
        "analyzed": sum(1 for x in cands if x.status == "done"),
        "decided": len(decided),
        "decisions": dict(Counter(x.decision for x in cands if x.decision)),
        "agreement_rate": round(agree / len(decided), 3) if decided else None,
        "median_hours_to_decision": round(statistics.median(hours), 1) if hours else None,
        "decisions_by_recommendation": {k: dict(v) for k, v in by_rec.items()},
    }
