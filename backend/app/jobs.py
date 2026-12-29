"""Фоновые задачи через таблицу jobs.

Режим inline (разработка, тесты): задача выполняется в процессе API сразу после ответа.
Режим queue (прод): задачи забирает воркер `python -m app.worker`; в PostgreSQL —
через SELECT … FOR UPDATE SKIP LOCKED, поэтому воркеров может быть несколько.
"""
import logging
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from . import crashes, i18n
from .config import get_settings
from .db import SessionLocal, close_session, is_postgres
from .models import Job

log = logging.getLogger(__name__)
STALE_AFTER = timedelta(minutes=10)


class Handler:
    def __init__(self, run: Callable[[str, dict], None], on_failure: Callable[[str, dict, str], None] | None = None):
        self.run = run
        self.on_failure = on_failure


HANDLERS: dict[str, Handler] = {}


def register(kind: str, run, on_failure=None) -> None:
    HANDLERS[kind] = Handler(run, on_failure)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def enqueue(db: Session, org_id: str, kind: str, payload: dict, max_attempts: int = 3) -> Job:
    if i18n.current() != "ru":  # отчёт ИИ пишется на языке того, кто поставил задачу
        payload = {**payload, "lang": i18n.current()}
    job = Job(organization_id=org_id, kind=kind, payload=payload, max_attempts=max_attempts)
    db.add(job)
    return job


def dispatch(background, jobs: list[Job]) -> None:
    """Вызывать после commit. В режиме inline ставит выполнение в BackgroundTasks."""
    if get_settings().jobs_mode == "inline":
        for job in jobs:
            background.add_task(run_inline, job.id)


def _execute(job: Job) -> str | None:
    handler = HANDLERS.get(job.kind)
    if handler is None:
        return f"неизвестный тип задачи {job.kind}"
    try:
        with i18n.use(job.payload.get("lang")):
            handler.run(job.organization_id, job.payload)
        return None
    except Exception as exc:  # задача не должна ронять воркер
        log.exception("job %s failed", job.id)
        crashes.save("job", exc)
        return f"{exc.__class__.__name__}: {exc}"


def _finish(db: Session, job: Job, error: str | None, retry_delay: bool) -> None:
    job.attempts += 1
    job.locked_at = None
    if error is None:
        job.status, job.error = "done", ""
    elif job.attempts < job.max_attempts:
        job.status, job.error = "queued", error
        job.run_after = _now() + (timedelta(seconds=30 * 2 ** (job.attempts - 1)) if retry_delay else timedelta(0))
    else:
        job.status, job.error = "failed", error
        handler = HANDLERS.get(job.kind)
        if handler and handler.on_failure:
            try:
                handler.on_failure(job.organization_id, job.payload, error)
            except Exception as exc:
                log.exception("on_failure for job %s failed", job.id)
                crashes.save("job", exc)
    db.commit()


def run_inline(job_id: str) -> None:
    db = SessionLocal()
    try:
        while True:
            job = db.get(Job, job_id)
            if job is None or job.status not in ("queued", "running"):
                return
            job.status, job.locked_at = "running", _now()
            db.commit()
            _finish(db, job, _execute(job), retry_delay=False)
            if job.status != "queued":
                return
    finally:
        close_session(db)


def claim_next(db: Session) -> Job | None:
    now = _now()
    # Вернуть в очередь задачи, зависшие у упавшего воркера.
    db.execute(update(Job).where(Job.status == "running", Job.locked_at < now - STALE_AFTER)
               .values(status="queued", locked_at=None))
    q = (select(Job).where(Job.status == "queued", or_(Job.run_after <= now, Job.run_after.is_(None)))
         .order_by(Job.created_at).limit(1))
    if is_postgres(db):
        q = q.with_for_update(skip_locked=True)
    job = db.scalars(q).first()
    if job is None:
        db.commit()
        return None
    job.status, job.locked_at = "running", now
    db.commit()
    return job


def run_once() -> bool:
    """Выполнить одну задачу из очереди. True, если задача была."""
    db = SessionLocal()
    try:
        job = claim_next(db)
        if job is None:
            return False
        _finish(db, job, _execute(job), retry_delay=True)
        return True
    finally:
        close_session(db)
