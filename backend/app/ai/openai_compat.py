"""Адаптер для любого OpenAI-совместимого API (Cloud.ru Foundation Models,
Yandex AI Studio, vLLM и т. п.). Ключ берётся из переменной окружения,
имя которой задано в конфиге сервера, или из настроек организации
(там он хранится зашифрованным): сами ключи в репозитории не хранятся."""
import os
import threading
from urllib.parse import urlparse

import httpx

from .. import netguard
from ..config import get_settings
from .base import LLMRequest, LLMResponse, ProviderError

# Yandex AI Studio по умолчанию логирует запросы и может использовать их для улучшения сервиса;
# заголовок отключает это (документация Yandex AI Studio).
YANDEX_HOSTS = ("yandex.net", "yandexcloud.net", "yandex.cloud", "yandex.ru")
NO_LOGGING = {"x-data-logging-enabled": "false"}

# Одновременные запросы к одному API в этом процессе: лимит провайдера, иначе 429.
_slots: dict[tuple[str, int], threading.BoundedSemaphore] = {}
_slots_lock = threading.Lock()


def _slot(base_url: str, limit: int) -> threading.BoundedSemaphore:
    key = (base_url, max(1, limit))
    with _slots_lock:
        if key not in _slots:
            _slots[key] = threading.BoundedSemaphore(key[1])
        return _slots[key]


def tls_options() -> dict:
    """Свои корневые сертификаты для запросов к ИИ (HRA_AI_CA_BUNDLE), если заданы.
    Пустой словарь, а не verify=True: так вызовы httpx остаются такими же, как без настройки."""
    bundle = get_settings().ai_ca_bundle
    return {"verify": str(bundle)} if bundle else {}


def is_yandex(base_url: str) -> bool:
    host = (urlparse(base_url).hostname or "").lower()
    return any(host == h or host.endswith("." + h) for h in YANDEX_HOSTS)


class OpenAICompatibleProvider:
    def __init__(self, name: str, base_url: str, model: str, api_key_env: str | None = None,
                 timeout: float = 120.0, json_mode: bool = True, extra_headers: dict | None = None,
                 api_key: str | None = None, max_concurrency: int = 8, guard_private: bool = False):
        self.name = name
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.api_key_env = api_key_env
        self.timeout = timeout
        self.json_mode = json_mode
        self.extra_headers = {**(NO_LOGGING if is_yandex(base_url) else {}), **(extra_headers or {})}
        self.api_key = api_key
        self.max_concurrency = max_concurrency
        # Адрес ввёл пользователь (настройки ИИ организации): не ходить во внутреннюю сеть сервера.
        self.guard_private = guard_private

    def _guard(self, url: str) -> None:
        if not self.guard_private:
            return
        try:
            netguard.check_public_url(url)
        except netguard.PrivateAddressError as exc:
            raise ProviderError(f"{self.name}: {exc}", kind="blocked") from exc

    def _headers(self) -> dict:
        key = self.api_key or (os.environ.get(self.api_key_env, "") if self.api_key_env else "")
        if self.api_key_env and not key:
            raise ProviderError(f"{self.name}: не задана переменная окружения {self.api_key_env}", kind="key")
        headers = {"Content-Type": "application/json", **self.extra_headers}
        if key:
            headers["Authorization"] = f"Bearer {key}"
        return headers

    def ping(self, timeout: float = 10.0) -> None:
        """Лёгкая проверка доступности без расхода токенов: список моделей (GET /models)."""
        self._guard(self.base_url)
        try:
            resp = httpx.get(f"{self.base_url}/models", headers=self._headers(), timeout=timeout, **tls_options())
        except httpx.HTTPError as exc:
            raise ProviderError(f"{self.name}: {exc.__class__.__name__}", kind="timeout"
                                if isinstance(exc, httpx.TimeoutException) else "network") from exc
        if resp.status_code in (401, 403):
            self._on_http_error(resp.status_code)
            raise ProviderError(f"{self.name}: HTTP {resp.status_code}", kind="auth")
        if resp.status_code >= 500 or resp.status_code == 429:
            raise ProviderError(f"{self.name}: HTTP {resp.status_code}", kind=_kind(resp.status_code))
        # 404 и прочее: у части совместимых API нет /models, но сервер отвечает — считаем доступным.

    def list_models(self, timeout: float = 15.0) -> list[str]:
        """Названия моделей из GET /models (формат OpenAI: {"data": [{"id": ...}]}).
        Пустой список — провайдер список не отдаёт, модель вводят вручную."""
        self._guard(self.base_url)
        try:
            resp = httpx.get(f"{self.base_url}/models", headers=self._headers(), timeout=timeout, **tls_options())
        except httpx.HTTPError as exc:
            raise ProviderError(f"{self.name}: {exc.__class__.__name__}", kind="timeout"
                                if isinstance(exc, httpx.TimeoutException) else "network") from exc
        if resp.status_code == 404:
            return []
        if resp.status_code >= 400:
            self._on_http_error(resp.status_code)
            raise ProviderError(f"{self.name}: HTTP {resp.status_code}", kind=_kind(resp.status_code))
        try:
            items = resp.json().get("data") or []
        except (ValueError, AttributeError):
            return []
        names = []
        for it in items[:500]:
            mid = it.get("id") if isinstance(it, dict) else None
            if isinstance(mid, str) and 0 < len(mid) <= 128:
                names.append(mid)
        return sorted(set(names))

    def _on_http_error(self, code: int) -> None:
        """Хук для адаптеров с временным токеном: сбросить токен после 401."""

    def complete_json(self, request: LLMRequest) -> LLMResponse:
        self._guard(self.base_url)
        headers = self._headers()
        body = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": request.system},
                {"role": "user", "content": request.user},
            ],
            "temperature": request.temperature,
            "max_tokens": request.max_tokens,
        }
        if self.json_mode:
            body["response_format"] = {"type": "json_object"}
        try:
            with _slot(self.base_url, self.max_concurrency):
                resp = httpx.post(f"{self.base_url}/chat/completions", json=body, headers=headers, timeout=self.timeout,
                                  **tls_options())
            resp.raise_for_status()
            data = resp.json()
            content = data["choices"][0]["message"]["content"]
            usage = data.get("usage") or {}
            tokens_in, tokens_out = int(usage.get("prompt_tokens") or 0), int(usage.get("completion_tokens") or 0)
        except httpx.HTTPStatusError as exc:
            # Тело ответа не пересказываем: в нём может быть что угодно с чужого адреса.
            code = exc.response.status_code
            self._on_http_error(code)
            raise ProviderError(f"{self.name}: HTTP {code}", kind=_kind(code)) from exc
        except httpx.TimeoutException as exc:
            raise ProviderError(f"{self.name}: нет ответа за {self.timeout:.0f} с", kind="timeout") from exc
        except httpx.TransportError as exc:
            raise ProviderError(f"{self.name}: {exc.__class__.__name__}", kind="network") from exc
        except (httpx.HTTPError, KeyError, IndexError, ValueError, TypeError) as exc:
            raise ProviderError(f"{self.name}: {exc.__class__.__name__}") from exc
        return LLMResponse(content=content, provider=self.name, model=self.model,
                           tokens_in=tokens_in, tokens_out=tokens_out)


def _kind(code: int) -> str:
    if code >= 500:
        return "server"
    return {401: "auth", 403: "auth", 404: "not_found", 429: "rate_limit"}.get(code, "other")
