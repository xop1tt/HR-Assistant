"""«Не могу войти» на сервере: ссылка на почту, заявка владельцу и одноразовая ссылка для нового пароля."""
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete
from sqlalchemy.orm import Session

from .. import i18n, mail
from ..audit import audit
from ..config import get_settings
from ..db import set_org
from ..models import AuthSession, ResetLink, User
from ..security import hash_password, login_limiter, password_rules
from ..services import recovery
from .auth import UserOut, _check_password, _policy, _start_session, user_out
from .deps import Ctx, admin_ctx, get_db
from .second_factor import enabled, require_code, turn_off

router = APIRouter(prefix="/api")

BAD_LINK = "Ссылка не найдена, уже использована или истекла. Запросите новую."


def _server_mode() -> None:
    if get_settings().local_mode:
        raise HTTPException(404, "Not Found")


class ForgotIn(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    way: Literal["email", "owner"]
    # Телефон с кодами и резервные коды тоже потеряны. Только для заявки владельцу.
    lost_second_step: bool = False


@router.post("/auth/forgot", status_code=202)  # nosemgrep: hra-endpoint-without-auth
def forgot(body: ForgotIn, request: Request, background: BackgroundTasks):
    """Ответ всегда одинаковый: есть ли такой сотрудник, по нему не узнать."""
    _server_mode()
    if body.way == "email" and not mail.available():
        raise HTTPException(409, "Почта на сервере не настроена. Отправьте заявку владельцу.")
    s = get_settings()
    key = [f"forgot-ip:{request.client.host if request.client else '-'}"]
    if login_limiter.blocked(key, s.login_max_attempts * 4, s.login_window_seconds):
        raise HTTPException(429, "Слишком много запросов с этого адреса. Подождите 15 минут.")
    login_limiter.fail(key)
    background.add_task(recovery.handle, body.email.strip().lower(), body.way, body.lost_second_step, i18n.current())
    return {"ok": True}


class ResetTokenIn(BaseModel):
    token: str = Field(min_length=1, max_length=256)


class ResetInfo(BaseModel):
    # Логин тоже мог забыться: ссылка показывает, к какой учётной записи она относится.
    email: str
    organization_name: str
    password_rules: str
    # Кроме нового пароля понадобится код из приложения или резервный.
    second_step: bool


class ResetIn(ResetTokenIn):
    new_password: str = Field(min_length=1, max_length=256)
    code: str = Field(default="", max_length=32)


def _active(db: Session, token: str) -> tuple[ResetLink, User]:
    _server_mode()
    found = recovery.find_link(db, token)
    if found is None:
        raise HTTPException(404, BAD_LINK)
    return found


@router.post("/auth/reset-info", response_model=ResetInfo)  # nosemgrep: hra-endpoint-without-auth
def reset_info(body: ResetTokenIn, db: Annotated[Session, Depends(get_db)]):
    link, user = _active(db, body.token)
    return ResetInfo(email=user.email, organization_name=recovery.organization_name(db, user),
                     password_rules=password_rules(_policy(db, user.organization_id)),
                     second_step=enabled(user) and not link.reset_second_step)


@router.post("/auth/reset", response_model=UserOut)  # nosemgrep: hra-endpoint-without-auth
def reset(body: ResetIn, request: Request, response: Response, background: BackgroundTasks,
          db: Annotated[Session, Depends(get_db)]):
    """Новый пароль по ссылке и сразу вход. Остальные сеансы завершаются."""
    link, user = _active(db, body.token)
    _check_password(body.new_password, _policy(db, user.organization_id))
    checked = False if link.reset_second_step else require_code(db, user, body.code)
    if not recovery.spend_link(db, link):
        db.rollback()
        raise HTTPException(404, BAD_LINK)
    dropped = link.reset_second_step and enabled(user)
    if dropped:
        turn_off(user)
    user.password_hash = hash_password(body.new_password)
    user.password_changed_at = datetime.now(UTC)
    user.must_change_password = False
    recovery.cancel(db, user)
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    set_org(db, user.organization_id)
    audit(db, user.organization_id, user.id, "auth.password_reset", "user", user.id, by=link.kind, second_step_off=dropped)
    _start_session(db, response, user, request, second_step=checked)
    db.commit()
    background.add_task(recovery.notify_changed, user.email, i18n.current())
    return user_out(db, user)


# ---------- Владелец ----------

class ResetLinkIn(BaseModel):
    reset_second_step: bool = False


class ResetLinkOut(BaseModel):
    # Токен показывается один раз: в базе только его хэш.
    token: str
    expires_at: datetime


def _staff(c: Ctx, user_id: str) -> User:
    u = c.db.get(User, user_id)
    if u is None or u.organization_id != c.org:
        raise HTTPException(404, "Пользователь не найден")
    return u


@router.post("/users/{user_id}/reset-link", response_model=ResetLinkOut, status_code=201)
def issue_link(user_id: str, body: ResetLinkIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Одноразовая ссылка для нового пароля. Владелец передаёт её лично, сам пароль он не узнаёт."""
    _server_mode()
    u = _staff(c, user_id)
    if u.id == c.user.id:
        raise HTTPException(400, "Свой пароль меняют в «Настройки → Учётная запись»")
    if not recovery.can_recover(u):
        raise HTTPException(409, "Сначала включите этого пользователя")
    token, expires = recovery.create_link(c.db, u, "owner", body.reset_second_step)
    u.access_requested_at, u.access_lost_second_step = None, False
    audit(c.db, c.org, c.user.id, "user.reset_link", "user", u.id, reset_second_step=body.reset_second_step)
    c.db.commit()
    return ResetLinkOut(token=token, expires_at=expires)


@router.delete("/users/{user_id}/access-request", status_code=204)
def decline_request(user_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Отклонить заявку: пароль и учётная запись не меняются."""
    u = _staff(c, user_id)
    if u.access_requested_at is None:
        raise HTTPException(404, "Заявка не найдена")
    u.access_requested_at, u.access_lost_second_step = None, False
    audit(c.db, c.org, c.user.id, "user.access_decline", "user", u.id)
    c.db.commit()
    return Response(status_code=204)
