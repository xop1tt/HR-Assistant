import hmac
import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, cast

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import CursorResult, delete, func, select, update
from sqlalchemy.orm import Session

from ..audit import audit
from ..config import get_settings
from ..db import set_org
from ..i18n import tr
from ..mail import available as mail_available
from ..models import AuthSession, Invite, Organization, User
from ..security import (
    hash_password,
    login_limiter,
    new_token,
    normalize_domain,
    password_problem,
    password_rules,
    security_policy,
    signup_policy,
    token_hash,
    verify_password,
)
from ..services.recovery import cancel as cancel_recovery
from .deps import COOKIE, Ctx, admin_ctx, ctx, current_session, get_db
from .second_factor import enabled as two_factor_on
from .second_factor import ensure_checked, require_code, turn_off

router = APIRouter(prefix="/api")


class UserOut(BaseModel):
    id: str
    email: str
    name: str
    role: str
    is_active: bool
    must_change_password: bool
    organization_id: str
    organization_name: str = ""
    # Локальный режим настольной программы: один пользователь, без сотрудников.
    local_mode: bool = False
    # Требования к паролю по политике организации, чтобы показать их рядом с полем.
    password_rules: str = ""
    # Пароль нужно сменить, потому что вышел его срок (а не потому, что он временный).
    password_expired: bool = False
    # Только в списке сотрудников для администратора: сколько открытых сеансов входа.
    active_sessions: int | None = None
    # Сотрудник зарегистрировался сам и ждёт одобрения администратора.
    signup_pending: bool = False
    # Режим «на этом компьютере»: учётная запись ещё не настроена, интерфейс показывает мастер первого запуска.
    setup_required: bool = False
    # Номер версии своего фото (0 — фото нет): меняется при каждой загрузке.
    avatar_version: int = 0
    # Включён ли двухфакторный вход: после пароля нужен код из приложения.
    two_factor: bool = False
    # Только в списке сотрудников: человек не может войти и просит владельца вернуть доступ.
    access_requested_at: datetime | None = None
    access_lost_second_step: bool = False


class LoginIn(BaseModel):
    # На сервере это email, на этом компьютере — логин, поэтому без проверки формата адреса.
    email: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=1, max_length=256)
    # Только на этом компьютере: не спрашивать пароль при следующих запусках программы (30 дней).
    remember: bool = False
    # Второй шаг: код из приложения или резервный. Без него, если второй шаг включён, ответ — 428.
    code: str = Field(default="", max_length=32)


class LocalSetupIn(BaseModel):
    login: str = Field(min_length=1, max_length=64)
    name: str = Field(default="", max_length=255)
    password: str = Field(min_length=1, max_length=256)


class RecoverIn(BaseModel):
    login: str = Field(min_length=1, max_length=64)
    recovery_code: str = Field(min_length=1, max_length=64)
    new_password: str = Field(min_length=1, max_length=256)
    # Код восстановления заменяет пароль, но не второй шаг: если он включён, нужен и код из приложения.
    code: str = Field(default="", max_length=32)


class PasswordOnlyIn(BaseModel):
    password: str = Field(min_length=1, max_length=256)


class RecoveryOut(BaseModel):
    # Код показывается один раз: в базе хранится только его хэш.
    recovery_code: str
    user: "UserOut"


class ProfileIn(BaseModel):
    name: str | None = Field(default=None, max_length=255)
    # Только на этом компьютере: новый логин (нужен текущий пароль).
    login: str | None = Field(default=None, max_length=64)
    current_password: str = Field(default="", max_length=256)


class RegisterIn(BaseModel):
    organization: str = Field(min_length=1, max_length=255)
    name: str = Field(default="", max_length=255)
    email: EmailStr
    password: str = Field(min_length=1, max_length=256)
    # Код первого запуска (HRA_SETUP_TOKEN), если он задан на сервере.
    setup_token: str = Field(default="", max_length=256)


class JoinIn(BaseModel):
    name: str = Field(default="", max_length=255)
    email: EmailStr
    password: str = Field(min_length=1, max_length=256)


class JoinOut(BaseModel):
    # pending: заявка принята и ждёт администратора; иначе сотрудник уже вошёл.
    pending: bool
    organization_name: str
    user: UserOut | None = None


class PasswordIn(BaseModel):
    current_password: str = Field(max_length=256)
    new_password: str = Field(max_length=256)


class UserCreateIn(BaseModel):
    email: EmailStr
    name: str = Field(default="", max_length=255)
    role: str = Field(default="recruiter", pattern="^(admin|recruiter)$")
    temporary_password: str = Field(max_length=256)


class UserPatchIn(BaseModel):
    name: str | None = Field(default=None, max_length=255)
    role: str | None = Field(default=None, pattern="^(admin|recruiter)$")
    is_active: bool | None = None


