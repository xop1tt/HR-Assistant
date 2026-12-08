from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timezone

from fastapi import Depends, HTTPException, Request
from sqlalchemy.orm import Session

from ..db import SessionLocal, close_session, set_org
from ..models import AuthSession, User
from ..security import token_hash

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
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def current_session(request: Request, db: Session = Depends(get_db)) -> AuthSession:
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, "Требуется вход")
    sess = db.get(AuthSession, token_hash(token))
    if sess is None or _aware(sess.expires_at) < datetime.now(timezone.utc) or not sess.user.is_active:
        raise HTTPException(401, "Сессия истекла, войдите снова")
    return sess


def ctx(request: Request, db: Session = Depends(get_db), sess: AuthSession = Depends(current_session)) -> Ctx:
    user = sess.user
    if user.must_change_password and request.url.path != "/api/auth/password":
        raise HTTPException(403, "Смените временный пароль")
    set_org(db, user.organization_id)
    return Ctx(db=db, user=user)


def admin_ctx(c: Ctx = Depends(ctx)) -> Ctx:
    if c.user.role != "admin":
        raise HTTPException(403, "Нужны права администратора")
    return c


def csrf_guard(request: Request) -> None:
    """Защита от CSRF для запросов, меняющих данные: браузер не пошлёт этот заголовок
    с чужого сайта без CORS-разрешения. Плюс cookie SameSite=Strict."""
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and request.headers.get("x-requested-with") != "hra":
        raise HTTPException(403, "Запрос отклонён (нет заголовка X-Requested-With)")
