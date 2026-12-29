"""Язык сообщений сервера.

В коде тексты написаны по-русски, в журналах и базе они тоже русские. Если у человека выбран английский
(cookie `hra_lang=en`, её ставит интерфейс), готовый ответ переводится на выходе по словарю i18n_en.py:
только сами сообщения (`detail`, `error`, …), а названия вакансий, резюме и ответы ИИ не трогаются.
Файлы выгрузки и имена по умолчанию переводятся на месте через tr().

Язык ответов ИИ — язык того, кто запустил анализ: он хранится в задаче (`lang`), см. jobs.py и ai/prompts.py.
"""
import json
import re
from contextlib import contextmanager
from contextvars import ContextVar
from http.cookies import CookieError, SimpleCookie

from .i18n_en import EN

COOKIE = "hra_lang"
_lang: ContextVar[str] = ContextVar("hra_lang", default="ru")

# Поля ответов, в которых сервер пишет сообщения человеку.
MESSAGE_KEYS = {"detail", "msg", "error", "message", "note", "reason", "status_error", "password_rules", "limit"}
# Каталоги целиком состоят из текстов программы.
CATALOGS = ("/api/ai/catalog", "/api/sources/catalog")
_CYRILLIC = re.compile("[а-яёА-ЯЁ]")


def _pattern(template: str) -> re.Pattern:
    return re.compile("(.+?)".join(re.escape(x) for x in template.split("{}")), re.DOTALL)


# Сначала самые подробные образцы: «Это резюме уже загружено ({})» важнее, чем «Это резюме {}».
_TEMPLATES = [(_pattern(ru), en) for ru, en in sorted(EN.items(), key=lambda x: -len(x[0].replace("{}", "")))
              if "{}" in ru]


def current() -> str:
    return _lang.get()


@contextmanager
def use(lang: str | None):
    token = _lang.set("en" if lang == "en" else "ru")
    try:
        yield
    finally:
        _lang.reset(token)


def translate(text: str) -> str:
    """Английский текст сообщения; незнакомый текст остаётся как есть."""
    if not _CYRILLIC.search(text):
        return text
    if text in EN:
        return EN[text]
    for pattern, en in _TEMPLATES:
        m = pattern.fullmatch(text)
        if m:
            args = iter(m.groups())
            return re.sub(r"\{\}", lambda _: translate(next(args)), en)  # noqa: B023 — вызывается сразу, до следующего шага цикла
    if text.startswith("Value error, "):  # так pydantic оформляет ошибки наших проверок
        return translate(text.removeprefix("Value error, "))
    return text


def tr(text: str) -> str:
    """Текст на языке текущего запроса или задачи."""
    return translate(text) if current() == "en" else text


def request_language(scope) -> str:
    raw = b"; ".join(v for k, v in scope.get("headers", []) if k == b"cookie").decode("latin-1")
    try:
        morsel = SimpleCookie(raw).get(COOKIE)
    except CookieError:
        return "ru"
    return "en" if morsel is not None and morsel.value == "en" else "ru"


def _walk(value, everything: bool, message: bool = False):
    if isinstance(value, dict):
        return {k: _walk(v, everything, k in MESSAGE_KEYS) for k, v in value.items()}
    if isinstance(value, list):
        return [_walk(v, everything, message) for v in value]
    if isinstance(value, str) and (everything or message):
        return translate(value)
    return value


class LanguageMiddleware:
    """Ставит язык запроса и переводит сообщения в JSON-ответах."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or request_language(scope) != "en":
            await self.app(scope, receive, send)
            return
        everything = scope["path"].startswith(CATALOGS)
        start, chunks = None, []

        async def translated(message):
            nonlocal start
            if message["type"] == "http.response.start":
                headers = dict(message.get("headers", []))
                if headers.get(b"content-type", b"").startswith(b"application/json"):
                    start = message
                    return
            elif message["type"] == "http.response.body" and start is not None:
                chunks.append(message.get("body", b""))
                if message.get("more_body"):
                    return
                body = b"".join(chunks)
                if _CYRILLIC.search(body.decode("utf-8", "ignore")):
                    body = json.dumps(_walk(json.loads(body), everything), ensure_ascii=False,
                                      separators=(",", ":")).encode()
                kept = [(k, v) for k, v in start["headers"] if k != b"content-length"]
                await send({**start, "headers": [*kept, (b"content-length", str(len(body)).encode())]})
                start = None
                await send({"type": "http.response.body", "body": body})
                return
            await send(message)

        with use("en"):
            await self.app(scope, receive, translated)
