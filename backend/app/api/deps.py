from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import Depends, HTTPException, Request
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import SessionLocal, close_session, set_org
from ..models import AuthSession, Organization, User
from ..security import security_policy, token_hash

COOKIE = "hra_session"


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        close_session(db)


@dataclass
class Ctx:
    db: Session
    user: User

    @property
    def org(self) -> str:
        return self.user.organization_id


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def current_session(request: Request, db: Annotated[Session, Depends(get_db)]) -> AuthSession:
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, "Требуется вход")
    sess = db.get(AuthSession, token_hash(token))
    now = datetime.now(UTC)
    if sess is None or _aware(sess.expires_at) < now or not sess.user.is_active:
        raise HTTPException(401, "Сессия истекла, войдите снова")
    _track_activity(request, db, sess, now)
    request.state.signed_in = True  # подробности сбоя (app/main.py) видит только вошедший
    return sess


# Как часто записывать время активности: чаще раза в минуту базе писать незачем.
SEEN_STEP = timedelta(seconds=60)


def _client_idle(request: Request) -> timedelta:
    """Сколько секунд человек ничего не делал в интерфейсе (заголовок ставит сам интерфейс).

    Фоновые обновления экрана идут без участия человека и не должны продлевать сессию.
    Нет заголовка (API, старый интерфейс) — считаем, что человек активен сейчас."""
    raw = request.headers.get("x-hra-idle", "")
    try:
        sec = int(raw)
    except ValueError:
        return timedelta(0)
    return timedelta(seconds=min(max(sec, 0), 86400))


def _track_activity(request: Request, db: Session, sess: AuthSession, now: datetime) -> None:
    """Выход при бездействии по политике организации и учёт последнего действия."""
    if get_settings().local_mode:
        return  # настольная программа: один человек на своём компьютере, вход без пароля
    org = db.get(Organization, sess.organization_id)
    idle = security_policy(org.security if org else None)["idle_minutes"]
    seen = _aware(sess.last_seen_at or sess.created_at)
    if idle and now - seen > timedelta(minutes=idle):
        db.delete(sess)
        db.commit()
        raise HTTPException(401, "Сессия завершена из-за бездействия, войдите снова")
    active = now - _client_idle(request)
    if active - seen >= SEEN_STEP:
        sess.last_seen_at = active
        db.commit()


def ctx(request: Request, db: Annotated[Session, Depends(get_db)], sess: Annotated[AuthSession, Depends(current_session)]) -> Ctx:
    user = sess.user
    if user.must_change_password and request.url.path != "/api/auth/password":
        raise HTTPException(403, "Смените временный пароль")
    set_org(db, user.organization_id)
    return Ctx(db=db, user=user)


def admin_ctx(c: Annotated[Ctx, Depends(ctx)]) -> Ctx:
    if c.user.role != "admin":
        raise HTTPException(403, "Нужны права администратора")
    return c


def csrf_guard(request: Request) -> None:
    """Защита от CSRF для запросов, меняющих данные: браузер не пошлёт этот заголовок
    с чужого сайта без CORS-разрешения. Плюс cookie SameSite=Strict."""
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and request.headers.get("x-requested-with") != "hra":
        raise HTTPException(403, "Запрос отклонён (нет заголовка X-Requested-With)")
