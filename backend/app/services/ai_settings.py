"""Настройки ИИ организации: свои провайдеры и модели, цены, бюджет, лимиты и учёт расхода.

Если организация ничего не настроила, работает конфиг сервера (HRA_AI_CONFIG_PATH или мок).
Деньги считаются в рублях по ценам, которые администратор указал для каждой модели:
у провайдеров разные тарифы, и сервер их не угадывает.
"""
import ipaddress
import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from urllib.parse import urlparse

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import keystore, netguard
from ..ai.base import LLMResponse, Provider, ProviderError
from ..ai.gigachat import GigaChatProvider
from ..ai.openai_compat import OpenAICompatibleProvider
from ..ai.router import ROLES, AIRouter
from ..config import get_settings
from ..models import AIProvider, AISettings, AIUsage, Job

log = logging.getLogger(__name__)

# economy — обе задачи на быстрой модели; balanced — быстрая для требований, сильная для отчёта;
# quality — обе задачи на сильной модели; screening — схема Б: быстрая модель оценивает всех,
# сильная пишет отчёт только тем, кого быстрая не отсеяла («не подходит»).
PRESETS = ("economy", "balanced", "quality", "screening")


class LimitError(Exception):
    """Бюджет или дневной лимит исчерпан. Текст показывается пользователю."""


# ---------- Адрес провайдера ----------

def check_base_url(url: str) -> str:
    """Адрес OpenAI-совместимого API. По умолчанию только https и только публичные адреса:
    иначе через настройки ИИ можно было бы обращаться к внутренним сервисам сервера."""
    if any(ch == "\\" or ch.isspace() or not ch.isprintable() for ch in url.strip()):
        # Разные разборщики адресов по-разному понимают «\» и пробелы: такой адрес мог бы пройти проверку
        # с одним хостом, а запрос уйти на другой.
        raise ValueError("Адрес содержит недопустимые символы")
    u = urlparse(url.strip())
    if u.scheme not in ("https", "http") or not u.hostname:
        raise ValueError("Адрес должен начинаться с https://")
    if u.username or u.password:
        raise ValueError("Ключ указывается в отдельном поле, а не в адресе")
    if get_settings().ai_allow_private_hosts:
        return url.strip().rstrip("/")
    if u.scheme != "https":
        raise ValueError("Нужен адрес https://. Для своего сервера по http администратор сервера включает HRA_AI_ALLOW_PRIVATE_HOSTS")
    try:
        # Имя хоста разрешается в IP: «https://2130706433/» и домены с A-записью 127.0.0.1 тоже внутренние.
        netguard.check_public_url(url)
    except netguard.PrivateAddressError as exc:
        raise ValueError(str(exc)) from None
    return url.strip().rstrip("/")


# ---------- Настройки и маршрутизатор ----------

def get_settings_row(db: Session, org: str) -> AISettings | None:
    return db.scalar(select(AISettings).where(AISettings.organization_id == org))


def ensure_settings_row(db: Session, org: str) -> AISettings:
    """Настройки ИИ организации; если их ещё нет — создать со значениями по умолчанию."""
    row = get_settings_row(db, org)
    if row is None:
        row = AISettings(organization_id=org, preset="balanced", roles={}, prices={},
                         monthly_budget=0, user_daily_limit=0, warn_percent=80)
        db.add(row)
        db.flush()
    return row


def provider_for(p: AIProvider, model: str) -> OpenAICompatibleProvider:
    try:
        key = keystore.decrypt(p.api_key_enc) if p.api_key_enc else None
    except keystore.SecretError as exc:
        raise ProviderError(f"{p.name}: {exc}", kind="key") from exc
    opts = p.options or {}
    # Адрес провайдера организации ввёл пользователь: перед каждым запросом он снова проверяется на SSRF
    # (запись DNS могла смениться после сохранения). Конфиг сервера (HRA_AI_CONFIG_PATH) не проверяется.
    guard = not get_settings().ai_allow_private_hosts
    if (p.kind or "openai_compatible") == "gigachat":
        return GigaChatProvider(name=p.name, base_url=p.base_url, model=model, auth_key=key,
                                scope=opts.get("scope") or "GIGACHAT_API_PERS", json_mode=bool(p.json_mode),
                                max_concurrency=p.max_concurrency or 4, guard_private=guard)
    headers = {}
    if opts.get("folder_id"):
        # Yandex AI Studio: каталог, в котором тарифицируются запросы.
        headers["OpenAI-Project"] = opts["folder_id"]
    return OpenAICompatibleProvider(name=p.name, base_url=p.base_url, model=model, api_key=key,
                                    json_mode=bool(p.json_mode), max_concurrency=p.max_concurrency or 4,
                                    extra_headers=headers or None, guard_private=guard)


