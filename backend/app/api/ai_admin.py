"""Настройки ИИ организации (владелец): провайдеры и ключи, модели по ролям, цены, бюджет, лимиты, расход."""
import logging
import re
from collections import defaultdict
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select

from .. import keystore
from ..ai import catalog, gigachat, pricing
from ..ai.base import LLMRequest, ProviderError
from ..ai.router import ROLES
from ..audit import audit
from ..config import get_settings
from ..i18n import tr
from ..models import AIProvider, AISettings, AIUsage, User
from ..services import ai_settings as svc
from ..services import analysis as analysis_service
from .deps import Ctx, admin_ctx, ctx

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/ai")


class ProviderOut(BaseModel):
    id: str
    name: str
    base_url: str
    kind: str
    template: str
    options: dict
    key_hint: str
    has_key: bool
    region: str
    max_concurrency: int
    json_mode: bool
    # ok / down / unknown — по последней фоновой проверке.
    status: str
    status_error: str
    checked_at: datetime | None


FOLDER_RE = re.compile(r"^[a-z0-9]{1,64}$")


class ProviderOptions(BaseModel):
    # GigaChat: область доступа (тип договора).
    scope: str = ""
    # Yandex AI Studio: каталог, в котором тарифицируются запросы.
    folder_id: str = ""

    @field_validator("scope")
    @classmethod
    def _scope(cls, v: str) -> str:
        if v and v not in gigachat.SCOPES:
            raise ValueError("Неизвестный тип доступа GigaChat")
        return v

    @field_validator("folder_id")
    @classmethod
    def _folder(cls, v: str) -> str:
        v = v.strip()
        if v and not FOLDER_RE.match(v):
            raise ValueError("Идентификатор каталога: строчные латинские буквы и цифры")
        return v


