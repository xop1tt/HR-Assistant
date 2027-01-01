"""«Не могу войти». На сервере: ссылка на почту, заявка владельцу и одноразовая ссылка для нового пароля.
В программе на этом компьютере: новый пароль после подтверждения в Windows Hello."""
import hmac
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request, Response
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
from .auth import (
    RecoveryOut,
    UserOut,
    _check_password,
    _local_owner,
    _new_recovery_code,
    _policy,
    _start_session,
    user_out,
)
from .deps import Ctx, admin_ctx, get_db
from .second_factor import enabled, require_code, turn_off

router = APIRouter(prefix="/api")

BAD_LINK = "Ссылка не найдена, уже использована или истекла. Запросите новую."
BAD_HELLO = "Время на смену пароля вышло. Подтвердите себя в Windows Hello ещё раз."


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
    found = recovery.find_link(db, token)
    # Разрешение Windows Hello живёт только в программе на компьютере, остальные ссылки — только на сервере.
    local = get_settings().local_mode
    if found is None or (found[0].kind == "hello") != local:
        raise HTTPException(404, BAD_HELLO if local else BAD_LINK)
    return found


def _set_password(db: Session, user: User, password: str) -> None:
    """Новый пароль вместо забытого. Прежние входы, ссылки и заявка больше не действуют."""
    user.password_hash = hash_password(password)
    user.password_changed_at = datetime.now(UTC)
    user.must_change_password = False
    recovery.cancel(db, user)
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    set_org(db, user.organization_id)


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
    _server_mode()
    link, user = _active(db, body.token)
    _check_password(body.new_password, _policy(db, user.organization_id))
    checked = False if link.reset_second_step else require_code(db, user, body.code)
    if not recovery.spend_link(db, link):
        db.rollback()
        raise HTTPException(404, BAD_LINK)
    dropped = link.reset_second_step and enabled(user)
    if dropped:
        turn_off(user)
    _set_password(db, user, body.new_password)
    audit(db, user.organization_id, user.id, "auth.password_reset", "user", user.id, by=link.kind, second_step_off=dropped)
    _start_session(db, response, user, request, second_step=checked)
    db.commit()
    background.add_task(recovery.notify_changed, user.email, i18n.current())
    return user_out(db, user)


# ---------- Windows Hello: программа на этом компьютере ----------

class HelloOut(BaseModel):
    token: str


@router.post("/auth/local/hello", response_model=HelloOut, include_in_schema=False)  # nosemgrep: hra-endpoint-without-auth
def hello_passed(db: Annotated[Session, Depends(get_db)], x_local_token: Annotated[str | None, Header()] = None):
    """Программа подтвердила хозяина компьютера в Windows Hello и просит разрешение задать новый пароль.
    Зовёт её сама программа: токен запуска странице не передаётся. Любая другая программа этого же пользователя
    Windows могла бы его узнать, но ей и так доступны файлы с данными, так что защиты это не убавляет."""
    s = get_settings()
    if not s.local_mode or not s.local_token or not x_local_token \
            or not hmac.compare_digest(x_local_token.encode(), s.local_token.encode()):
        raise HTTPException(404, "Not Found")
    user = _local_owner(db)
    if user.recovery_hash is None:
        raise HTTPException(409, "Учётная запись ещё не настроена")
    token, _ = recovery.create_link(db, user, "hello")
    set_org(db, user.organization_id)
    audit(db, user.organization_id, user.id, "auth.hello", "user", user.id)
    db.commit()
    return HelloOut(token=token)


class LocalResetIn(ResetIn):
    # Телефон и резервные коды потеряны: выключить второй шаг. Только по прямой просьбе человека.
    drop_second_step: bool = False


@router.post("/auth/local/reset", response_model=RecoveryOut)  # nosemgrep: hra-endpoint-without-auth
def local_reset(body: LocalResetIn, request: Request, response: Response, db: Annotated[Session, Depends(get_db)]):
    """Новый пароль после Windows Hello, новый код восстановления и сразу вход."""
    if not get_settings().local_mode:
        raise HTTPException(404, "Not Found")
    link, user = _active(db, body.token)
    _check_password(body.new_password, _policy(db, user.organization_id))
    checked = False if body.drop_second_step else require_code(db, user, body.code)
    if not recovery.spend_link(db, link):
        db.rollback()
        raise HTTPException(404, BAD_HELLO)
    dropped = body.drop_second_step and enabled(user)
    if dropped:
        turn_off(user)
    _set_password(db, user, body.new_password)
    code = _new_recovery_code(user)  # прежний потерян: выдаём новый
    audit(db, user.organization_id, user.id, "auth.password_reset", "user", user.id, by=link.kind, second_step_off=dropped)
    _start_session(db, response, user, request, second_step=checked)
    db.commit()
    return RecoveryOut(recovery_code=code, user=user_out(db, user))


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
