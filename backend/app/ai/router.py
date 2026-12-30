"""AI Provider Layer: роли моделей, выбор провайдера, резерв, валидация JSON.

Роли (вариант B из исследования):
  fast     — дешёвая модель для структурирования (извлечение требований);
  strong   — сильная модель для отчёта по кандидату;
  fallback — резервный провайдер, если основной недоступен или вернул мусор.
"""
import json
import logging
import os
import threading
import time
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import TypeVar

from pydantic import BaseModel, ValidationError

from . import gigachat
from .base import TRANSIENT, LLMRequest, LLMResponse, Provider, ProviderError
from .gigachat import GigaChatProvider
from .mock import MockProvider
from .openai_compat import OpenAICompatibleProvider

log = logging.getLogger(__name__)
T = TypeVar("T", bound=BaseModel)
ROLES = ("fast", "strong", "fallback")


def build_provider(cfg: dict) -> Provider:
    kind = cfg.get("type", "mock")
    if kind == "mock":
        return MockProvider(name=cfg.get("name", "mock"), model=cfg.get("model", "mock-keyword-v1"))
    if kind == "openai_compatible":
        return OpenAICompatibleProvider(
            name=cfg["name"], base_url=cfg["base_url"], model=cfg["model"],
            api_key_env=cfg.get("api_key_env"), timeout=cfg.get("timeout", 120.0),
            json_mode=cfg.get("json_mode", True), extra_headers=cfg.get("headers"),
            max_concurrency=cfg.get("max_concurrency", 8),
        )
    if kind == "gigachat":
        # Ключ авторизации — из переменной окружения, как и ключи остальных провайдеров в конфиге сервера.
        env = cfg.get("auth_key_env") or cfg.get("api_key_env")
        return GigaChatProvider(
            name=cfg["name"], model=cfg["model"], auth_key=os.environ.get(env, "") if env else "",
            scope=cfg.get("scope", "GIGACHAT_API_PERS"), base_url=cfg.get("base_url", gigachat.API_URL),
            timeout=cfg.get("timeout", 120.0), json_mode=cfg.get("json_mode", False),
            max_concurrency=cfg.get("max_concurrency", 4),
        )
    raise ValueError(f"Неизвестный тип провайдера: {kind}")


@dataclass
class Result:
    data: BaseModel
    provider: str
    model: str
    # Ответ дал резервный провайдер, потому что основной не справился.
    fallback: bool = False
    # Все ответы моделей за запуск, включая отброшенные невалидные: за них тоже платят.
    calls: list[LLMResponse] = field(default_factory=list)


class RouterError(ProviderError):
    """Ни один провайдер не дал валидный ответ. calls — что успели потратить."""

    def __init__(self, message: str, calls: list[LLMResponse]):
        super().__init__(message)
        self.calls = calls


NO_MODEL = ("Модель ИИ не подключена, поэтому анализа нет. Добавьте учётную запись провайдера "
            "в «Настройки → ИИ → Провайдеры и модели» и назначьте модели.")


class Breaker:
    """Провайдер с серией сбоев временно выводится из маршрутизации (в пределах процесса)."""

    def __init__(self, threshold: int = 3, cooldown: float = 300.0):
        self.threshold, self.cooldown = threshold, cooldown
        self._fails: dict[str, int] = {}
        self._until: dict[str, float] = {}
        self._lock = threading.Lock()

    @staticmethod
    def key(p: Provider) -> str:
        return f"{getattr(p, 'base_url', p.name)}|{p.model}"

    def is_open(self, p: Provider) -> bool:
        with self._lock:
            return self._until.get(self.key(p), 0) > time.monotonic()

    def failed(self, p: Provider) -> None:
        k = self.key(p)
        with self._lock:
            self._fails[k] = self._fails.get(k, 0) + 1
            if self._fails[k] >= self.threshold:
                self._until[k] = time.monotonic() + self.cooldown
                self._fails[k] = 0
                log.warning("provider %s taken out of routing for %.0f s", k, self.cooldown)

    def ok(self, p: Provider) -> None:
        k = self.key(p)
        with self._lock:
            self._fails.pop(k, None)
            self._until.pop(k, None)

    def clear(self) -> None:
        with self._lock:
            self._fails.clear()
            self._until.clear()


breaker = Breaker()

