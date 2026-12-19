from dataclasses import dataclass, field
from typing import Any, Protocol


class ProviderError(Exception):
    """Сбой провайдера: сеть, лимиты, невалидный ответ. Роутер переключится на резерв.

    kind — категория для показа пользователю: auth, not_found, rate_limit, server, timeout,
    network, key, policy, no_model, other. no_model — модель ИИ не подключена. rate_limit, server, timeout и network — временные: роутер
    повторяет запрос с паузой, прежде чем переключиться на резерв.
    """

    def __init__(self, message: str = "", kind: str = "other"):
        super().__init__(message)
        self.kind = kind


@dataclass
class LLMRequest:
    task: str  # extract_requirements | analyze_candidate
    system: str
    user: str
    # Структурированные входные данные задачи. Реальные провайдеры их не читают
    # (всё уже есть в промпте), мок-провайдер работает по ним без вызова сети.
    payload: dict[str, Any] = field(default_factory=dict)
    temperature: float = 0.1
    max_tokens: int = 4000


@dataclass
class LLMResponse:
    content: str  # JSON-строка
    provider: str
    model: str
    # Токены из ответа API (поле usage). Мок считает их приблизительно.
    tokens_in: int = 0
    tokens_out: int = 0


class Provider(Protocol):
    name: str
    model: str

    def complete_json(self, request: LLMRequest) -> LLMResponse: ...


TRANSIENT = {"rate_limit", "server", "timeout", "network"}
