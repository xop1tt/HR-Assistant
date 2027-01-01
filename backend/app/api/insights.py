"""Сводки для интерфейса «Досье»: «Сегодня», очередь обработки, версии анализа и история кандидата."""
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import func, select

from ..i18n import tr
from ..models import AuditEvent, Candidate, Job, User, Vacancy
from ..services import analysis as analysis_service
from .deps import Ctx, ctx
from .routes import _candidate, _vacancy

router = APIRouter(prefix="/api")


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=UTC)


# ---------- «Сегодня» ----------

class TodayVacancy(BaseModel):
    id: str
    title: str
    total: int
    new_24h: int
    awaiting_decision: int
    in_progress: int
    errors: int
    stale: int


class TodayOut(BaseModel):
    vacancies: list[TodayVacancy]
    decided_by_me_24h: int
    # Только владельцу: сколько сотрудников просят вернуть доступ.
    access_requests: int = 0


@router.get("/today", response_model=TodayOut)
def today(c: Annotated[Ctx, Depends(ctx)]):
    since = datetime.now(UTC) - timedelta(hours=24)
    out = []
    for v in c.db.scalars(select(Vacancy).where(Vacancy.organization_id == c.org).order_by(Vacancy.created_at.desc())):
        req_hash = analysis_service.requirements_hash(v.requirements)
        cands = v.candidates
        out.append(TodayVacancy(
            id=v.id, title=v.title, total=len(cands),
            new_24h=sum(1 for x in cands if _aware(x.created_at) >= since),
            awaiting_decision=sum(1 for x in cands if x.status == "done" and not x.decision),
            in_progress=sum(1 for x in cands if x.status in ("uploaded", "processing")),
            errors=sum(1 for x in cands if x.status == "error"),
            stale=sum(1 for x in cands if x.latest_analysis and x.latest_analysis.requirements_hash != req_hash),
        ))
    mine = c.db.scalars(select(Candidate).where(Candidate.organization_id == c.org, Candidate.decided_by == c.user.id)).all()
    asking = c.db.scalar(select(func.count()).select_from(User).where(
        User.organization_id == c.org, User.access_requested_at.is_not(None))) if c.user.role == "admin" else 0
    return TodayOut(vacancies=out, access_requests=asking or 0,
                    decided_by_me_24h=sum(1 for x in mine if x.decided_at and _aware(x.decided_at) >= since))


# ---------- Очередь обработки ----------

class QueueItem(BaseModel):
    candidate_id: str
    display_name: str
    file_name: str
    # queued — ждёт в очереди; running — модель разбирает; retry — ждёт повторной попытки; failed — ошибка
    stage: str
    position: int | None = None
    attempts: int = 0
    max_attempts: int = 0
    created_at: datetime
    message: str = ""


@router.get("/vacancies/{vacancy_id}/queue", response_model=list[QueueItem])
def vacancy_queue(vacancy_id: str, c: Annotated[Ctx, Depends(ctx)]):
    v = _vacancy(c.db, c.org, vacancy_id)
    pending = {x.id: x for x in v.candidates if x.status != "done"}
    if not pending:
        return []
    # Очередь без RLS: берём только задачи своей организации и раскладываем по кандидатам в Python,
    # чтобы не зависеть от JSON-операторов конкретной СУБД.
    jobs = c.db.scalars(select(Job).where(Job.organization_id == c.org, Job.kind == "analyze_candidate")
                        .order_by(Job.created_at)).all()
    waiting = [j for j in jobs if j.status == "queued"]
    latest: dict[str, Job] = {}
    for j in jobs:
        cid = (j.payload or {}).get("candidate_id")
        if cid in pending:
            latest[cid] = j
    items = []
    for cid, cand in pending.items():
        job = latest.get(cid)
        if cand.status == "error" or (job and job.status == "failed"):
            stage, msg = "failed", cand.error or "Анализ не удался."
        elif job and job.status == "queued" and job.attempts > 0:
            # Кандидат остаётся «processing», пока задача ждёт повтора после сбоя.
            stage, msg = "retry", f"Повторная попытка {job.attempts + 1} из {job.max_attempts}: модель была недоступна."
        elif (job and job.status == "running") or (not job and cand.status == "processing"):
            stage, msg = "running", "Модель разбирает резюме."
        else:
            stage, msg = "queued", "Ждёт свободного обработчика."
        items.append(QueueItem(
            candidate_id=cid, display_name=cand.display_name, file_name=cand.file_name, stage=stage,
            position=waiting.index(job) + 1 if job in waiting else None,
            attempts=job.attempts if job else 0, max_attempts=job.max_attempts if job else 0,
            created_at=cand.created_at, message=msg,
        ))
    order = {"running": 0, "retry": 1, "queued": 2, "failed": 3}
    return sorted(items, key=lambda x: (order[x.stage], x.position or 0, x.created_at))


