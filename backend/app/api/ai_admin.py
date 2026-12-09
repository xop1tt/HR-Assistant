"""Настройки ИИ организации (владелец): провайдеры и ключи, модели по ролям, цены, бюджет, лимиты, расход."""
import logging
from collections import defaultdict
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select

from .. import keystore
from ..ai.base import LLMRequest, ProviderError
from ..ai.router import ROLES
from ..audit import audit
from ..models import AIProvider, AIUsage, User
from ..services import ai_settings as svc
from ..services import analysis as analysis_service
from .deps import Ctx, admin_ctx, ctx

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/ai")


class ProviderOut(BaseModel):
    id: str
    name: str
    base_url: str
    key_hint: str
    has_key: bool


class ProviderIn(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    base_url: str = Field(min_length=8, max_length=512)
    # Пустая строка при изменении — оставить прежний ключ.
    api_key: str = Field(default="", max_length=4096)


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
    return ProviderOut(id=p.id, name=p.name, base_url=p.base_url, key_hint=p.key_hint, has_key=bool(p.api_key_enc))


def _settings_out(c: Ctx) -> SettingsOut:
    st = svc.get_settings_row(c.db, c.org)
    providers = c.db.scalars(select(AIProvider).where(AIProvider.organization_id == c.org)
                             .order_by(AIProvider.created_at)).all()
    return SettingsOut(
        providers=[_provider_out(p) for p in providers],
        preset=st.preset if st else "balanced", roles=st.roles if st else {}, prices=st.prices if st else {},
        monthly_budget=st.monthly_budget if st else 0, user_daily_limit=st.user_daily_limit if st else 0,
        warn_percent=st.warn_percent if st else 80, secret_ready=keystore.available(),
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
        raise HTTPException(409, str(exc))
    p.key_hint = key[-4:] if len(key) >= 12 else ""


def _url(value: str) -> str:
    try:
        return svc.check_base_url(value)
    except ValueError as exc:
        raise HTTPException(422, str(exc))


@router.get("/settings", response_model=SettingsOut)
def get_ai_settings(c: Ctx = Depends(admin_ctx)):
    return _settings_out(c)


@router.put("/settings", response_model=SettingsOut)
def put_ai_settings(body: SettingsIn, c: Ctx = Depends(admin_ctx)):
    st = svc.get_settings_row(c.db, c.org, create=True)
    own = {p.id for p in c.db.scalars(select(AIProvider).where(AIProvider.organization_id == c.org))}
    roles = {}
    for role, r in body.roles.items():
        if r is None:
            continue
        if r.provider_id not in own:
            raise HTTPException(422, "Провайдер для роли не найден")
        roles[role] = {"provider_id": r.provider_id, "model": r.model.strip()}
    st.preset, st.roles = body.preset, roles
    st.prices = {m.strip(): {"in": p.in_, "out": p.out} for m, p in body.prices.items() if m.strip()}
    st.monthly_budget, st.user_daily_limit, st.warn_percent = body.monthly_budget, body.user_daily_limit, body.warn_percent
    audit(c.db, c.org, c.user.id, "ai.settings", "organization", c.org, preset=body.preset,
          monthly_budget=body.monthly_budget, user_daily_limit=body.user_daily_limit,
          roles={k: v["model"] for k, v in roles.items()})
    c.db.commit()
    return _settings_out(c)


@router.post("/providers", response_model=ProviderOut, status_code=201)
def add_provider(body: ProviderIn, c: Ctx = Depends(admin_ctx)):
    p = AIProvider(organization_id=c.org, name=body.name.strip(), base_url=_url(body.base_url), api_key_enc="", key_hint="")
    _set_key(p, body.api_key)
    c.db.add(p)
    c.db.flush()
    audit(c.db, c.org, c.user.id, "ai.provider_add", "ai_provider", p.id, name=p.name, base_url=p.base_url)
    c.db.commit()
    return _provider_out(p)


@router.put("/providers/{provider_id}", response_model=ProviderOut)
def update_provider(provider_id: str, body: ProviderIn, c: Ctx = Depends(admin_ctx)):
    p = _get_provider(c, provider_id)
    p.name, p.base_url = body.name.strip(), _url(body.base_url)
    _set_key(p, body.api_key)
    # Сам ключ в журнал не попадает, только факт замены.
    audit(c.db, c.org, c.user.id, "ai.provider_update", "ai_provider", p.id, name=p.name, base_url=p.base_url,
          key_changed=bool(body.api_key.strip()))
    c.db.commit()
    return _provider_out(p)


@router.delete("/providers/{provider_id}", status_code=204)
def delete_provider(provider_id: str, c: Ctx = Depends(admin_ctx)):
    p = _get_provider(c, provider_id)
    st = svc.get_settings_row(c.db, c.org)
    if st and any((r or {}).get("provider_id") == p.id for r in (st.roles or {}).values()):
        raise HTTPException(409, "Провайдер назначен на роль: сначала выберите для неё другой")
    c.db.delete(p)
    audit(c.db, c.org, c.user.id, "ai.provider_delete", "ai_provider", provider_id, name=p.name)
    c.db.commit()
    return Response(status_code=204)


# Пользователю показываем только готовые формулировки: текст исключения может содержать лишнее.
TEST_FAILURES = {
    "auth": "Провайдер отклонил ключ (401/403). Проверьте ключ и права сервисного аккаунта.",
    "not_found": "Адрес API или модель не найдены (404). Проверьте адрес и название модели.",
    "rate_limit": "Провайдер ограничил частоту запросов (429). Попробуйте позже.",
    "key": "Сохранённый ключ не расшифровывается: возможно, на сервере сменился HRA_SECRET_KEY. Введите ключ заново.",
    "other": "Провайдер недоступен или ответил ошибкой. Проверьте адрес API и сеть сервера.",
}


class TestIn(BaseModel):
    model: str = Field(min_length=1, max_length=128)


@router.post("/providers/{provider_id}/test")
def test_provider(provider_id: str, body: TestIn, c: Ctx = Depends(admin_ctx)):
    """Короткий запрос к модели: проверить адрес, ключ и название модели до назначения на роль."""
    p = _get_provider(c, provider_id)
    req = LLMRequest(task="test", system="Ответь JSON-объектом {\"ok\": true}.", user="Проверка связи.", max_tokens=20)
    try:
        resp = svc._provider(p, body.model.strip()).complete_json(req)
    except ProviderError as exc:
        log.info("AI provider test failed: %s", exc)
        return {"ok": False, "message": TEST_FAILURES.get(exc.kind, TEST_FAILURES["other"])}
    svc.record_usage(c.db, c.org, [resp], "test", c.user.id)
    c.db.commit()
    return {"ok": True, "message": f"Модель ответила, токенов: {resp.tokens_in + resp.tokens_out}"}


@router.get("/budget", response_model=BudgetOut)
def get_budget(c: Ctx = Depends(ctx)):
    """Бюджет и личный лимит: видят все, чтобы заранее знать, что анализы скоро остановятся."""
    b = svc.budget_status(c.db, c.org, c.user.id)
    return BudgetOut(**b.__dict__)


@router.get("/usage")
def get_usage(month: str | None = None, c: Ctx = Depends(admin_ctx)):
    """Расход за месяц: по моделям, по задачам, по пользователям и по дням."""
    if month:
        try:
            start = datetime.strptime(month, "%Y-%m").replace(tzinfo=timezone.utc)
        except ValueError:
            raise HTTPException(422, "Месяц в формате ГГГГ-ММ")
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
        return [{"key": k, **{**v, "cost": round(v["cost"], 2)}} for k, v in sorted(acc.items(), key=lambda kv: -kv[1]["cost"])]

    return {
        "month": start.strftime("%Y-%m"),
        "total": {"calls": len(rows), "tokens_in": sum(r.tokens_in for r in rows),
                  "tokens_out": sum(r.tokens_out for r in rows), "cost": round(sum(r.cost for r in rows), 2)},
        "by_model": agg(lambda r: f"{r.provider} · {r.model}"),
        "by_task": agg(lambda r: r.task),
        "by_user": agg(lambda r: names.get(r.user_id or "", "фоновые задачи")),
        "by_day": sorted(agg(lambda r: r.created_at.strftime("%Y-%m-%d")), key=lambda x: x["key"]),
    }
