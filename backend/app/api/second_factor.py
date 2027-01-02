"""Второй шаг входа: код из приложения-аутентификатора или резервный код.

Проверка одна на все способы войти: пароль, восстановление по коду и любые будущие. Сеанс без неё не начнётся:
_start_session (auth.py) откажет, если у человека включён второй шаг, а код не проверен.
"""
from typing import cast

from fastapi import HTTPException
from sqlalchemy import CursorResult, select, update
from sqlalchemy.orm import Session

from .. import keystore, totp
from ..audit import audit
from ..config import get_settings
from ..db import set_org
from ..models import User
from ..security import login_limiter

# Пароль верный, но нужен ещё и код. Отдельный статус, чтобы интерфейс и перенос данных отличали его
# от неверного пароля (401).
CODE_REQUIRED = 428
NEED_CODE = "Введите код из приложения-аутентификатора"
WRONG_CODE = ("Код не подошёл. Дождитесь в приложении следующего кода и проверьте, что время на телефоне "
              "и компьютере точное.")
# Кто знает пароль, может перебирать коды. Кроме общего окна попыток — предел за сутки: при 20 попытках
# угадать код из миллиона за год удастся с вероятностью около 2 %, и каждая попытка видна в журнале.
DAY = 86400
DAY_MAX = 20


def enabled(user: User) -> bool:
    return user.totp_enabled_at is not None


def _keys(user: User) -> tuple[str, str]:
    return f"otp:{user.id}", f"otp-day:{user.id}"


def take_attempt(user: User) -> None:
    """Учесть попытку ввода кода. Вызывается до проверки: успех вернёт попытку (accept_attempt), ошибка — нет."""
    s = get_settings()
    window, day = _keys(user)
    if login_limiter.attempt([(window, s.login_max_attempts, s.login_window_seconds), (day, DAY_MAX, DAY)]):
        return
    if login_limiter.blocked([window], s.login_max_attempts, s.login_window_seconds):
        raise HTTPException(429, "Слишком много неверных кодов. Подождите 15 минут.")
    raise HTTPException(429, "Слишком много неверных кодов за сутки. Попробуйте завтра.")


def accept_attempt(user: User) -> None:
    """Верный код обнуляет короткий счётчик. Ошибки за сутки остаются: иначе обычные входы человека
    снова и снова открывали бы перебор тому, кто знает его пароль."""
    window, day = _keys(user)
    login_limiter.reset([window])
    login_limiter.forgive(day)


def _spend_app_code(db: Session, user: User, code: str) -> bool:
    try:
        secret = keystore.decrypt(user.totp_secret_enc, keystore.TOTP)
    except keystore.SecretError as exc:
        # Ключ шифрования сменился. Второй шаг при этом не отключается: иначе его снимала бы порча одного файла.
        raise HTTPException(409, "Код из приложения проверить нельзя: сменился ключ шифрования программы. "
                                 "Введите резервный код.") from exc
    step = totp.match_step(secret, code, after=user.totp_last_step)
    if step is None:
        return False
    # Условие в самом UPDATE: два одновременных запроса с одним кодом не пройдут оба.
    done = db.execute(update(User).where(User.id == user.id, User.totp_last_step < step).values(totp_last_step=step))
    return cast(CursorResult, done).rowcount == 1


def _spend_backup_code(db: Session, user: User, code: str) -> bool:
    before = user.backup_codes
    after = totp.spend_backup_code(before, code)
    if after is None:
        return False
    done = db.execute(update(User).where(User.id == user.id, User.backup_codes == before).values(backup_codes=after))
    if cast(CursorResult, done).rowcount != 1:
        return False
    audit(db, user.organization_id, user.id, "auth.2fa_backup_used", "user", user.id, left=totp.backup_left(after))
    return True


def require_code(db: Session, user: User, code: str, wrong_status: int = 401) -> bool:
    """Проверить и погасить код. True — код проверен, False — второй шаг не включён. Вызывать до изменений в базе:
    ошибка их откатит. Фиксирует вызывающий код вместе со своим действием: не удалось оно — код остаётся годным."""
    if not enabled(user):
        return False
    code = totp.normalize(code)
    if not code:
        raise HTTPException(CODE_REQUIRED, NEED_CODE)
    take_attempt(user)
    set_org(db, user.organization_id)
    spend = _spend_app_code if totp.is_app_code(code) else _spend_backup_code
    if not spend(db, user, code):
        db.rollback()
        set_org(db, user.organization_id)
        audit(db, user.organization_id, user.id, "auth.2fa_failed", "user", user.id)
        db.commit()
        raise HTTPException(wrong_status, WRONG_CODE)
    accept_attempt(user)
    return True


def ensure_checked(db: Session, user: User, checked: bool) -> None:
    """Последняя проверка перед сеансом. Состояние читаем из базы заново под блокировкой: второй шаг могли включить
    между проверкой пароля и этой строкой, и тогда сеанс без кода не начнётся. Вызывать после записи сеанса
    (flush): SQLite строку не блокирует, но пропускает к записи только одного."""
    on = db.scalar(select(User.totp_enabled_at).where(User.id == user.id).with_for_update())
    if on is not None and not checked:
        db.rollback()
        raise HTTPException(CODE_REQUIRED, NEED_CODE)


def turn_off(user: User) -> None:
    # Пустая строка — «ключа нет», а не пароль в коде.
    user.totp_secret_enc = user.totp_pending_enc = user.backup_codes = ""  # nosec B105
    user.totp_enabled_at = None
