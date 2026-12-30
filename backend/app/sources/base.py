"""Общее для подключений к площадкам с резюме: ошибки, запрос поиска, найденное резюме, HTTP-клиент."""
from dataclasses import dataclass, field
from datetime import datetime

import httpx

from ..config import get_settings
from ..version import current_version

# В тестах сюда подставляется httpx.MockTransport вместо настоящей сети.
TRANSPORT: httpx.BaseTransport | None = None


class SourceError(Exception):
    """Текст показывается пользователю.

    code: auth — нужно войти на площадке заново; access — у учётной записи нет доступа (обычно платного);
    limit — исчерпан лимит площадки; not_found — резюме удалено или скрыто; network, error — прочее."""

    def __init__(self, message: str, code: str = "error"):
        super().__init__(message)
        self.code = code


@dataclass
class Tokens:
    access_token: str
    refresh_token: str = ""
    expires_in: int | None = None


@dataclass
class SearchQuery:
    text: str
    # Регион площадки: id региона hh.ru или id города SuperJob. Пусто — вся Россия.
    area: str = ""
    # Опыт: "" | noExperience | between1And3 | between3And6 | moreThan6 (как в справочнике hh.ru).
    experience: str = ""
    salary_from: int | None = None
    salary_to: int | None = None
    # Резюме, обновлённые за последние N дней (0 — за всё время).
    period_days: int = 0
    # relevance | publication_time | salary_desc | salary_asc
    order_by: str = "relevance"
    page: int = 0
    per_page: int = 20


@dataclass
class SearchItem:
    """Строка выдачи поиска. Без контактов, возраста, пола и фото: для подбора они не нужны."""
    id: str
    title: str
    url: str = ""
    area: str = ""
    salary: str = ""
    experience_months: int | None = None
    # Последние места работы: «Должность — Компания».
    recent_jobs: list[str] = field(default_factory=list)
    updated_at: str = ""


@dataclass
class SearchPage:
    items: list[SearchItem]
    found: int
    page: int
    pages: int


@dataclass
class ResumeDoc:
    """Резюме для импорта: текст без контактов и чувствительных полей, имя отдельно (в модель не уходит)."""
    id: str
    text: str
    name: str = ""
    url: str = ""
    updated_at: datetime | None = None


@dataclass
class Contact:
    kind: str  # phone | email | other
    label: str
    value: str


class Connector:
    """Подключение к площадке. Методы бросают SourceError."""

    kind = ""
    title = ""

    def __init__(self, client_id: str, client_secret: str, options: dict | None = None):
        self.client_id = client_id
        self.client_secret = client_secret
        self.options = options or {}

    # Вход работодателя (OAuth 2.0, authorization code).
    def authorize_url(self, redirect_uri: str, state: str, code_challenge: str) -> str:
        raise NotImplementedError

    def exchange_code(self, code: str, redirect_uri: str, code_verifier: str) -> Tokens:
        raise NotImplementedError

    def refresh(self, refresh_token: str) -> Tokens:
        raise NotImplementedError

    def account(self, token: str) -> dict:
        """Кто вошёл: {"employer": ..., "manager": ..., ...}. Бросает SourceError, если это не работодатель."""
        raise NotImplementedError

    def access(self, token: str, account: dict) -> dict:  # noqa: ARG002
        """Что доступно учётной записи: {"search": bool | None, "view": bool | None, "limit": str}."""
        return {}

    def search(self, token: str, query: SearchQuery) -> SearchPage:
        raise NotImplementedError

    def resume(self, token: str, resume_id: str) -> ResumeDoc:
        raise NotImplementedError

    def contacts(self, token: str, resume_id: str) -> list[Contact]:
        """Открыть контакты. Может расходовать платный лимит компании на площадке."""
        raise NotImplementedError


def client() -> httpx.Client:
    s = get_settings()
    opts: dict = {"timeout": s.sources_timeout_seconds, "follow_redirects": False}
    if s.sources_ca_bundle:
        opts["verify"] = str(s.sources_ca_bundle)
    if TRANSPORT is not None:
        opts["transport"] = TRANSPORT
    return httpx.Client(**opts)


def user_agent(contact_email: str) -> str:
    return f"HR-Assistant/{current_version()} ({contact_email})"


def network_error(title: str, exc: Exception) -> SourceError:
    if isinstance(exc, httpx.TimeoutException):
        return SourceError(f"{title} не ответил вовремя, попробуйте ещё раз", "network")
    return SourceError(f"Не удалось связаться с {title}: проверьте доступ сервера в интернет или прокси", "network")


def months_text(months: int | None) -> str:
    if not months:
        return ""
    y, m = divmod(int(months), 12)
    parts = []
    if y:
        parts.append(f"{y} {plural(y, 'год', 'года', 'лет')}")
    if m:
        parts.append(f"{m} {plural(m, 'месяц', 'месяца', 'месяцев')}")
    return " ".join(parts)


def plural(n: int, one: str, few: str, many: str) -> str:
    n = abs(n) % 100
    if 11 <= n <= 19:
        return many
    n %= 10
    if n == 1:
        return one
    if 2 <= n <= 4:
        return few
    return many


def clean(value) -> str:
    """Строка из поля ответа: HTML-разметка описаний hh.ru убирается, пробелы схлопываются."""
    import html
    import re

    if value is None:
        return ""
    text = str(value)
    text = re.sub(r"<\s*(br|/p|/li|/div)\s*/?>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^<>]+>", "", text)
    text = html.unescape(text)
    lines = [re.sub(r"[ \t ]+", " ", ln).strip() for ln in text.splitlines()]
    return "\n".join(ln for ln in lines if ln)


def web_url(value) -> str:
    """Ссылка из ответа площадки или чужих данных для показа в интерфейсе: только http(s).
    javascript:, data: и прочие схемы отбрасываются, чтобы ссылка не стала XSS в карточке кандидата."""
    from urllib.parse import urlparse

    text = str(value or "").strip()
    if not text or any(ch.isspace() or not ch.isprintable() for ch in text):
        return ""
    u = urlparse(text)
    return text if u.scheme in ("https", "http") and u.netloc else ""