# Пользователю показываем только готовые формулировки: текст исключения может содержать лишнее.
FAILURE_TEXT = {
    "auth": "Провайдер отклонил ключ (401/403). Проверьте ключ и права сервисного аккаунта.",
    "not_found": "Адрес API или модель не найдены (404). Проверьте адрес и название модели.",
    "rate_limit": "Провайдер ограничил частоту запросов (429). Попробуйте позже.",
    "server": "У провайдера сбой (5xx). Обычно это проходит само; если нет — назначьте резервную модель.",
    "timeout": "Провайдер не ответил вовремя. Проверьте сеть или попробуйте позже.",
    "network": "Не удалось соединиться с провайдером. Проверьте адрес API и доступ сервера в интернет.",
    "key": "Сохранённый ключ не расшифровывается: возможно, на сервере сменился HRA_SECRET_KEY. Введите ключ заново.",
    "policy": "Провайдер зарубежный, а политика организации — «только РФ».",
    "blocked": "Адрес провайдера ведёт во внутреннюю сеть сервера: это запрещено настройками сервера "
               "(HRA_AI_ALLOW_PRIVATE_HOSTS).",
    "other": "Провайдер недоступен или ответил ошибкой. Проверьте адрес API и сеть сервера.",
}


def provider_error_text(exc: ProviderError) -> str:
    return FAILURE_TEXT.get(exc.kind, FAILURE_TEXT["other"])


# ---------- Регион провайдера и политика ПДн ----------

POLICIES = ("ru_only", "any")
REGIONS = ("ru", "foreign")
RU_HOST_MARKS = ("yandex", "cloud.ru", "sber", "gigachat", "giga.chat", "selectel", "mts", "vk.com", "vkcloud", ".ru")


def guess_region(base_url: str) -> str:
    """Регион по адресу: российские облака и свои серверы — «ru», остальное — «foreign».
    Администратор может поправить вручную."""
    host = (urlparse(base_url).hostname or "").lower()
    if not host or host == "localhost" or host.endswith((".local", ".localhost", ".internal")):
        return "ru"
    try:
        if not ipaddress.ip_address(host).is_global:
            return "ru"
    except ValueError:
        pass
    return "ru" if any(m in host for m in RU_HOST_MARKS) else "foreign"


def policy_allows(st: AISettings | None, p: AIProvider) -> bool:
    policy = (st.pd_policy if st is not None else None) or "ru_only"
    return policy == "any" or (p.region or "ru") == "ru"


def org_roles(db: Session, org: str, st: AISettings | None = None,
              strict: bool = False) -> dict[str, tuple[AIProvider, str]]:
    """Роли, которые организация настроила на свои провайдеры: {role: (provider, model)}.
    strict — если все назначенные провайдеры запрещены политикой, ошибка вместо тихого перехода на конфиг сервера."""
    st = st or get_settings_row(db, org)
    if st is None or not st.roles:
        return {}
    providers = {p.id: p for p in db.scalars(select(AIProvider).where(AIProvider.organization_id == org))}
    out = {}
    for role in ROLES:
        r = (st.roles or {}).get(role) or {}
        p = providers.get(r.get("provider_id", ""))
        if p is not None and r.get("model"):
            if not policy_allows(st, p):
                # Резюме — персональные данные: при политике «только РФ» зарубежный провайдер не получает ничего,
                # даже если роль ему назначили до смены политики.
                log.warning("role %s skipped: provider %s is foreign and policy is ru_only", role, p.name)
                continue
            out[role] = (p, r["model"])
    if "fast" not in out and "strong" not in out:
        if strict and ((st.roles or {}).get("fast") or (st.roles or {}).get("strong")):
            raise ProviderError("Назначенные модели работают у зарубежных провайдеров, а политика организации — "
                                "«только РФ». Назначьте российского провайдера в настройках ИИ", kind="policy")
        return {}
    # Одна настроенная основная роль обслуживает обе задачи.
    out.setdefault("fast", out.get("strong") or out["fast"])
    out.setdefault("strong", out["fast"])
    if st.preset == "economy":
        out["strong"] = out["fast"]
    elif st.preset == "quality":
        out["fast"] = out["strong"]
    return out