def _policy(db: Session, org_id: str) -> dict:
    org = db.get(Organization, org_id)
    return security_policy(org.security if org else None)


def user_out(db: Session, u: User, sessions: int | None = None) -> UserOut:
    org = db.get(Organization, u.organization_id)
    policy = security_policy(org.security if org else None)
    expired = bool(u.must_change_password and policy["password_max_age_days"] and datetime.now(UTC)
                   - _aware(u.password_changed_at or u.created_at) > timedelta(days=policy["password_max_age_days"]))
    return UserOut(id=u.id, email=u.email, name=u.name, role=u.role, is_active=u.is_active,
                   must_change_password=u.must_change_password, organization_id=u.organization_id,
                   organization_name=org.name if org else "", local_mode=get_settings().local_mode,
                   password_rules=password_rules(policy), password_expired=expired, active_sessions=sessions,
                   signup_pending=u.signup_pending,
                   setup_required=get_settings().local_mode and u.recovery_hash is None,
                   avatar_version=int((u.prefs or {}).get("avatar_version", 0) or 0),
                   two_factor=two_factor_on(u), access_requested_at=u.access_requested_at,
                   access_lost_second_step=u.access_lost_second_step)


def _cookie_secure(request: Request | None) -> bool:
    """Флаг Secure для cookie сеанса.

    Если браузер открыл сервер по обычному http (это видно по заголовку Origin запроса входа),
    cookie с Secure он молча не сохранит: Safari (WebKit) не делает
    исключения даже для localhost. Тогда вход «проходит», но следующий же запрос возвращает на
    экран входа. Поэтому по http cookie выдаётся без Secure, а по https — как задано в
    HRA_COOKIE_SECURE. Пароль в этом случае и так уходил по http: администратор видит
    предупреждение в «Поддержке».
    """
    if not get_settings().cookie_secure:
        return False
    origin = (request.headers.get("origin") or "") if request is not None else ""
    return not origin.lower().startswith("http://")


# На этом компьютере «запомнить меня» держит вход 30 дней; без него вход живёт до закрытия программы.
REMEMBER_DAYS = 30


def _start_session(db: Session, response: Response, user: User, request: Request | None = None,
                   remember: bool = False, second_step: bool = False) -> None:
    """Единственное место, где появляется сеанс. second_step: код второго шага проверен (require_code).
    Новый способ войти, в котором про второй шаг забыли, упрётся в отказ, а не обойдёт его."""
    s = get_settings()
    token, digest = new_token()
    now = datetime.now(UTC)
    ttl = timedelta(hours=s.session_ttl_hours)
    max_age: int | None = s.session_ttl_hours * 3600
    if s.local_mode:
        # Cookie без срока программа забывает при выходе: при следующем запуске она спросит пароль.
        ttl, max_age = (timedelta(days=REMEMBER_DAYS), REMEMBER_DAYS * 86400) if remember else (ttl, None)
    db.add(AuthSession(id=digest, user_id=user.id, organization_id=user.organization_id, last_seen_at=now,
                       expires_at=now + ttl))
    db.flush()
    ensure_checked(db, user, second_step)
    response.set_cookie(COOKIE, token, max_age=max_age, httponly=True,
                        secure=_cookie_secure(request), samesite="strict", path="/api")


LOCAL_EMAIL = "owner@local"


def _local_owner(db: Session) -> User:
    """Единственный пользователь локального режима; создаётся при первом запуске.
    До настройки у него служебный адрес, после — свой логин и код восстановления."""
    user = db.scalar(select(User).where(User.email == LOCAL_EMAIL))
    if user is None:
        user = db.scalar(select(User).where(User.role == "admin", User.recovery_hash.is_not(None))
                         .order_by(User.created_at))
    if user is not None:
        return user
    org = Organization(name=tr("Мой компьютер"))
    db.add(org)
    db.flush()
    # Пароль не нужен: вход только по токену программы. Случайный хэш, чтобы им нельзя было войти.
    user = User(organization_id=org.id, email=LOCAL_EMAIL, name=tr("Владелец"),
                password_hash=hash_password(new_token()[0]), role="admin")
    db.add(user)
    db.flush()
    set_org(db, org.id)
    audit(db, org.id, user.id, "organization.create", "organization", org.id, local=True)
    return user


def _local_only() -> None:
    if get_settings().local_mode:
        raise HTTPException(403, "На этом компьютере регистрация и сотрудники не нужны")


def _server_only() -> None:
    """Обратное к _local_only: адрес нужен только программе на этом компьютере."""
    if not get_settings().local_mode:
        raise HTTPException(404, "Not Found")


