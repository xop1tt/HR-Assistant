"""Вернуть доступ из консоли сервера, когда сделать это в программе некому: единственный владелец забыл пароль
или потерял телефон.

    docker compose -f docker-compose.prod.yml exec api python -m app.reset_access owner@company.ru
    docker compose -f docker-compose.prod.yml exec api python -m app.reset_access owner@company.ru --second-step

Печатает одноразовую ссылку на час. --second-step вместе с паролем снимает двухфакторный вход. Кто может выполнить
эту команду, и так имеет полный доступ к базе, поэтому других проверок здесь нет; в журнале действий остаётся запись.
"""
import argparse
import sys

from sqlalchemy import func, select

from . import mail
from .audit import audit
from .config import get_settings
from .db import open_session, set_org
from .models import User
from .services import recovery


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(prog="python -m app.reset_access", description="Одноразовая ссылка для нового пароля")
    p.add_argument("email", help="почта, под которой человек входит")
    p.add_argument("--second-step", action="store_true", help="снять и двухфакторный вход")
    args = p.parse_args(argv)
    if get_settings().local_mode:
        sys.exit("Команда нужна только на сервере компании")
    with open_session() as db:
        user = db.scalar(select(User).where(func.lower(User.email) == args.email.strip().lower()))
        if user is None:
            sys.exit("Такого пользователя нет")
        if not recovery.can_recover(user):
            sys.exit("Пользователь отключён или ещё не одобрен")
        set_org(db, user.organization_id)
        token, _ = recovery.create_link(db, user, "console", args.second_step)
        audit(db, user.organization_id, None, "user.reset_link", "user", user.id, reset_second_step=args.second_step,
              console=True)
        db.commit()
    print("Ссылка действует час и срабатывает один раз:")
    print((mail.public_url() or "https://адрес-вашего-сервера") + recovery.link_path(token))


if __name__ == "__main__":
    main()
