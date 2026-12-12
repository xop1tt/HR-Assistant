"""Площадки с резюме: подключения работодателя, поиск, импорт кандидатов в вакансию."""
from .base import Connector, SourceError
from .hh import HHConnector
from .superjob import SuperJobConnector

CONNECTORS: dict[str, type[Connector]] = {"hh": HHConnector, "superjob": SuperJobConnector}

# Что показать в настройках: где регистрировать приложение и что для этого нужно.
CATALOG = [
    {"kind": "hh", "title": "hh.ru", "register_url": "https://dev.hh.ru/admin",
     "docs_url": "https://api.hh.ru/openapi/redoc",
     "needs": "Учётная запись работодателя с платным доступом к базе резюме и приложение, "
              "зарегистрированное на dev.hh.ru (выдаётся после модерации).",
     "fields": ["client_id", "client_secret", "redirect_uri", "contact_email"]},
    {"kind": "superjob", "title": "SuperJob", "register_url": "https://api.superjob.ru/register",
     "docs_url": "https://api.superjob.ru",
     "needs": "Учётная запись работодателя с платным доступом к API и приложение, "
              "зарегистрированное на api.superjob.ru.",
     "fields": ["client_id", "client_secret", "redirect_uri"]},
]

# Площадки, у которых нет открытого API для поиска резюме работодателем: показываются как недоступные.
UNAVAILABLE = [
    {"title": "Авито Работа", "reason": "API резюме выдаётся только партнёрам Авито по отдельному договору"},
    {"title": "Работа.ру", "reason": "нет открытого API для работодателей"},
    {"title": "Работа России", "reason": "резюме доступны только на сайте после входа через Госуслуги"},
]


def connector(kind: str, client_id: str, client_secret: str, options: dict | None) -> Connector:
    cls = CONNECTORS.get(kind)
    if cls is None:
        raise SourceError("Неизвестная площадка", "config")
    return cls(client_id, client_secret, options)


__all__ = ["CATALOG", "CONNECTORS", "UNAVAILABLE", "Connector", "SourceError", "connector"]