LOGIN_RE = re.compile(r"^[\w.@-]{3,64}$")
LOGIN_RULES = "Логин: от 3 до 64 символов — буквы, цифры, точка, дефис, подчёркивание или @"


def _norm_login(value: str) -> str:
    name = value.strip().lower()
    if not LOGIN_RE.fullmatch(name):
        raise HTTPException(422, LOGIN_RULES)
    return name


def _check_login_free(db: Session, new_login: str, user_id: str) -> None:
    other = db.scalar(select(User).where(func.lower(User.email) == new_login))
    if other is not None and other.id != user_id:
        raise HTTPException(409, "Такой логин уже занят")


# Код восстановления: 20 знаков без похожих (0/O, 1/I/L), группами по 5. Около 100 бит случайности.
_RC_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"


def _rc_norm(code: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", code.upper())


def _new_recovery_code(user: User) -> str:
    raw = "".join(secrets.choice(_RC_ALPHABET) for _ in range(20))
    user.recovery_hash = hash_password(raw)
    return "-".join(raw[i:i + 5] for i in range(0, 20, 5))


def _check_own_password(c: "Ctx", password: str, wrong: str = "Текущий пароль указан неверно") -> None:
    """Проверить пароль самого пользователя с ограничением попыток (как при смене пароля)."""
    s = get_settings()
    key = [f"pwd:{c.user.id}"]
    if login_limiter.blocked(key, s.login_max_attempts, s.login_window_seconds):
        raise HTTPException(429, "Слишком много неверных попыток. Подождите 15 минут.")
    if not verify_password(c.user.password_hash, password):
        login_limiter.fail(key)
        raise HTTPException(400, wrong)
    login_limiter.reset(key)


def _check_password(password: str, policy: dict | None = None) -> None:
    problem = password_problem(password, policy)
    if problem:
        raise HTTPException(422, problem)


def _join_targets(db: Session) -> list[tuple[Organization, dict]]:
    """Организации, где включена самостоятельная регистрация сотрудников."""
    out = []
    for org in db.scalars(select(Organization)):
        policy = signup_policy(org.security)
        if policy["signup_mode"] != "off":
            out.append((org, policy))
    return out


def _join_org(db: Session, email: str) -> tuple[Organization, dict] | None:
    """Куда попадёт сотрудник с этим адресом. Домен почты должен быть в списке организации.
    Пустой список доменов допустим, только если организация на сервере одна: иначе по адресу
    нельзя понять, в какую компанию человек просится."""
    domain = normalize_domain(email.rsplit("@", 1)[-1])
    if not domain:
        return None
    targets = _join_targets(db)
    matched = [t for t in targets if domain in t[1]["signup_domains"]]
    if len(matched) == 1:
        return matched[0]
    if not matched and len(targets) == 1 and not targets[0][1]["signup_domains"] \
            and db.scalar(select(func.count()).select_from(Organization)) == 1:
        return targets[0]
    return None


def _first_run(db: Session) -> bool:
    """На сервере ещё нет ни одного пользователя: идёт первый запуск."""
    return db.scalar(select(func.count()).select_from(User)) == 0


@router.get("/auth/config")  # nosemgrep: hra-endpoint-without-auth
def auth_config(db: Annotated[Session, Depends(get_db)]):
    s = get_settings()
    has_orgs = not _first_run(db)
    return {"signup_allowed": not s.local_mode and (s.allow_signup or not has_orgs), "first_run": not has_orgs,
            "local_mode": s.local_mode, "join_allowed": not s.local_mode and has_orgs and bool(_join_targets(db)),
            "mail_reset": not s.local_mode and mail_available(),
            "setup_token_required": not s.local_mode and not has_orgs and bool(s.setup_token)}


JOIN_CLOSED = ("Для этого адреса самостоятельная регистрация не включена. "
               "Попросите администратора прислать приглашение или проверьте адрес рабочей почты.")


@router.post("/auth/join", response_model=JoinOut, status_code=201)  # nosemgrep: hra-endpoint-without-auth
def join(body: JoinIn, request: Request, response: Response, db: Annotated[Session, Depends(get_db)]):
    """Сотрудник регистрируется сам в организации своей компании (по домену рабочей почты).
    Роль всегда «рекрутер»; при режиме «с одобрением» войти можно после одобрения администратора."""
    _local_only()
    s = get_settings()
    ip_key = f"join:{request.client.host if request.client else '-'}"
    # Из одного офиса в первый день могут регистрироваться многие, поэтому лимит мягче, чем у входа.
    if login_limiter.blocked([ip_key], s.login_max_attempts * 4, s.login_window_seconds):
        raise HTTPException(429, "Слишком много заявок с этого адреса. Подождите 15 минут.")
    login_limiter.fail([ip_key])
    email = body.email.lower()
    target = _join_org(db, email)
    if target is None:
        raise HTTPException(403, JOIN_CLOSED)
    org, policy = target
    _check_password(body.password, security_policy(org.security))
    if db.scalar(select(User).where(func.lower(User.email) == email)):
        raise HTTPException(409, "Пользователь с таким email уже есть. Войдите или восстановите доступ у администратора.")
    pending = policy["signup_mode"] == "approval"
    user = User(organization_id=org.id, email=email, name=body.name.strip(), role="recruiter",
                password_hash=hash_password(body.password), signup_pending=pending)
    db.add(user)
    db.flush()
    set_org(db, org.id)
    audit(db, org.id, user.id, "auth.signup", "user", user.id, mode=policy["signup_mode"])
    if not pending:
        _start_session(db, response, user, request)
    db.commit()
    return JoinOut(pending=pending, organization_name=org.name, user=None if pending else user_out(db, user))


@router.get("/auth/local", include_in_schema=False)  # nosemgrep: hra-endpoint-without-auth
def local_login(token: str, db: Annotated[Session, Depends(get_db)]):
    """Вход настольной программы в свой локальный движок. Токен знает только программа,
    он меняется при каждом запуске; в серверном режиме адрес не работает."""
    s = get_settings()
    if not s.local_mode or not s.local_token or not hmac.compare_digest(token.encode(), s.local_token.encode()):
        raise HTTPException(404, "Not Found")
    user = _local_owner(db)
    response = RedirectResponse("/", status_code=303)
    # Пока учётная запись не настроена, программа входит сама и показывает мастер первого запуска.
    # Потом вход только по логину и паролю: токен запуска знает любая программа этого пользователя Windows.
    if user.recovery_hash is None:
        _start_session(db, response, user)
    db.commit()
    return response


@router.post("/auth/register", response_model=UserOut, status_code=201)  # nosemgrep: hra-endpoint-without-auth
def register(body: RegisterIn, request: Request, response: Response, db: Annotated[Session, Depends(get_db)]):
    _local_only()
    s = get_settings()
    first = _first_run(db)
    if not (first or s.allow_signup):
        raise HTTPException(403, "Регистрация закрыта. Попросите администратора добавить вас.")
    if first and s.setup_token:
        ip_key = f"setup:{request.client.host if request.client else '-'}"
        if login_limiter.blocked([ip_key], s.login_max_attempts, s.login_window_seconds):
            raise HTTPException(429, "Слишком много попыток. Подождите 15 минут.")
        if not hmac.compare_digest(body.setup_token.strip().encode(), s.setup_token.encode()):
            login_limiter.fail([ip_key])
            raise HTTPException(403, "Неверный код первого запуска. Его задаёт администратор сервера (HRA_SETUP_TOKEN).")
    _check_password(body.password)
    email = body.email.lower()
    if db.scalar(select(User).where(func.lower(User.email) == email)):
        raise HTTPException(409, "Пользователь с таким email уже есть")
    org = Organization(name=body.organization.strip())
    db.add(org)
    db.flush()
    user = User(organization_id=org.id, email=email, name=body.name.strip(),
                password_hash=hash_password(body.password), role="admin")
    db.add(user)
    db.flush()
    set_org(db, org.id)
    audit(db, org.id, user.id, "organization.create", "organization", org.id)
    _start_session(db, response, user, request)
    db.commit()
    return user_out(db, user)


@router.post("/auth/login", response_model=UserOut)  # nosemgrep: hra-endpoint-without-auth
def login(body: LoginIn, request: Request, response: Response, db: Annotated[Session, Depends(get_db)]):
    s = get_settings()
    email = body.email.strip().lower()
    ip_key = f"ip:{request.client.host if request.client else '-'}"
    keys = [f"email:{email}", ip_key]
    # С одного IP может входить целый офис, поэтому лимит по IP в 10 раз мягче.
    if (login_limiter.blocked(keys[:1], s.login_max_attempts, s.login_window_seconds)
            or login_limiter.blocked([ip_key], s.login_max_attempts * 10, s.login_window_seconds)):
        raise HTTPException(429, "Слишком много попыток входа. Подождите 15 минут.")
    user = db.scalar(select(User).where(func.lower(User.email) == email))
    ok = verify_password(user.password_hash if user else None, body.password)
    if not ok or user is None or not user.is_active:
        login_limiter.fail(keys)
        raise HTTPException(401, "Неверный логин или пароль" if s.local_mode else "Неверный email или пароль")
    login_limiter.reset(keys[:1])
    if user.signup_pending:
        # Пароль верный, так что сообщить о заявке можно, не раскрывая чужих адресов.
        raise HTTPException(403, "Заявка на доступ ждёт одобрения администратора вашей компании")
    checked = require_code(db, user, body.code)
    _start_session(db, response, user, request, remember=body.remember, second_step=checked)
    set_org(db, user.organization_id)
    audit(db, user.organization_id, user.id, "auth.login", "user", user.id)
    max_age = _policy(db, user.organization_id)["password_max_age_days"]
    changed = _aware(user.password_changed_at or user.created_at)
    if max_age and not user.must_change_password and datetime.now(UTC) - changed > timedelta(days=max_age):
        # Срок действия пароля вышел: интерфейс сразу попросит сменить его, остальное API закрыто до смены.
        user.must_change_password = True
        audit(db, user.organization_id, user.id, "auth.password_expired", "user", user.id, max_age_days=max_age)
    db.commit()
    return user_out(db, user)


@router.post("/auth/logout", status_code=204)
def logout(response: Response, db: Annotated[Session, Depends(get_db)], sess: Annotated[AuthSession, Depends(current_session)]):
    db.delete(db.get(AuthSession, sess.id))
    db.commit()
    response.delete_cookie(COOKIE, path="/api")
    response.status_code = 204
    return response


@router.post("/auth/logout-all", status_code=204)
def logout_all(response: Response, c: Annotated[Ctx, Depends(ctx)]):
    """Выйти на всех устройствах, включая это: например, если остался открытым чужой компьютер."""
    n = cast(CursorResult, c.db.execute(delete(AuthSession).where(AuthSession.user_id == c.user.id))).rowcount
    audit(c.db, c.org, c.user.id, "auth.logout_all", "user", c.user.id, sessions=n)
    c.db.commit()
    response.delete_cookie(COOKIE, path="/api")
    response.status_code = 204
    return response


@router.get("/auth/me", response_model=UserOut)
def me(c: Annotated[Ctx, Depends(ctx)]):
    return user_out(c.db, c.user)


@router.patch("/auth/me", response_model=UserOut)
def update_me(body: ProfileIn, c: Annotated[Ctx, Depends(ctx)]):
    """Своё имя (везде) и логин (только на этом компьютере; на сервере email меняет администратор)."""
    user = c.db.get_one(User, c.user.id)
    changed: list[str] = []
    if body.name is not None and body.name.strip() != user.name:
        user.name = body.name.strip()
        changed.append("name")
    if body.login is not None:
        if not get_settings().local_mode:
            raise HTTPException(403, "Email учётной записи меняет администратор организации")
        new_login = _norm_login(body.login)
        if new_login != user.email.lower():
            _check_own_password(c, body.current_password, "Чтобы сменить логин, введите текущий пароль")
            _check_login_free(c.db, new_login, user.id)
            user.email = new_login
            changed.append("login")
    if changed:
        audit(c.db, c.org, user.id, "user.profile", "user", user.id, fields=changed)
        c.db.commit()
    return user_out(c.db, user)


@router.post("/auth/local/setup", response_model=RecoveryOut)
def local_setup(body: LocalSetupIn, c: Annotated[Ctx, Depends(ctx)]):
    """Мастер первого запуска: логин, имя и пароль владельца программы на этом компьютере.
    Возвращает код восстановления — единственный раз."""
    _server_only()
    user = c.db.get_one(User, c.user.id)
    if user.recovery_hash is not None:
        raise HTTPException(409, "Учётная запись уже настроена. Изменить её можно в «Настройки → Учётная запись».")
    new_login = _norm_login(body.login)
    _check_login_free(c.db, new_login, user.id)
    _check_password(body.password, _policy(c.db, c.org))
    user.email = new_login
    user.name = body.name.strip()
    user.password_hash = hash_password(body.password)
    user.password_changed_at = datetime.now(UTC)
    user.must_change_password = False
    code = _new_recovery_code(user)
    audit(c.db, c.org, user.id, "auth.local_setup", "user", user.id)
    c.db.commit()
    return RecoveryOut(recovery_code=code, user=user_out(c.db, user))


@router.post("/auth/recover", response_model=RecoveryOut)  # nosemgrep: hra-endpoint-without-auth
def recover(body: RecoverIn, request: Request, response: Response, db: Annotated[Session, Depends(get_db)]):
    """Забытый пароль на этом компьютере: логин + код восстановления → новый пароль и новый код.
    На сервере пароль восстанавливает администратор организации."""
    _server_only()
    s = get_settings()
    user_login = body.login.strip().lower()
    keys = [f"recover:{user_login}", f"recover-ip:{request.client.host if request.client else '-'}"]
    if login_limiter.blocked(keys, s.login_max_attempts, s.login_window_seconds):
        raise HTTPException(429, "Слишком много попыток. Подождите 15 минут.")
    user = db.scalar(select(User).where(func.lower(User.email) == user_login))
    ok = verify_password(user.recovery_hash if user else None, _rc_norm(body.recovery_code))
    if not ok or user is None or not user.is_active:
        login_limiter.fail(keys)
        raise HTTPException(401, "Неверный логин или код восстановления")
    login_limiter.reset(keys)
    _check_password(body.new_password, _policy(db, user.organization_id))
    checked = require_code(db, user, body.code)
    user.password_hash = hash_password(body.new_password)
    user.password_changed_at = datetime.now(UTC)
    user.must_change_password = False
    code = _new_recovery_code(user)  # старый код использован: выдаём новый
    cancel_recovery(db, user)  # и разрешение Windows Hello, если его брали, больше не нужно
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    set_org(db, user.organization_id)
    audit(db, user.organization_id, user.id, "auth.password_recover", "user", user.id)
    _start_session(db, response, user, request, second_step=checked)
    db.commit()
    return RecoveryOut(recovery_code=code, user=user_out(db, user))


@router.post("/auth/recovery-code", response_model=RecoveryOut)
def regenerate_recovery_code(body: PasswordOnlyIn, c: Annotated[Ctx, Depends(ctx)]):
    """Новый код восстановления (старый перестаёт действовать). Нужен текущий пароль."""
    _server_only()
    _check_own_password(c, body.password)
    user = c.db.get_one(User, c.user.id)
    code = _new_recovery_code(user)
    audit(c.db, c.org, user.id, "auth.recovery_code", "user", user.id)
    c.db.commit()
    return RecoveryOut(recovery_code=code, user=user_out(c.db, user))


@router.post("/auth/password", status_code=204)
def change_password(body: PasswordIn, response: Response, c: Annotated[Ctx, Depends(ctx)],
                    sess: Annotated[AuthSession, Depends(current_session)]):
    # Чужая открытая сессия не должна давать подбирать текущий пароль без ограничений.
    _check_own_password(c, body.current_password)
    _check_password(body.new_password, _policy(c.db, c.org))
    if verify_password(c.user.password_hash, body.new_password):
        raise HTTPException(422, "Новый пароль должен отличаться от текущего")
    user = c.db.get_one(User, c.user.id)
    user.password_hash = hash_password(body.new_password)
    user.password_changed_at = datetime.now(UTC)
    user.must_change_password = False
    cancel_recovery(c.db, user)
    # Завершить все остальные сессии пользователя.
    c.db.execute(delete(AuthSession).where(AuthSession.user_id == user.id, AuthSession.id != sess.id))
    audit(c.db, user.organization_id, user.id, "auth.password_change", "user", user.id)
    c.db.commit()
    response.status_code = 204
    return response


@router.get("/users", response_model=list[UserOut])
def list_users(c: Annotated[Ctx, Depends(admin_ctx)]):
    users = c.db.scalars(select(User).where(User.organization_id == c.org).order_by(User.created_at)).all()
    now = datetime.now(UTC)
    counts = dict(c.db.execute(select(AuthSession.user_id, func.count()).where(
        AuthSession.organization_id == c.org, AuthSession.expires_at > now).group_by(AuthSession.user_id)).all())
    return [user_out(c.db, u, counts.get(u.id, 0)) for u in users]


@router.post("/users", response_model=UserOut, status_code=201)
def create_user(body: UserCreateIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    if get_settings().local_mode:
        raise HTTPException(403, "Сотрудники появятся после подключения к серверу")
    _check_password(body.temporary_password, _policy(c.db, c.org))
    email = body.email.lower()
    if c.db.scalar(select(User).where(func.lower(User.email) == email)):
        raise HTTPException(409, "Пользователь с таким email уже есть")
    u = User(organization_id=c.org, email=email, name=body.name.strip(), role=body.role,
             password_hash=hash_password(body.temporary_password), must_change_password=True)
    c.db.add(u)
    c.db.flush()
    audit(c.db, c.org, c.user.id, "user.create", "user", u.id, role=u.role)
    c.db.commit()
    return user_out(c.db, u)


@router.patch("/users/{user_id}", response_model=UserOut)
def update_user(user_id: str, body: UserPatchIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    u = c.db.get(User, user_id)
    if u is None or u.organization_id != c.org:
        raise HTTPException(404, "Пользователь не найден")
    if u.id == c.user.id and (body.role == "recruiter" or body.is_active is False):
        raise HTTPException(400, "Нельзя снять права администратора или отключить самого себя")
    changes = body.model_dump(exclude_none=True)
    for k, v in changes.items():
        setattr(u, k, v)
    if body.is_active is False:
        c.db.execute(delete(AuthSession).where(AuthSession.user_id == u.id))
    audit(c.db, c.org, c.user.id, "user.update", "user", u.id, **changes)
    c.db.commit()
    return user_out(c.db, u)


@router.post("/users/{user_id}/sessions/end", response_model=UserOut)
def end_user_sessions(user_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Завершить все сеансы сотрудника: потерянный ноутбук, увольнение, подозрение на чужой вход.
    Свои сеансы администратор завершает через «Выйти на всех устройствах»."""
    u = c.db.get(User, user_id)
    if u is None or u.organization_id != c.org:
        raise HTTPException(404, "Пользователь не найден")
    if u.id == c.user.id:
        raise HTTPException(400, "Свои сеансы завершите кнопкой «Выйти на всех устройствах»")
    n = cast(CursorResult, c.db.execute(delete(AuthSession).where(AuthSession.user_id == u.id))).rowcount
    audit(c.db, c.org, c.user.id, "user.sessions_end", "user", u.id, sessions=n)
    c.db.commit()
    return user_out(c.db, u, 0)


@router.post("/users/{user_id}/2fa/reset", response_model=UserOut)
def reset_two_factor(user_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Сотрудник потерял и телефон, и резервные коды: выключить ему второй шаг. Пароль остаётся прежним,
    открытые сеансы завершаются."""
    u = c.db.get(User, user_id)
    if u is None or u.organization_id != c.org:
        raise HTTPException(404, "Пользователь не найден")
    if u.id == c.user.id:
        raise HTTPException(400, "Свой двухфакторный вход выключают в «Настройки → Учётная запись»")
    if not two_factor_on(u):
        raise HTTPException(409, "У этого пользователя двухфакторный вход не включён")
    turn_off(u)
    c.db.execute(delete(AuthSession).where(AuthSession.user_id == u.id))
    audit(c.db, c.org, c.user.id, "user.2fa_reset", "user", u.id)
    c.db.commit()
    return user_out(c.db, u, 0)


def _pending_user(c: Ctx, user_id: str) -> User:
    u = c.db.get(User, user_id)
    if u is None or u.organization_id != c.org or not u.signup_pending:
        raise HTTPException(404, "Заявка не найдена")
    return u


@router.post("/users/{user_id}/approve", response_model=UserOut)
def approve_user(user_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Одобрить заявку сотрудника, который зарегистрировался сам: после этого он сможет войти."""
    u = _pending_user(c, user_id)
    u.signup_pending = False
    audit(c.db, c.org, c.user.id, "user.approve", "user", u.id)
    c.db.commit()
    return user_out(c.db, u, 0)


@router.delete("/users/{user_id}/signup", status_code=204)
def reject_user(user_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Отклонить заявку: учётная запись удаляется, адрес можно будет зарегистрировать снова."""
    u = _pending_user(c, user_id)
    audit(c.db, c.org, c.user.id, "user.reject", "user", u.id, email=u.email)
    c.db.execute(delete(AuthSession).where(AuthSession.user_id == u.id))
    c.db.delete(u)
    c.db.commit()
    return Response(status_code=204)


# ---------- Приглашения по ссылке ----------

INVITE_DAYS = 7


class InviteCreateIn(BaseModel):
    role: str = Field(default="recruiter", pattern="^(admin|recruiter)$")
    email: EmailStr | None = None
    days: int = Field(default=INVITE_DAYS, ge=1, le=30)


class InviteOut(BaseModel):
    id: str
    role: str
    email: str
    created_at: datetime
    expires_at: datetime
    # Только в ответе на создание: потом токен не восстановить, в базе лишь его хэш.
    token: str | None = None


class InviteInfo(BaseModel):
    organization_name: str
    role: str
    email: str
    expires_at: datetime
    password_rules: str = ""


class InviteAcceptIn(BaseModel):
    name: str = Field(default="", max_length=255)
    email: EmailStr
    password: str = Field(min_length=1, max_length=256)


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def _invite_out(i: Invite, token: str | None = None) -> InviteOut:
    return InviteOut(id=i.id[:12], role=i.role, email=i.email, created_at=i.created_at, expires_at=i.expires_at, token=token)


def _active_invite(db: Session, token: str) -> Invite:
    i = db.get(Invite, token_hash(token)) if token else None
    if i is None or i.revoked or i.used_at is not None or _aware(i.expires_at) < datetime.now(UTC):
        raise HTTPException(404, "Приглашение не найдено, уже использовано или истекло. Попросите владельца прислать новое.")
    return i


@router.post("/users/invites", response_model=InviteOut, status_code=201)
def create_invite(body: InviteCreateIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    if get_settings().local_mode:
        raise HTTPException(403, "Сотрудники появятся после подключения к серверу")
    email = (body.email or "").lower()
    if email and c.db.scalar(select(User).where(func.lower(User.email) == email)):
        raise HTTPException(409, "Пользователь с таким email уже есть")
    token, digest = new_token()
    i = Invite(id=digest, organization_id=c.org, role=body.role, email=email, created_by=c.user.id,
               expires_at=datetime.now(UTC) + timedelta(days=body.days), used_by="")
    c.db.add(i)
    audit(c.db, c.org, c.user.id, "user.invite", "invite", digest[:12], role=body.role, email=email, days=body.days)
    c.db.commit()
    return _invite_out(i, token)


@router.get("/users/invites", response_model=list[InviteOut])
def list_invites(c: Annotated[Ctx, Depends(admin_ctx)]):
    now = datetime.now(UTC)
    rows = c.db.scalars(select(Invite).where(Invite.organization_id == c.org, Invite.used_at.is_(None),
                                             Invite.revoked.is_(False)).order_by(Invite.created_at.desc()))
    return [_invite_out(i) for i in rows if _aware(i.expires_at) >= now]


@router.delete("/users/invites/{invite_id}", status_code=204)
def revoke_invite(invite_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    """invite_id — первые 12 знаков хэша, как в списке."""
    if len(invite_id) != 12 or not invite_id.isalnum():
        raise HTTPException(404, "Приглашение не найдено")
    i = c.db.scalar(select(Invite).where(Invite.organization_id == c.org, Invite.id.startswith(invite_id)))
    if i is None:
        raise HTTPException(404, "Приглашение не найдено")
    i.revoked = True
    audit(c.db, c.org, c.user.id, "user.invite_revoke", "invite", invite_id)
    c.db.commit()
    return Response(status_code=204)


class InviteTokenIn(BaseModel):
    token: str = Field(min_length=1, max_length=256)


class InviteAcceptBodyIn(InviteAcceptIn):
    token: str = Field(min_length=1, max_length=256)


# Токен приглашения в теле запроса, а не в адресе: адреса запросов попадают в журналы Caddy и uvicorn,
# и любой, кто читает журналы сервера, мог бы принять чужое приглашение. Адреса с токеном в пути
# (ниже) оставлены для совместимости со старым интерфейсом.
@router.post("/auth/invite-info", response_model=InviteInfo)  # nosemgrep: hra-endpoint-without-auth
def invite_info_body(body: InviteTokenIn, db: Annotated[Session, Depends(get_db)]):
    return invite_info(body.token, db)


@router.post("/auth/invite-accept", response_model=UserOut, status_code=201)  # nosemgrep: hra-endpoint-without-auth
def accept_invite_body(body: InviteAcceptBodyIn, request: Request, response: Response, db: Annotated[Session, Depends(get_db)]):
    return accept_invite(body.token, InviteAcceptIn(name=body.name, email=body.email, password=body.password),
                         request, response, db)


@router.get("/auth/invite/{token}", response_model=InviteInfo)  # nosemgrep: hra-endpoint-without-auth
def invite_info(token: str, db: Annotated[Session, Depends(get_db)]):
    _local_only()
    i = _active_invite(db, token)
    org = db.get(Organization, i.organization_id)
    return InviteInfo(organization_name=org.name if org else "", role=i.role, email=i.email, expires_at=i.expires_at,
                      password_rules=password_rules(org.security if org else None))


@router.post("/auth/invite/{token}", response_model=UserOut, status_code=201)  # nosemgrep: hra-endpoint-without-auth
def accept_invite(token: str, body: InviteAcceptIn, request: Request, response: Response,
                  db: Annotated[Session, Depends(get_db)]):
    _local_only()
    i = _active_invite(db, token)
    email = body.email.lower()
    if i.email and email != i.email:
        raise HTTPException(403, "Приглашение выписано на другой email")
    _check_password(body.password, _policy(db, i.organization_id))
    if db.scalar(select(User).where(func.lower(User.email) == email)):
        raise HTTPException(409, "Пользователь с таким email уже есть: войдите под ним")
    user = User(organization_id=i.organization_id, email=email, name=body.name.strip(), role=i.role,
                password_hash=hash_password(body.password))
    db.add(user)
    db.flush()
    # Атомарно «занять» приглашение: два одновременных запроса с одной ссылкой не создадут двух сотрудников.
    claimed = db.execute(update(Invite).where(Invite.id == i.id, Invite.used_at.is_(None), Invite.revoked.is_(False))
                         .values(used_at=datetime.now(UTC), used_by=user.id))
    if cast(CursorResult, claimed).rowcount != 1:
        db.rollback()
        raise HTTPException(404, "Приглашение не найдено, уже использовано или истекло. Попросите владельца прислать новое.")
    set_org(db, i.organization_id)
    audit(db, i.organization_id, user.id, "user.invite_accept", "user", user.id, role=i.role)
    _start_session(db, response, user, request)
    db.commit()
    return user_out(db, user)
