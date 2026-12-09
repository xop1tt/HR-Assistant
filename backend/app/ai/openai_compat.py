"""Адаптер для любого OpenAI-совместимого API (Cloud.ru Foundation Models,
Yandex AI Studio, vLLM и т. п.). Ключ берётся из переменной окружения,
имя которой задано в конфиге сервера, или из настроек организации
(там он хранится зашифрованным): сами ключи в репозитории не хранятся."""
import os

import httpx

from .base import LLMRequest, LLMResponse, ProviderError


class OpenAICompatibleProvider:
    def __init__(self, name: str, base_url: str, model: str, api_key_env: str | None = None,
                 timeout: float = 120.0, json_mode: bool = True, extra_headers: dict | None = None,
                 api_key: str | None = None):
        self.name = name
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.api_key_env = api_key_env
        self.timeout = timeout
        self.json_mode = json_mode
        self.extra_headers = extra_headers or {}
        self.api_key = api_key

    def complete_json(self, request: LLMRequest) -> LLMResponse:
        key = self.api_key or (os.environ.get(self.api_key_env, "") if self.api_key_env else "")
        if self.api_key_env and not key:
            raise ProviderError(f"{self.name}: не задана переменная окружения {self.api_key_env}")
        headers = {"Content-Type": "application/json", **self.extra_headers}
        if key:
            headers["Authorization"] = f"Bearer {key}"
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
            resp = httpx.post(f"{self.base_url}/chat/completions", json=body, headers=headers, timeout=self.timeout)
            resp.raise_for_status()
            data = resp.json()
            content = data["choices"][0]["message"]["content"]
            usage = data.get("usage") or {}
            tokens_in, tokens_out = int(usage.get("prompt_tokens") or 0), int(usage.get("completion_tokens") or 0)
        except httpx.HTTPStatusError as exc:
            # Тело ответа не пересказываем: в нём может быть что угодно с чужого адреса.
            code = exc.response.status_code
            kind = {401: "auth", 403: "auth", 404: "not_found", 429: "rate_limit"}.get(code, "other")
            raise ProviderError(f"{self.name}: HTTP {code}", kind=kind) from exc
        except (httpx.HTTPError, KeyError, IndexError, ValueError, TypeError) as exc:
            raise ProviderError(f"{self.name}: {exc.__class__.__name__}") from exc
        return LLMResponse(content=content, provider=self.name, model=self.model,
                           tokens_in=tokens_in, tokens_out=tokens_out)
