"""Сроки хранения резюме и удаление по истечении срока (152-ФЗ, ст. 5 ч. 7)."""
import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from ..audit import audit
from ..db import SessionLocal, open_session
from ..models import Candidate, Organization
from ..storage import get_storage

log = logging.getLogger(__name__)


def delete_file(key: str) -> None:
    """Удалить файл резюме. Сбой хранилища остаётся в журнале и не отменяет то, что уже сделано в базе."""
    try:
        get_storage().delete(key)
    except Exception:
        log.exception("не удалось удалить файл %s", key)


def delete_candidate_data(db, cand: Candidate, user_id: str | None, reason: str) -> None:
    """Удалить кандидата вместе с файлом, текстами и анализами; в журнале остаётся только факт удаления."""
    delete_file(cand.storage_key)
    audit(db, cand.organization_id, user_id, "candidate.delete", "candidate", cand.id, reason=reason)
    db.delete(cand)


def purge_expired(now: datetime | None = None) -> int:
    now = now or datetime.now(UTC)
    with SessionLocal() as db:
        orgs = [(o.id, o.retention_days) for o in db.scalars(select(Organization))]
    total = 0
    for org_id, days in orgs:
        if not days:
            continue
        db = open_session(org_id)
        try:
            cutoff = now - timedelta(days=days)
            expired = db.scalars(select(Candidate).where(Candidate.organization_id == org_id,
                                                         Candidate.created_at < cutoff)).all()
            for cand in expired:
                delete_candidate_data(db, cand, None, f"истёк срок хранения {days} дн.")
            db.commit()
            total += len(expired)
        finally:
            db.close()
    if total:
        log.info("удалено резюме с истёкшим сроком хранения: %s", total)
    return total


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    print(purge_expired())
