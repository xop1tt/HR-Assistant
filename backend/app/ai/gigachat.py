"""Адаптер GigaChat (Сбер).

API сообщений совместим с OpenAI, но вместо постоянного ключа нужен временный токен доступа:
его выдаёт OAuth-сервер Сбера по ключу авторизации (Authorization key) и области доступа (scope).
Токен живёт 30 минут; адаптер хранит его в памяти процесса и обновляет заранее.

Сертификаты: если сервер не доверяет сертификату API, администратор сервера задаёт
HRA_AI_CA_BUNDLE — файл PEM с корневыми сертификатами НУЦ Минцифры.
"""
import threading
import time
import uuid

import httpx

from .base import ProviderError
from .openai_compat import OpenAICompatibleProvider, _kind, tls_options

OAUTH_URL = "https://ngw.devices.sberbank.ru:9443/api/v2/oauth"
API_URL = "https://api.giga.chat/v1"
# PERS — физлица, B2B — юрлица и ИП на пакетах, CORP — юрлица и ИП с оплатой по факту.
SCOPES = ("GIGACHAT_API_PERS", "GIGACHAT_API_B2B", "GIGACHAT_API_CORP")
# Обновляем токен за минуту до истечения, чтобы запрос не ушёл с просроченным.
REFRESH_MARGIN = 60.0

# Кэш токенов в памяти процесса: (ключ, scope, адрес OAuth) → (токен, истекает в time.time()).
# Ключ и так лежит в памяти у провайдера, поэтому его не хэшируем: хэш здесь ничего не защищает.
_tokens: dict[tuple[str, str, str], tuple[str, float]] = {}
_lock = threading.Lock()


def _fingerprint(auth_key: str, scope: str, oauth_url: str) -> tuple[str, str, str]:
    return (oauth_url, scope, auth_key)


def _expires(value, now: float) -> float:
    """expires_at из ответа OAuth: метка времени в секундах или миллисекундах. Без неё — 30 минут."""
    try:
        ts = float(value)
    except (TypeError, ValueError):
        return now + 1800
    if ts > 1e12:
        ts /= 1000
    return ts if ts > now else now + 1800


class GigaChatProvider(OpenAICompatibleProvider):
    def __init__(self, name: str, model: str, auth_key: str | None, scope: str = "GIGACHAT_API_PERS",
                 base_url: str = API_URL, oauth_url: str = OAUTH_URL, timeout: float = 120.0,
                 json_mode: bool = False, max_concurrency: int = 4, guard_private: bool = False):
        super().__init__(name=name, base_url=base_url, model=model, api_key=None, timeout=timeout,
                         json_mode=json_mode, max_concurrency=max_concurrency, guard_private=guard_private)
        if scope not in SCOPES:
            raise ProviderError(f"{name}: неизвестная область доступа {scope}", kind="key")
        self.auth_key = (auth_key or "").strip()
        self.scope = scope
        self.oauth_url = oauth_url

    def _key(self) -> tuple[str, str, str]:
        return _fingerprint(self.auth_key, self.scope, self.oauth_url)

    def _token(self) -> str:
        if not self.auth_key:
            raise ProviderError(f"{self.name}: не задан ключ авторизации", kind="key")
        k = self._key()
        now = time.time()
        with _lock:
            cached = _tokens.get(k)
            if cached and cached[1] - REFRESH_MARGIN > now:
                return cached[0]
            # Запрос под блокировкой: параллельные анализы не должны заказывать по токену каждый.
            try:
                resp = httpx.post(self.oauth_url, data={"scope": self.scope}, timeout=30.0, headers={
                    "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json",
                    "RqUID": str(uuid.uuid4()), "Authorization": f"Basic {self.auth_key}",
                }, **tls_options())
            except httpx.TimeoutException as exc:
                raise ProviderError(f"{self.name}: OAuth не ответил", kind="timeout") from exc
            except httpx.HTTPError as exc:
                raise ProviderError(f"{self.name}: OAuth {exc.__class__.__name__}", kind="network") from exc
            if resp.status_code >= 400:
                raise ProviderError(f"{self.name}: OAuth HTTP {resp.status_code}",
                                    kind="auth" if resp.status_code in (400, 401, 403) else _kind(resp.status_code))
            try:
                data = resp.json()
                token = data["access_token"]
            except (ValueError, KeyError, TypeError) as exc:
                raise ProviderError(f"{self.name}: OAuth вернул неожиданный ответ") from exc
            _tokens[k] = (token, _expires(data.get("expires_at"), now))
            return token

    def _headers(self) -> dict:
        return {"Content-Type": "application/json", "Accept": "application/json",
                "Authorization": f"Bearer {self._token()}"}

    def _on_http_error(self, code: int) -> None:
        # Токен отозван или истёк раньше срока: следующий запрос получит новый.
        if code == 401:
            with _lock:
                _tokens.pop(self._key(), None)
