"""Двухфакторный вход в «Настройки → Учётная запись»: включить, сменить телефон, выключить, новые резервные коды.

Любое изменение требует текущего пароля, а если второй шаг уже включён — ещё и кода. Поэтому чужой открытый сеанс
не даёт ни снять защиту, ни привязать к учётной записи свой телефон.
"""
from datetime import UTC, datetime
from typing import Annotated, cast

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import CursorResult, delete, update

from .. import keystore, totp
from ..audit import audit
from ..models import AuthSession, User
from .auth import _check_own_password
from .deps import Ctx, ctx, current_session
from .second_factor import WRONG_CODE, accept_attempt, enabled, require_code, take_attempt, turn_off

router = APIRouter(prefix="/api/auth/2fa")


class TwoFactorStatus(BaseModel):
    enabled: bool
    enabled_at: datetime | None = None
    backup_codes_left: int = 0
    # Ключ негде хранить: на сервере не задан HRA_SECRET_KEY.
    available: bool = True


class ConfirmIn(BaseModel):
    password: str = Field(min_length=1, max_length=256)
    # Код из приложения или резервный; нужен, только если второй шаг уже включён.
    code: str = Field(default="", max_length=32)


class SetupOut(BaseModel):
    # Ключ показывается один раз: в базе он зашифрован и обратно не отдаётся.
    secret: str
    uri: str
    qr: str


class EnableIn(BaseModel):
    code: str = Field(min_length=1, max_length=32)


class BackupCodesOut(BaseModel):
    backup_codes: list[str]


def _status(user: User) -> TwoFactorStatus:
    return TwoFactorStatus(enabled=enabled(user), enabled_at=user.totp_enabled_at,
                           backup_codes_left=totp.backup_left(user.backup_codes), available=keystore.available())


def _confirm(c: Ctx, body: ConfirmIn) -> User:
    """Это точно сам человек: пароль и, если второй шаг включён, код. Возвращает запись для изменения."""
    _check_own_password(c, body.password)
    require_code(c.db, c.user, body.code, wrong_status=400)
    return c.db.get_one(User, c.user.id)


@router.get("", response_model=TwoFactorStatus)
def status(c: Annotated[Ctx, Depends(ctx)]):
    return _status(c.user)


@router.post("/setup", response_model=SetupOut)
def setup(body: ConfirmIn, c: Annotated[Ctx, Depends(ctx)]):
    """Новый ключ и QR-код. Пока его не подтвердят кодом (/enable), вход работает как раньше:
    закрыли окно на полпути — ничего не сломалось, старый телефон остаётся привязан."""
    if not keystore.available():
        raise HTTPException(409, "Двухфакторный вход не включить: на сервере не задан HRA_SECRET_KEY. "
                                 "Его задаёт тот, кто устанавливал сервер.")
    user = _confirm(c, body)
    secret = totp.new_secret()
    user.totp_pending_enc = keystore.encrypt(secret, keystore.TOTP)
    c.db.commit()
    uri = totp.uri(secret, user.email)
    return SetupOut(secret=secret, uri=uri, qr=totp.qr_image(uri))


@router.post("/enable", response_model=BackupCodesOut)
def enable(body: EnableIn, c: Annotated[Ctx, Depends(ctx)], sess: Annotated[AuthSession, Depends(current_session)]):
    """Подтвердить ключ кодом из приложения. Возвращает резервные коды — единственный раз."""
    user = c.db.get_one(User, c.user.id)
    pending = user.totp_pending_enc
    if not pending:
        raise HTTPException(409, "Сначала получите QR-код")
    take_attempt(user)
    try:
        secret = keystore.decrypt(pending, keystore.TOTP)
    except keystore.SecretError as exc:
        raise HTTPException(409, "QR-код устарел. Начните настройку заново.") from exc
    step = totp.match_step(secret, totp.normalize(body.code))
    if step is None:
        raise HTTPException(400, WRONG_CODE)
    accept_attempt(user)
    replaced = enabled(user)
    codes, stored = totp.new_backup_codes()
    # Условный UPDATE: из двух одновременных подтверждений пройдёт одно, и показанные резервные коды — те, что
    # в базе. Он же блокирует строку: вход, начатый до включения, либо уже записал сеанс (его удалим ниже),
    # либо увидит, что второй шаг включён (ensure_checked).
    done = c.db.execute(update(User).where(User.id == user.id, User.totp_pending_enc == pending).values(
        totp_secret_enc=pending, totp_pending_enc="", totp_last_step=step, totp_enabled_at=datetime.now(UTC),
        backup_codes=stored))
    if cast(CursorResult, done).rowcount != 1:
        c.db.rollback()
        raise HTTPException(409, "QR-код устарел. Начните настройку заново.")
    # Остальные сеансы открыты без второго шага (или со старым телефоном): завершаем.
    c.db.execute(delete(AuthSession).where(AuthSession.user_id == user.id, AuthSession.id != sess.id))
    audit(c.db, c.org, user.id, "auth.2fa_enable", "user", user.id, replaced=replaced)
    c.db.commit()
    return BackupCodesOut(backup_codes=codes)


def _on(c: Ctx) -> None:
    if not enabled(c.user):
        raise HTTPException(409, "Двухфакторный вход не включён")


@router.post("/disable", response_model=TwoFactorStatus)
def disable(body: ConfirmIn, c: Annotated[Ctx, Depends(ctx)]):
    _on(c)
    user = _confirm(c, body)
    turn_off(user)
    audit(c.db, c.org, user.id, "auth.2fa_disable", "user", user.id)
    c.db.commit()
    return _status(user)


@router.post("/backup-codes", response_model=BackupCodesOut)
def backup_codes(body: ConfirmIn, c: Annotated[Ctx, Depends(ctx)]):
    """Новый набор резервных кодов; прежние перестают действовать."""
    _on(c)
    user = _confirm(c, body)
    codes, user.backup_codes = totp.new_backup_codes()
    audit(c.db, c.org, user.id, "auth.2fa_backup_codes", "user", user.id)
    c.db.commit()
    return BackupCodesOut(backup_codes=codes)