# ---------- Версии анализа ----------

class StatusChange(BaseModel):
    requirement_id: str
    text: str
    before: str | None
    after: str | None


class AnalysisVersion(BaseModel):
    id: str
    created_at: datetime
    score: int
    recommendation: str
    provider: str
    model: str
    prompt_version: str
    fallback: bool = False
    # Анализ сделан по текущей формулировке требований.
    current_requirements: bool
    score_delta: int | None = None
    changes: list[StatusChange] = []


@router.get("/candidates/{candidate_id}/analyses", response_model=list[AnalysisVersion])
def analysis_versions(candidate_id: str, c: Annotated[Ctx, Depends(ctx)]):
    cand = _candidate(c.db, c.org, candidate_id)
    reqs = {r.id: r.text for r in cand.vacancy.requirements}
    req_hash = analysis_service.requirements_hash(cand.vacancy.requirements)
    out, prev = [], None
    for a in cand.analyses:  # по возрастанию времени
        now = {x["requirement_id"]: x.get("status") for x in a.result.get("requirements", [])}
        changes: list[StatusChange] = []
        if prev is not None:
            before = {x["requirement_id"]: x.get("status") for x in prev.result.get("requirements", [])}
            changes = [StatusChange(requirement_id=rid, text=reqs[rid], before=before.get(rid), after=now.get(rid))
                       for rid in dict.fromkeys([*before, *now]) if before.get(rid) != now.get(rid) and rid in reqs]
        out.append(AnalysisVersion(
            id=a.id, created_at=a.created_at, score=a.score, recommendation=a.recommendation,
            provider=a.provider, model=a.model, prompt_version=a.prompt_version,
            fallback=bool((a.result.get("meta") or {}).get("fallback")),
            current_requirements=a.requirements_hash == req_hash,
            score_delta=a.score - prev.score if prev is not None else None, changes=changes,
        ))
        prev = a
    return list(reversed(out))


# ---------- История действий по кандидату ----------

class HistoryEvent(BaseModel):
    at: datetime
    action: str
    user: str
    details: dict = {}


@router.get("/candidates/{candidate_id}/history", response_model=list[HistoryEvent])
def candidate_history(candidate_id: str, c: Annotated[Ctx, Depends(ctx)]):
    cand = _candidate(c.db, c.org, candidate_id)
    names = {u.id: u.name or u.email for u in c.db.scalars(select(User).where(User.organization_id == c.org))}
    rows = c.db.scalars(select(AuditEvent).where(AuditEvent.organization_id == c.org,
                                                 AuditEvent.object_type == "candidate",
                                                 AuditEvent.object_id == cand.id)).all()
    events = [HistoryEvent(at=r.created_at, action=r.action, user=names.get(r.user_id or "", tr("система")),
                           details=r.details or {}) for r in rows]
    events.append(HistoryEvent(at=cand.created_at, action="candidate.upload", user="", details={"file": cand.file_name}))
    events.extend(HistoryEvent(at=a.created_at, action="analysis.done", user=tr("ИИ"),
                               details={"score": a.score, "recommendation": a.recommendation, "model": a.model})
                  for a in cand.analyses)
    return sorted(events, key=lambda e: _aware(e.at), reverse=True)