class ProviderIn(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    base_url: str = Field(min_length=8, max_length=512)
    kind: str = "openai_compatible"
    template: str = ""
    options: ProviderOptions = ProviderOptions()
    # Пустая строка при изменении — оставить прежний ключ.
    api_key: str = Field(default="", max_length=4096)
    # Пусто — определить по адресу.
    region: str = ""
    max_concurrency: int = Field(default=4, ge=1, le=64)
    json_mode: bool = True

    @field_validator("region")
    @classmethod
    def _region(cls, v: str) -> str:
        if v and v not in svc.REGIONS:
            raise ValueError("Регион: ru или foreign")
        return v

    @field_validator("kind")
    @classmethod
    def _kind(cls, v: str) -> str:
        if v not in catalog.KINDS:
            raise ValueError("Тип подключения: openai_compatible или gigachat")
        return v

    @field_validator("template")
    @classmethod
    def _template(cls, v: str) -> str:
        if v and v not in catalog.BY_ID:
            raise ValueError("Неизвестный шаблон провайдера")
        return v

    def clean_options(self) -> dict:
        """Только параметры, которые относятся к типу подключения."""
        if self.kind == "gigachat":
            return {"scope": self.options.scope or "GIGACHAT_API_PERS"}
        return {"folder_id": self.options.folder_id} if self.options.folder_id else {}


class RoleIn(BaseModel):
    provider_id: str = Field(max_length=32)
    model: str = Field(min_length=1, max_length=128)


class PriceIn(BaseModel):
    # Рубли за 1 млн токенов.
    in_: float = Field(default=0, ge=0, le=1_000_000, alias="in")
    out: float = Field(default=0, ge=0, le=1_000_000)

    model_config = {"populate_by_name": True}


class SettingsIn(BaseModel):
    preset: str = "balanced"
    roles: dict[str, RoleIn | None] = {}
    prices: dict[str, PriceIn] = {}
    monthly_budget: int = Field(default=0, ge=0, le=100_000_000)
    user_daily_limit: int = Field(default=0, ge=0, le=100_000)
    warn_percent: int = Field(default=80, ge=1, le=100)
    pd_policy: str = "ru_only"

    @field_validator("pd_policy")
    @classmethod
    def _policy(cls, v: str) -> str:
        if v not in svc.POLICIES:
            raise ValueError("Политика: ru_only или any")
        return v

    @field_validator("preset")
    @classmethod
    def _preset(cls, v: str) -> str:
        if v not in svc.PRESETS:
            raise ValueError("Неизвестный пресет")
        return v

    @field_validator("roles")
    @classmethod
    def _roles(cls, v: dict) -> dict:
        if set(v) - set(ROLES):
            raise ValueError("Роли: fast, strong, fallback")
        return v


class SettingsOut(BaseModel):
    providers: list[ProviderOut]
    preset: str
    roles: dict[str, dict]
    prices: dict[str, dict]
    monthly_budget: int
    user_daily_limit: int
    warn_percent: int
    pd_policy: str
    # Ключи можно сохранять: на сервере задан HRA_SECRET_KEY.
    secret_ready: bool
    # organization — работают свои провайдеры; server — конфиг сервера.
    source: str
    server_roles: dict[str, dict]


class BudgetOut(BaseModel):
    spent: float
    budget: int
    percent: int | None
    warn: bool
    exceeded: bool
    warn_percent: int
    user_daily_limit: int
    used_24h: int


def _provider_out(p: AIProvider) -> ProviderOut:
    return ProviderOut(id=p.id, name=p.name, base_url=p.base_url, kind=p.kind or "openai_compatible",
                       template=p.template or "", options=p.options or {}, key_hint=p.key_hint, has_key=bool(p.api_key_enc),
                       region=p.region or "ru", max_concurrency=p.max_concurrency or 4, json_mode=bool(p.json_mode),
                       status=p.status or "unknown", status_error=p.status_error or "", checked_at=p.checked_at)


def _settings_out(c: Ctx) -> SettingsOut:
    st = svc.get_settings_row(c.db, c.org)
    providers = c.db.scalars(select(AIProvider).where(AIProvider.organization_id == c.org)
                             .order_by(AIProvider.created_at)).all()
    return SettingsOut(
        providers=[_provider_out(p) for p in providers],
        preset=st.preset if st else "economy", roles=st.roles if st else {}, prices=st.prices if st else {},
        monthly_budget=st.monthly_budget if st else 0, user_daily_limit=st.user_daily_limit if st else 0,
        warn_percent=st.warn_percent if st else 80, pd_policy=(st.pd_policy if st else None) or "ru_only",
        secret_ready=keystore.available(),
        source="organization" if svc.org_roles(c.db, c.org, st) else "server",
        server_roles=analysis_service.get_router().describe(),
    )


def _get_provider(c: Ctx, provider_id: str) -> AIProvider:
    p = c.db.get(AIProvider, provider_id)
    if p is None or p.organization_id != c.org:
        raise HTTPException(404, "Провайдер не найден")
    return p


def _set_key(p: AIProvider, key: str) -> None:
    key = key.strip()
    if not key:
        return
    try:
        p.api_key_enc = keystore.encrypt(key)
    except keystore.SecretError as exc:
        raise HTTPException(409, str(exc)) from exc
    p.key_hint = key[-4:] if len(key) >= 12 else ""


def _url(value: str) -> str:
    try:
        return svc.check_base_url(value)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/settings", response_model=SettingsOut)
def get_ai_settings(c: Annotated[Ctx, Depends(admin_ctx)]):
    return _settings_out(c)


@router.get("/pricing")
def get_ai_pricing(c: Annotated[Ctx, Depends(admin_ctx)]):
    """Примерная стоимость одного запроса: справочно по провайдерам и конкретнее по моделям,
    которые выбрала организация. Цены приблизительные, сверены pricing.CHECKED."""
    st = svc.get_settings_row(c.db, c.org)
    prices = (st.prices if st else {}) or {}

    def resolve(model: str) -> dict:
        entered = prices.get(model) or {}
        pin, pout = float(entered.get("in") or 0), float(entered.get("out") or 0)
        if pin or pout:  # оба нуля — цену не вводили; один ноль — бесплатно, как и в «Расходе» (cost_of)
            return {"in": pin, "out": pout, "source": "entered"}
        ref = pricing.reference_match(model)
        if ref:
            return {"in": ref["in"], "out": ref["out"], "source": "reference"}
        return {"in": 0.0, "out": 0.0, "source": "unknown"}

    preset = st.preset if st else "economy"
    analysis_role = "fast" if preset == "economy" else "strong"
    selected, seen = [], set()
    for role in ("fast", "strong"):
        model = (((st.roles if st else {}) or {}).get(role) or {}).get("model")
        if not model or model in seen:
            continue
        seen.add(model)
        p = resolve(model)
        selected.append({"role": role, "model": model, "in": p["in"], "out": p["out"],
                         "source": p["source"],
                         "costs": pricing.request_cost(p) if p["source"] != "unknown" else None})

    reference = [{**r, "costs": pricing.request_cost({"in": r["in"], "out": r["out"]})}
                 for r in pricing.REFERENCE]
    return {"checked": pricing.CHECKED, "approximate": True, "preset": preset,
            "analysis_role": analysis_role, "requests": pricing.REQUEST_TYPES,
            "reference": reference, "selected": selected}


@router.put("/settings", response_model=SettingsOut)
def put_ai_settings(body: SettingsIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    st = svc.ensure_settings_row(c.db, c.org)
    own = {p.id: p for p in c.db.scalars(select(AIProvider).where(AIProvider.organization_id == c.org))}
    roles = {}
    for role, r in body.roles.items():
        if r is None:
            continue
        if r.provider_id not in own:
            raise HTTPException(422, "Провайдер для роли не найден")
        if body.pd_policy == "ru_only" and own[r.provider_id].region == "foreign":
            raise HTTPException(422, f"«{own[r.provider_id].name}» — зарубежный провайдер. При политике «только РФ» "
                                     "резюме туда не отправляются: выберите российского провайдера или смените политику")
        roles[role] = {"provider_id": r.provider_id, "model": r.model.strip()}
    st.preset, st.roles, st.pd_policy = body.preset, roles, body.pd_policy
    st.prices = {m.strip(): {"in": p.in_, "out": p.out} for m, p in body.prices.items() if m.strip()}
    st.monthly_budget, st.user_daily_limit, st.warn_percent = body.monthly_budget, body.user_daily_limit, body.warn_percent
    audit(c.db, c.org, c.user.id, "ai.settings", "organization", c.org, preset=body.preset,
          monthly_budget=body.monthly_budget, user_daily_limit=body.user_daily_limit,
          roles={k: v["model"] for k, v in roles.items()}, pd_policy=body.pd_policy)
    c.db.commit()
    return _settings_out(c)


@router.post("/providers", response_model=ProviderOut, status_code=201)
def add_provider(body: ProviderIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    url = _url(body.base_url)
    p = AIProvider(organization_id=c.org, name=body.name.strip(), base_url=url, api_key_enc="", key_hint="",
                   kind=body.kind, template=body.template, options=body.clean_options(),
                   region=body.region or svc.guess_region(url), max_concurrency=body.max_concurrency,
                   json_mode=body.json_mode, status="unknown")
    _set_key(p, body.api_key)
    c.db.add(p)
    c.db.flush()
    audit(c.db, c.org, c.user.id, "ai.provider_add", "ai_provider", p.id, name=p.name, base_url=p.base_url,
          kind=p.kind, template=p.template)
    c.db.commit()
    return _provider_out(p)


@router.put("/providers/{provider_id}", response_model=ProviderOut)
def update_provider(provider_id: str, body: ProviderIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    p = _get_provider(c, provider_id)
    url = _url(body.base_url)
    region = body.region or svc.guess_region(url)
    st = svc.get_settings_row(c.db, c.org)
    if region == "foreign" and st is not None and (st.pd_policy or "ru_only") == "ru_only" \
            and any((r or {}).get("provider_id") == p.id for r in (st.roles or {}).values()):
        raise HTTPException(409, "Провайдер назначен на роль, а политика организации — «только РФ»: "
                                 "сначала смените политику или назначьте роль другому провайдеру")
    options = body.clean_options()
    if url != p.base_url or body.api_key.strip() or body.kind != (p.kind or "openai_compatible") \
            or options != (p.options or {}):
        p.status, p.status_error, p.checked_at = "unknown", "", None
    p.name, p.base_url, p.region = body.name.strip(), url, region
    p.kind, p.options = body.kind, options
    if body.template:
        p.template = body.template
    p.max_concurrency, p.json_mode = body.max_concurrency, body.json_mode
    _set_key(p, body.api_key)
    # Сам ключ в журнал не попадает, только факт замены.
    audit(c.db, c.org, c.user.id, "ai.provider_update", "ai_provider", p.id, name=p.name, base_url=p.base_url,
          key_changed=bool(body.api_key.strip()), region=p.region)
    c.db.commit()
    return _provider_out(p)


@router.delete("/providers/{provider_id}", status_code=204)
def delete_provider(provider_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    p = _get_provider(c, provider_id)
    st = svc.get_settings_row(c.db, c.org)
    if st and any((r or {}).get("provider_id") == p.id for r in (st.roles or {}).values()):
        raise HTTPException(409, "Провайдер назначен на роль: сначала выберите для неё другой")
    c.db.delete(p)
    audit(c.db, c.org, c.user.id, "ai.provider_delete", "ai_provider", provider_id, name=p.name)
    c.db.commit()
    return Response(status_code=204)


TEST_FAILURES = svc.FAILURE_TEXT


@router.get("/catalog")
def get_catalog(_c: Annotated[Ctx, Depends(admin_ctx)]):
    """Шаблоны провайдеров для формы «Добавить провайдера» и что разрешено на этом сервере."""
    s = get_settings()
    return {"templates": catalog.templates(s.local_mode), "private_hosts": bool(s.ai_allow_private_hosts),
            "ca_bundle": bool(s.ai_ca_bundle), "secret_ready": keystore.available()}


@router.get("/providers/{provider_id}/models")
def list_provider_models(provider_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Модели, которые провайдер отдаёт по этому ключу. Пустой список — вводить вручную."""
    p = _get_provider(c, provider_id)
    try:
        models = svc.provider_for(p, "").list_models()
    except ProviderError as exc:
        log.info("AI provider models failed: %s", exc)
        return {"ok": False, "models": [], "message": svc.provider_error_text(exc)}
    folder = (p.options or {}).get("folder_id")
    if folder:
        # YandexGPT: в списке короткие имена, а в запрос идёт gpt://<каталог>/<модель>/latest.
        models = [catalog.yandex_model_uri(m, folder) for m in models]
    return {"ok": True, "models": models,
            "message": "" if models else "Провайдер не отдаёт список моделей: введите название вручную"}


class TestIn(BaseModel):
    model: str = Field(min_length=1, max_length=128)


@router.post("/providers/{provider_id}/test")
def test_provider(provider_id: str, body: TestIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Короткий запрос к модели: проверить адрес, ключ и название модели до назначения на роль."""
    p = _get_provider(c, provider_id)
    req = LLMRequest(task="test", system="Ответь JSON-объектом {\"ok\": true}.", user="Проверка связи.", max_tokens=20)
    try:
        resp = svc.provider_for(p, body.model.strip()).complete_json(req)
    except ProviderError as exc:
        log.info("AI provider test failed: %s", exc)
        if exc.kind != "rate_limit":
            p.status, p.status_error, p.checked_at = "down", svc.provider_error_text(exc), datetime.now(UTC)
            c.db.commit()
        return {"ok": False, "message": svc.provider_error_text(exc)}
    p.status, p.status_error, p.checked_at = "ok", "", datetime.now(UTC)
    svc.record_usage(c.db, c.org, [resp], "test", c.user.id)
    c.db.commit()
    return {"ok": True, "message": f"Модель ответила, токенов: {resp.tokens_in + resp.tokens_out}"}


FOLDER_IN_TEXT = re.compile(r"\b(b1g[a-z0-9]{10,61})\b")


def folder_from(text: str) -> str:
    """Код каталога Яндекс Облака: сам код или адрес страницы AI Studio, в котором он есть."""
    text = (text or "").strip()
    if FOLDER_RE.match(text):
        return text
    m = FOLDER_IN_TEXT.search(text.lower())
    return m.group(1) if m else text


BAD_URL = ("Этот адрес не подходит. Нужен адрес вида https://…/v1. Адрес внутри сети компании или на http "
           "работает, только если администратор сервера включил HRA_AI_ALLOW_PRIVATE_HOSTS.")


class QuickConnectIn(BaseModel):
    template: str = Field(min_length=1, max_length=32)
    api_key: str = Field(default="", max_length=4096)
    options: dict[str, str] = {}
    # Для своего сервера и «Другого сервиса»; для облачных провайдеров адрес берётся из шаблона.
    base_url: str = Field(default="", max_length=512)
    name: str = Field(default="", max_length=64)
    # Сразу назначить модели этого провайдера на анализ резюме.
    use_now: bool = True


def _unique_name(c: Ctx, base: str) -> str:
    taken = set(c.db.scalars(select(AIProvider.name).where(AIProvider.organization_id == c.org)))
    name, i = base, 2
    while name in taken:
        name, i = f"{base} {i}", i + 1
    return name[:64]


def _try_model(p: AIProvider, model: str) -> tuple[bool, str]:
    req = LLMRequest(task="test", system="Ответь JSON-объектом {\"ok\": true}.", user="Проверка связи.", max_tokens=20)
    try:
        svc.provider_for(p, model).complete_json(req)
    except ProviderError as exc:
        log.info("AI quick connect test failed: %s", exc)
        return False, svc.provider_error_text(exc)
    return True, ""


class _ConnectError(Exception):
    """Подключить не получилось: какое поле формы поправить и что показать человеку."""

    def __init__(self, field: str, message: str):
        super().__init__(message)
        self.field, self.message = field, message


def _connect_key(body: QuickConnectIn, tpl: dict) -> str:
    key = body.api_key.strip()
    if tpl.get("needs_key", True) and not key:
        raise _ConnectError("key", "Вставьте ключ: без него провайдер не ответит.")
    if key and not keystore.available():
        raise _ConnectError("key", "Ключ негде хранить: на сервере не задан HRA_SECRET_KEY. "
                                   "Его задаёт тот, кто устанавливал сервер.")
    return key


def _connect_url(body: QuickConnectIn, tpl: dict) -> str:
    # Адрес из «Для опытных», иначе — из шаблона.
    raw = body.base_url.strip() or tpl["base_url"]
    if not raw:
        raise _ConnectError("url", "Укажите адрес сервиса: его даёт сам сервис или администратор.")
    try:
        return svc.check_base_url(raw)
    except ValueError:
        # Текст исключения в ответ не отдаём: только готовая формулировка.
        raise _ConnectError("url", BAD_URL) from None


def _connect_options(body: QuickConnectIn, tpl: dict) -> dict:
    options: dict = {}
    if tpl["kind"] == "gigachat":
        scope = body.options.get("scope") or tpl["options"]["scope"]["default"]
        if scope not in gigachat.SCOPES:
            raise _ConnectError("scope", "Выберите, кто платит за GigaChat.")
        options["scope"] = scope
    if "folder_id" in tpl.get("options", {}):
        folder = folder_from(body.options.get("folder_id", ""))
        if not FOLDER_RE.match(folder):
            raise _ConnectError("folder_id", "Укажите код каталога: он начинается с b1g.")
        options["folder_id"] = folder
    return options


def _connect_models(p: AIProvider, tpl: dict) -> list[str]:
    """Проверить ключ и адрес списком моделей. 401/403 — неверный ключ; 404 — список не отдаётся, это не ошибка."""
    try:
        return svc.provider_for(p, "").list_models()
    except ProviderError as exc:
        log.info("AI quick connect models failed: %s", exc)
        own = bool(tpl.get("private")) or tpl["id"] == "custom"
        if exc.kind == "auth":
            raise _ConnectError("key", f"{tpl['title']} не принял ключ. Проверьте, что скопировали его целиком.") from None
        if exc.kind in ("network", "timeout") and not own:
            raise _ConnectError("", f"Не удалось связаться с {tpl['title']}. Проверьте интернет "
                                    "и попробуйте ещё раз.") from None
        field = "url" if exc.kind in ("network", "not_found", "timeout") else ""
        raise _ConnectError(field, svc.provider_error_text(exc)) from None


def _connect_working_models(p: AIProvider, picked: dict[str, str]) -> dict[str, str]:
    """Пробный запрос. Если сильная модель недоступна по тарифу, пробуем быструю и берём её для всего."""
    if not picked["strong"]:
        raise _ConnectError("url", "Провайдер не сообщил, какие у него есть модели. "
                                   "Откройте «Для опытных» и впишите название модели вручную.")
    ok, message = _try_model(p, picked["strong"])
    if ok:
        return picked
    if picked["fast"] != picked["strong"] and _try_model(p, picked["fast"])[0]:
        return {**picked, "strong": picked["fast"]}
    raise _ConnectError("key" if "ключ" in message else "", message)


def _use_for_analysis(c: Ctx, st: AISettings, p: AIProvider, picked: dict[str, str], policy: str) -> None:
    """Быстрая и сильная задачи — на новом провайдере. Резервная остаётся как была."""
    roles = dict(st.roles or {})
    roles["fast"] = {"provider_id": p.id, "model": picked["fast"]}
    roles["strong"] = {"provider_id": p.id, "model": picked["strong"]}
    fallback = roles.get("fallback") or {}
    if fallback.get("model") in (picked["fast"], picked["strong"]) and fallback.get("provider_id") == p.id:
        roles.pop("fallback", None)
    st.roles = roles
    st.preset = st.preset or "balanced"
    audit(c.db, c.org, c.user.id, "ai.settings", "organization", c.org, preset=st.preset,
          roles={k: v["model"] for k, v in roles.items()}, pd_policy=policy, quick=True)


@router.post("/quick-connect")
def quick_connect(body: QuickConnectIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Подключить провайдера в один шаг: проверить ключ, выбрать модели, сохранить и сразу начать
    анализировать резюме. Если что-то не так, ничего не сохраняется, а в ответе — понятная причина."""
    tpl = catalog.template(body.template, get_settings().local_mode)
    if tpl is None:
        raise HTTPException(422, "Неизвестный провайдер")
    try:
        return _quick_connect(body, c, tpl)
    except _ConnectError as exc:
        return {"ok": False, "field": exc.field, "message": exc.message}


def _quick_connect(body: QuickConnectIn, c: Ctx, tpl: dict) -> dict:
    key, url, options = _connect_key(body, tpl), _connect_url(body, tpl), _connect_options(body, tpl)
    p = AIProvider(organization_id=c.org, name=_unique_name(c, body.name.strip() or tr(tpl["title"])), base_url=url,
                   api_key_enc="", key_hint="", kind=tpl["kind"], template=tpl["id"], options=options,
                   region=tpl.get("region") or svc.guess_region(url), max_concurrency=4,
                   json_mode=bool(tpl.get("json_mode")), status="unknown")
    _set_key(p, key)

    available = _connect_models(p, tpl)
    picked = catalog.pick_models(tpl, available)
    if options.get("folder_id"):
        picked = {r: catalog.yandex_model_uri(m, options["folder_id"]) for r, m in picked.items()}
        available = [catalog.yandex_model_uri(m, options["folder_id"]) for m in available]
    picked = _connect_working_models(p, picked)

    now = datetime.now(UTC)
    p.status, p.checked_at = "ok", now
    c.db.add(p)
    c.db.flush()
    audit(c.db, c.org, c.user.id, "ai.provider_add", "ai_provider", p.id, name=p.name, base_url=p.base_url,
          kind=p.kind, template=p.template, quick=True)

    st = svc.ensure_settings_row(c.db, c.org)
    policy = st.pd_policy or "ru_only"
    blocked = policy == "ru_only" and p.region == "foreign"
    used = body.use_now and not blocked
    note = ""
    if used:
        _use_for_analysis(c, st, p, picked, policy)
    elif body.use_now:
        note = ("Провайдер добавлен, но резюме ему не отправляются: сейчас разрешены только провайдеры в России. "
                "Это меняется в разделе «Куда можно отправлять резюме».")
    c.db.commit()
    # Все модели провайдера: после подключения можно выбрать любую вместо выбранных программой.
    return {"ok": True, "provider": _provider_out(p).model_dump(mode="json"), "models": picked, "used": used,
            "available": available,
            "message": note or ("Готово: провайдер подключён и уже анализирует резюме." if used
                                else "Готово: провайдер подключён.")}


@router.get("/budget", response_model=BudgetOut)
def get_budget(c: Annotated[Ctx, Depends(ctx)]):
    """Бюджет и личный лимит: видят все, чтобы заранее знать, что анализы скоро остановятся."""
    b = svc.budget_status(c.db, c.org, c.user.id)
    return BudgetOut(**b.__dict__)


@router.get("/usage")
def get_usage(c: Annotated[Ctx, Depends(admin_ctx)], month: str | None = None):
    """Расход за месяц: по моделям, по задачам, по пользователям и по дням."""
    if month:
        try:
            start = datetime.strptime(month, "%Y-%m").replace(tzinfo=UTC)
        except ValueError:
            raise HTTPException(422, "Месяц в формате ГГГГ-ММ") from None
    else:
        start = svc.month_start()
    end = start.replace(year=start.year + 1, month=1) if start.month == 12 else start.replace(month=start.month + 1)
    rows = c.db.scalars(select(AIUsage).where(AIUsage.organization_id == c.org, AIUsage.created_at >= start,
                                              AIUsage.created_at < end)).all()
    names = {u.id: u.name or u.email for u in c.db.scalars(select(User).where(User.organization_id == c.org))}

    def agg(key):
        acc: dict = defaultdict(lambda: {"calls": 0, "tokens_in": 0, "tokens_out": 0, "cost": 0.0})
        for r in rows:
            a = acc[key(r)]
            a["calls"] += 1
            a["tokens_in"] += r.tokens_in
            a["tokens_out"] += r.tokens_out
            a["cost"] += r.cost
        return [{"key": k, **v, "cost": round(v["cost"], 2)} for k, v in sorted(acc.items(), key=lambda kv: -kv[1]["cost"])]

    return {
        "month": start.strftime("%Y-%m"),
        "total": {"calls": len(rows), "tokens_in": sum(r.tokens_in for r in rows),
                  "tokens_out": sum(r.tokens_out for r in rows), "cost": round(sum(r.cost for r in rows), 2)},
        "by_model": agg(lambda r: f"{r.provider} · {r.model}"),
        "by_task": agg(lambda r: r.task),
        "by_user": agg(lambda r: names.get(r.user_id or "", tr("фоновые задачи"))),
        "by_day": sorted(agg(lambda r: r.created_at.strftime("%Y-%m-%d")), key=lambda x: x["key"]),
    }
