"""AI Provider Layer: роли моделей, выбор провайдера, резерв, валидация JSON.

Роли (вариант B из исследования):
  fast     — дешёвая модель для структурирования (извлечение требований);
  strong   — сильная модель для отчёта по кандидату;
  fallback — резервный провайдер, если основной недоступен или вернул мусор.
"""
import json
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import TypeVar

from pydantic import BaseModel, ValidationError

from .base import LLMRequest, LLMResponse, Provider, ProviderError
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


class AIRouter:
    def __init__(self, roles: dict[str, Provider]):
        self.roles = roles

    @classmethod
    def from_config(cls, path: Path | None) -> "AIRouter":
        if not path or not Path(path).exists():
            mock = MockProvider()
            return cls({role: mock for role in ROLES})
        cfg = json.loads(Path(path).read_text(encoding="utf-8"))
        providers = {p["name"]: build_provider(p) for p in cfg["providers"]}
        roles = {role: providers[cfg["roles"][role]] for role in ROLES if cfg["roles"].get(role)}
        if "fast" not in roles or "strong" not in roles:
            raise ValueError("В конфиге ИИ нужны роли fast и strong")
        return cls(roles)

    def describe(self) -> dict:
        return {role: {"provider": p.name, "model": p.model} for role, p in self.roles.items()}

    def run(self, role: str, request: LLMRequest, schema: type[T]) -> Result:
        chain: list[Provider] = [self.roles[role]]
        fb = self.roles.get("fallback")
        if fb is not None and fb is not chain[0]:
            chain.append(fb)
        errors = []
        calls: list[LLMResponse] = []
        for provider in chain:
            for attempt in range(2):  # одна повторная попытка на невалидный JSON
                try:
                    resp = provider.complete_json(request)
                    calls.append(resp)
                    data = schema.model_validate(json.loads(_strip_fences(resp.content)))
                    return Result(data=data, provider=resp.provider, model=resp.model,
                                  fallback=provider is not chain[0], calls=calls)
                except (json.JSONDecodeError, ValidationError) as exc:
                    errors.append(f"{provider.name}: невалидный ответ ({exc.__class__.__name__})")
                    log.warning("invalid JSON from %s (attempt %s)", provider.name, attempt + 1)
                except ProviderError as exc:
                    errors.append(str(exc))
                    log.warning("provider error: %s", exc)
                    break
        raise RouterError("; ".join(errors), calls)


def _strip_fences(content: str) -> str:
    s = content.strip()
    if s.startswith("```"):
        s = s.split("\n", 1)[1] if "\n" in s else s
        s = s.rsplit("```", 1)[0]
    return s