# Счётчики маршрутизатора в пределах процесса для мониторинга (/api/metrics):
# (провайдер, событие) → количество. События: ok, retry, fallback, invalid_json, error_<kind>.
STATS: Counter = Counter()
_stats_lock = threading.Lock()


def _count(provider: str, event: str) -> None:
    with _stats_lock:
        STATS[(provider, event)] += 1


class AIRouter:
    # Паузы перед повторами одного провайдера при временных ошибках (429, 5xx, таймаут, сеть).
    retry_delays: tuple[float, ...] = (1.0, 4.0)

    def __init__(self, roles: dict[str, Provider], unhealthy: set[int] | None = None):
        self.roles = roles
        # id() провайдеров, которых проверка доступности считает лежащими: к ним идём только последними.
        self.unhealthy = unhealthy or set()

    @property
    def configured(self) -> bool:
        return bool(self.roles)

    @classmethod
    def from_config(cls, path: Path | None, demo: bool = False) -> "AIRouter":
        """Без конфига модели нет: анализ не выполняется, пользователь видит это прямо.
        demo=True (HRA_AI_DEMO) — мок-модель по ключевым словам, только для разработки и тестов."""
        if not path or not Path(path).exists():
            if not demo:
                return cls({})
            mock = MockProvider()
            return cls(dict.fromkeys(ROLES, mock))
        cfg = json.loads(Path(path).read_text(encoding="utf-8"))
        providers = {p["name"]: build_provider(p) for p in cfg["providers"]}
        roles = {role: providers[cfg["roles"][role]] for role in ROLES if cfg["roles"].get(role)}
        if "fast" not in roles or "strong" not in roles:
            raise ValueError("В конфиге ИИ нужны роли fast и strong")
        return cls(roles)

    def describe(self) -> dict:
        return {role: {"provider": p.name, "model": p.model} for role, p in self.roles.items()}

    def chain(self, role: str) -> list[Provider]:
        """Основной провайдер роли и резерв; выведенные из маршрутизации — в конец, но не выкидываются:
        если других нет, лучше попытаться, чем сразу отказать."""
        chain: list[Provider] = [self.roles[role]]
        fb = self.roles.get("fallback")
        if fb is not None and fb is not chain[0]:
            chain.append(fb)
        down = [p for p in chain if breaker.is_open(p) or id(p) in self.unhealthy]
        return [p for p in chain if p not in down] + down

    def run(self, role: str, request: LLMRequest, schema: type[T]) -> Result:
        if role not in self.roles:
            raise ProviderError(NO_MODEL, kind="no_model")
        chain = self.chain(role)
        primary = self.roles[role]
        errors = []
        calls: list[LLMResponse] = []
        for provider in chain:
            retries = list(self.retry_delays)
            invalid = 0
            while True:
                try:
                    resp = provider.complete_json(request)
                    calls.append(resp)
                    data = schema.model_validate(json.loads(_strip_fences(resp.content)))
                    breaker.ok(provider)
                    _count(provider.name, "ok")
                    if provider is not primary:
                        _count(provider.name, "fallback")
                    return Result(data=data, provider=resp.provider, model=resp.model,
                                  fallback=provider is not primary, calls=calls)
                except (json.JSONDecodeError, ValidationError) as exc:
                    errors.append(f"{provider.name}: невалидный ответ ({exc.__class__.__name__})")
                    log.warning("invalid JSON from %s (attempt %s)", provider.name, invalid + 1)
                    invalid += 1
                    _count(provider.name, "invalid_json")
                    if invalid >= 2:  # одна повторная попытка на невалидный JSON
                        break
                except ProviderError as exc:
                    errors.append(str(exc))
                    log.warning("provider error: %s", exc)
                    _count(provider.name, f"error_{exc.kind}")
                    if exc.kind in TRANSIENT and retries:
                        _count(provider.name, "retry")
                        time.sleep(retries.pop(0))
                        continue
                    if exc.kind in TRANSIENT:
                        breaker.failed(provider)
                    break
        raise RouterError("; ".join(errors), calls)


def _strip_fences(content: str) -> str:
    s = content.strip()
    if s.startswith("```"):
        s = s.split("\n", 1)[1] if "\n" in s else s
        s = s.rsplit("```", 1)[0]
    return s