def org_router(db: Session, org: str) -> AIRouter | None:
    """Маршрутизатор на провайдерах организации или None, если работает конфиг сервера."""
    roles = org_roles(db, org, strict=True)
    if not roles:
        return None
    built: dict[tuple[str, str], OpenAICompatibleProvider] = {}
    out: dict[str, Provider] = {}
    unhealthy: set[int] = set()
    for role, (p, model) in roles.items():
        key = (p.id, model)
        if key not in built:
            built[key] = provider_for(p, model)
            if p.status == "down":
                unhealthy.add(id(built[key]))
        out[role] = built[key]
    return AIRouter(out, unhealthy=unhealthy)


# ---------- Цены и учёт ----------

def cost_of(prices: dict, model: str, tokens_in: int, tokens_out: int) -> float:
    p = (prices or {}).get(model) or {}
    return round((tokens_in * float(p.get("in", 0)) + tokens_out * float(p.get("out", 0))) / 1_000_000, 4)


def record_usage(db: Session, org: str, calls: list[LLMResponse], task: str,
                 user_id: str | None = None, candidate_id: str | None = None) -> float:
    st = get_settings_row(db, org)
    prices = st.prices if st else {}
    total = 0.0
    for r in calls:
        cost = cost_of(prices, r.model, r.tokens_in, r.tokens_out)
        total += cost
        db.add(AIUsage(organization_id=org, user_id=user_id, candidate_id=candidate_id, task=task,
                       provider=r.provider, model=r.model, tokens_in=r.tokens_in, tokens_out=r.tokens_out, cost=cost))
    return total


def month_start(now: datetime | None = None) -> datetime:
    now = now or datetime.now(UTC)
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def month_spent(db: Session, org: str) -> float:
    v = db.scalar(select(func.coalesce(func.sum(AIUsage.cost), 0.0))
                  .where(AIUsage.organization_id == org, AIUsage.created_at >= month_start()))
    return round(float(v or 0), 2)


def analyses_started_24h(db: Session, org: str, user_id: str) -> int:
    """Сколько анализов пользователь запустил за последние 24 часа (загрузки и повторы)."""
    since = datetime.now(UTC) - timedelta(hours=24)
    rows = db.scalars(select(Job.payload).where(Job.organization_id == org, Job.kind == "analyze_candidate",
                                                Job.created_at >= since)).all()
    return sum(1 for p in rows if (p or {}).get("user_id") == user_id)


@dataclass
class BudgetStatus:
    spent: float
    budget: int
    percent: int | None
    warn: bool
    exceeded: bool
    warn_percent: int
    user_daily_limit: int
    used_24h: int

    @property
    def remaining_24h(self) -> int | None:
        return None if not self.user_daily_limit else max(0, self.user_daily_limit - self.used_24h)


def budget_status(db: Session, org: str, user_id: str | None = None) -> BudgetStatus:
    st = get_settings_row(db, org)
    budget = st.monthly_budget if st else 0
    warn_percent = st.warn_percent if st else 80
    spent = month_spent(db, org)
    percent = round(100 * spent / budget) if budget else None
    return BudgetStatus(
        spent=spent, budget=budget, percent=percent, warn_percent=warn_percent,
        warn=bool(budget) and spent >= budget * warn_percent / 100, exceeded=bool(budget) and spent >= budget,
        user_daily_limit=st.user_daily_limit if st else 0,
        used_24h=analyses_started_24h(db, org, user_id) if user_id else 0,
    )


def ensure_budget(db: Session, org: str) -> None:
    b = budget_status(db, org)
    if b.exceeded:
        raise LimitError(f"Месячный бюджет на ИИ исчерпан ({b.spent:.0f} из {b.budget} ₽). "
                         "Владелец может увеличить его в настройках ИИ.")


def allowed_analyses(db: Session, org: str, user_id: str, wanted: int) -> int:
    """Сколько из wanted анализов можно запустить сейчас: учитывает бюджет и дневной лимит."""
    ensure_budget(db, org)
    b = budget_status(db, org, user_id)
    left = b.remaining_24h
    return wanted if left is None else min(wanted, left)


LIMIT_MESSAGE = "Дневной лимит анализов исчерпан: не больше {n} за 24 часа на пользователя."
