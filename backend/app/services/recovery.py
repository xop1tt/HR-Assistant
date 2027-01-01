"""Восстановление доступа: одноразовые ссылки для нового пароля и заявки владельцу.

Ссылка заменяет пароль, но не второй шаг входа: его снимает только владелец, тот, у кого есть доступ к серверу,
или хозяин компьютера, подтвердивший себя в Windows Hello, и только если прямо попросил об этом.
"""
from datetime import UTC, datetime, timedelta
from typing import cast

from sqlalchemy import CursorResult, delete, func, select, update
from sqlalchemy.orm import Session

from .. import i18n, mail
from ..audit import audit
from ..db import close_session, open_session, set_org
from ..i18n import tr
from ..models import Organization, ResetLink, User
from ..security import login_limiter, new_token, token_hash

# Письмо читают сразу; ссылку от владельца передают в мессенджере, поэтому у неё запас больше.
TTL = {"email": timedelta(minutes=30), "owner": timedelta(hours=3), "console": timedelta(hours=1),
       # Разрешение после Windows Hello: человек уже у экрана, остаётся придумать пароль.
       "hello": timedelta(minutes=10)}
# Не больше трёх писем или заявок в час на один адрес: чужой ящик нельзя завалить письмами.
PER_ADDRESS, PER_ADDRESS_WINDOW = 3, 3600


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def can_recover(user: User | None) -> bool:
    return user is not None and user.is_active and not user.signup_pending


def create_link(db: Session, user: User, kind: str, reset_second_step: bool = False) -> tuple[str, datetime]:
    """Новая ссылка; прежние перестают действовать. Фиксирует вызывающий код.

    Письмо может запросить кто угодно, поэтому оно отменяет только прежние письма: иначе посторонний, зная адрес,
    гасил бы ссылку, которую только что выдал владелец."""
    # Две заявки сразу: вторая ждёт первую и отменяет её ссылку. Без этого действовали бы обе.
    db.scalar(select(User.id).where(User.id == user.id).with_for_update())
    old = delete(ResetLink).where(ResetLink.user_id == user.id)
    db.execute(old.where(ResetLink.kind == "email") if kind == "email" else old)
    token, digest = new_token()
    expires = datetime.now(UTC) + TTL[kind]
    db.add(ResetLink(id=digest, organization_id=user.organization_id, user_id=user.id, kind=kind,
                     reset_second_step=reset_second_step, expires_at=expires))
    return token, expires


def link_path(token: str) -> str:
    # Токен после #: эта часть адреса не уходит на сервер и не попадает в его журналы.
    return f"/#/reset/{token}"


def find_link(db: Session, token: str) -> tuple[ResetLink, User] | None:
    link = db.get(ResetLink, token_hash(token)) if token else None
    if link is None or link.used_at is not None or _aware(link.expires_at) < datetime.now(UTC):
        return None
    user = db.get(User, link.user_id)
    return (link, user) if user is not None and can_recover(user) else None


def spend_link(db: Session, link: ResetLink) -> bool:
    """Занять ссылку. Условие в самом UPDATE: два одновременных запроса с одной ссылкой не пройдут оба."""
    done = db.execute(update(ResetLink).where(ResetLink.id == link.id, ResetLink.used_at.is_(None))
                      .values(used_at=datetime.now(UTC)))
    return cast(CursorResult, done).rowcount == 1


def cancel(db: Session, user: User) -> None:
    """Пароль сменили другим путём: ссылки и заявка больше не нужны."""
    db.execute(delete(ResetLink).where(ResetLink.user_id == user.id, ResetLink.used_at.is_(None)))
    user.access_requested_at, user.access_lost_second_step = None, False


def _limited(email: str, way: str) -> bool:
    key = [f"forgot:{way}:{email}"]
    if login_limiter.blocked(key, PER_ADDRESS, PER_ADDRESS_WINDOW):
        return True
    login_limiter.fail(key)
    return False


def handle(email: str, way: str, lost_second_step: bool, lang: str) -> None:
    """Фоновая часть «Не могу войти». Ответ человеку к этому времени уже ушёл и был одинаковым для любого адреса:
    ни по тексту, ни по времени ответа не узнать, есть ли такой сотрудник."""
    with i18n.use(lang):
        db = open_session()
        try:
            user = db.scalar(select(User).where(func.lower(User.email) == email))
            if user is None or not can_recover(user) or _limited(email, way):
                return
            set_org(db, user.organization_id)
            if way == "email":
                _send_link(db, user)
            else:
                _ask_owner(db, user, lost_second_step)
        finally:
            close_session(db)


def _send_link(db: Session, user: User) -> None:
    token, _ = create_link(db, user, "email")
    audit(db, user.organization_id, user.id, "auth.reset_mail", "user", user.id)
    db.commit()
    mail.send(user.email, tr("Новый пароль для HR Assistant"), "\n\n".join((
        tr("Чтобы задать новый пароль, откройте ссылку. Она действует 30 минут и срабатывает один раз."),
        mail.public_url() + link_path(token),
        tr("Если вы этого не просили, ничего не делайте: пароль останется прежним."))))


def _ask_owner(db: Session, user: User, lost_second_step: bool) -> None:
    repeated = user.access_requested_at is not None
    user.access_requested_at, user.access_lost_second_step = datetime.now(UTC), lost_second_step
    audit(db, user.organization_id, user.id, "auth.access_request", "user", user.id, lost_second_step=lost_second_step)
    db.commit()
    if repeated:
        return  # владелец о заявке уже знает
    owners = db.scalars(select(User.email).where(User.organization_id == user.organization_id, User.role == "admin",
                                                 User.is_active.is_(True), User.id != user.id)).all()
    for owner in owners:
        mail.send(owner, tr("Сотрудник не может войти в HR Assistant"), "\n\n".join((
            tr("{} просит вернуть доступ. Убедитесь, что это действительно он, и выдайте ссылку в разделе «Пользователи».")
            .format(user.email),
            mail.public_url() + "/#/settings/users")))


def notify_changed(email: str, lang: str) -> None:
    """Предупредить человека, что его пароль сменили по ссылке: если это был не он, он узнает сразу."""
    with i18n.use(lang):
        mail.send(email, tr("Пароль в HR Assistant изменён"),
                  tr("Пароль вашей учётной записи сменили по ссылке для восстановления. Если это были не вы, сразу "
                     "сообщите владельцу организации."))


def organization_name(db: Session, user: User) -> str:
    org = db.get(Organization, user.organization_id)
    return org.name if org else ""
