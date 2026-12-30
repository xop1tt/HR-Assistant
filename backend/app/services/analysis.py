"""Анализ кандидата: обезличенный текст + требования → провайдер-слой → отчёт."""
import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import lru_cache

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..ai import prompts
from ..ai.base import LLMRequest, ProviderError
from ..ai.router import NO_MODEL, AIRouter, RouterError
from ..ai.schemas import CandidateAnalysis, ChatAnswer, ExtractedRequirements, RequirementCheck, VacancySummaryAI
from ..config import get_settings
from ..i18n import current, tr
from ..models import Analysis, Candidate

# Предел символов обезличенного резюме в запросе к модели: защита от патологического ввода
# (дамп на сотни страниц) — он раздул бы токены и уперся бы в окно модели. ~20 тыс. токенов:
# даже длинное CV проходит целиком, режется только явно ненормальный текст.
RESUME_MODEL_CHARS = 60000

log = logging.getLogger(__name__)

WEIGHTS = {"must": 2.0, "nice": 1.0}
# «Нет данных» даёт половину веса: отсутствие данных не равно отсутствию навыка.
# «Заявлено» (упомянуто без подтверждения) — 0.75: выше, чем нет данных, ниже подтверждённого.
STATUS_VALUE = {"yes": 1.0, "claimed": 0.75, "unknown": 0.5, "no": 0.0}


@lru_cache
def get_router() -> AIRouter:
    """Маршрутизатор из конфига сервера: для организаций без своих настроек ИИ."""
    return AIRouter.from_config(get_settings().ai_config_path, demo=get_settings().ai_demo)


def router_for(db: Session | None, org: str | None) -> AIRouter:
    from . import ai_settings

    if db is not None and org:
        r = ai_settings.org_router(db, org)
        if r is not None:
            return r
    return get_router()


def _run(db: Session | None, org: str | None, router: AIRouter, role: str, request: LLMRequest, schema,
         user_id: str | None = None, candidate_id: str | None = None):
    """Вызов модели с учётом расхода: токены пишутся и при успехе, и при сбое."""
    from . import ai_settings

    try:
        res = router.run(role, request, schema)
    except RouterError as exc:
        if db is not None and org and exc.calls:
            ai_settings.record_usage(db, org, exc.calls, request.task, user_id, candidate_id)
            db.commit()
        raise
    if db is not None and org:
        ai_settings.record_usage(db, org, res.calls, request.task, user_id, candidate_id)
    return res


def requirements_hash(requirements) -> str:
    """Отпечаток набора требований: меняется при правке текста, типа или порядка."""
    import hashlib
    import json

    data = [[r.text, r.kind] for r in requirements]
    return hashlib.sha256(json.dumps(data, ensure_ascii=False).encode()).hexdigest()


def extract_requirements(description: str, router: AIRouter | None = None, db: Session | None = None,
                         org: str | None = None, user_id: str | None = None) -> ExtractedRequirements:
    router = router or router_for(db, org)
    req = LLMRequest(
        task="extract_requirements", system=prompts.localized(prompts.EXTRACT_SYSTEM),
        user=prompts.extract_user(description), payload={"description": description},
    )
    return _run(db, org, router, "fast", req, ExtractedRequirements, user_id=user_id).data


def score(requirements: list[dict], checks: dict[str, str]) -> tuple[int, str]:
    """Итоговый балл и рекомендация считаются на сервере по статусам — одинаково для всех моделей."""
    def w(r: dict) -> float:
        return WEIGHTS[r["kind"]] * (r.get("weight") or 1)

    total = sum(w(r) for r in requirements)
    if not total:
        return 0, "mid"
    got = sum(w(r) * STATUS_VALUE[checks.get(r["id"], "unknown")] for r in requirements)
    value = round(100 * got / total)
    must_failed = any(r["kind"] == "must" and checks.get(r["id"]) == "no" for r in requirements)
    if must_failed or value < 50:
        rec = "bad"
    elif value >= 75:
        rec = "good"
    else:
        rec = "mid"
    return value, rec


def normalize_checks(result: CandidateAnalysis, requirements: list[dict]) -> CandidateAnalysis:
    """Ровно одна проверка на требование; лишние id отбрасываются, недостающие — unknown."""
    known = {r["id"] for r in requirements}
    by_id = {}
    for q in result.interview_questions:
        if q.requirement_id not in known:
            q.requirement_id = None
    for c in result.requirements:
        if c.requirement_id in known and c.requirement_id not in by_id:
            if c.status == "unknown":
                c.evidence = ""
            by_id[c.requirement_id] = c
    fixed = []
    for r in requirements:
        check = by_id.get(r["id"])
        if check is None:
            check = RequirementCheck(requirement_id=r["id"], status="unknown", comment=tr("Модель не дала оценку."))
        fixed.append(check)
    result.requirements = fixed
    return result


def input_hash(router: AIRouter, role: str, request: LLMRequest) -> str:
    """Отпечаток входа модели: промпт, модель и версия промпта. Одинаковый вход — одинаковый отчёт."""
    import hashlib
    import json

    p = router.roles.get(role)
    if p is None:
        raise ProviderError(NO_MODEL, kind="no_model")
    data = [prompts.PROMPT_VERSION, p.name, getattr(p, "base_url", ""), p.model, request.system, request.user]
    return hashlib.sha256(json.dumps(data, ensure_ascii=False).encode()).hexdigest()


def cached_analysis(db: Session, org: str, key: str) -> Analysis | None:
    return db.scalar(select(Analysis).where(Analysis.organization_id == org, Analysis.input_hash == key)
                     .order_by(Analysis.created_at.desc()).limit(1))


@dataclass
class Report:
    """Отчёт одной модели по кандидату, ещё не сохранённый."""
    result: dict
    score: int
    recommendation: str
    provider: str
    model: str
    prompt_version: str
    input_hash: str
    cached: bool = False


def _request(candidate: Candidate) -> tuple[list[dict], LLMRequest]:
    vacancy = candidate.vacancy
    requirements = [{"id": r.id, "text": r.text, "kind": r.kind} for r in vacancy.requirements]
    resume = candidate.anonymized_text[:RESUME_MODEL_CHARS]
    return requirements, LLMRequest(
        task="analyze_candidate",
        system=prompts.localized(prompts.ANALYZE_SYSTEM),
        user=prompts.analyze_user(vacancy.title, requirements, resume),
        payload={"requirements": requirements, "resume_text": resume},
    )


def weighted(vacancy) -> list[dict]:
    return [{"id": r.id, "kind": r.kind, "weight": r.weight or 1} for r in vacancy.requirements]


def score_result(vacancy, result: dict) -> tuple[int, str]:
    checks = {c["requirement_id"]: c["status"] for c in (result or {}).get("requirements", [])}
    return score(weighted(vacancy), checks)


def rescore_vacancy(vacancy) -> int:
    """Пересчитать балл последних анализов после смены важности требований. Анализы по старым
    формулировкам не трогаются: они устарели и пересчитываются моделью."""
    expected = requirements_hash(vacancy.requirements)
    n = 0
    for cand in vacancy.candidates:
        a = cand.latest_analysis
        if a is None or a.requirements_hash != expected:
            continue
        value, rec = score_result(vacancy, a.result)
        if (value, rec) != (a.score, a.recommendation):
            a.score, a.recommendation = value, rec
            n += 1
    return n


def model_report(db: Session, candidate: Candidate, router: AIRouter, role: str, user_id: str | None = None,
                 fresh: bool = False) -> Report:
    """Отчёт модели роли role. Тот же вход уже был — отчёт берётся из прошлого анализа без вызова модели
    (кроме fresh=True — явного повторного анализа)."""
    requirements, request = _request(candidate)
    key = input_hash(router, role, request)
    prev = None if fresh else cached_analysis(db, candidate.organization_id, key)
    if prev is not None:
        result = {k: v for k, v in (prev.result or {}).items() if k not in ("meta", "second_opinion")}
        value, rec = score_result(candidate.vacancy, result)
        return Report(result=result, score=value, recommendation=rec, provider=prev.provider,
                      model=prev.model, prompt_version=prev.prompt_version, input_hash=key, cached=True)
    res = _run(db, candidate.organization_id, router, role, request, CandidateAnalysis,
               user_id=user_id, candidate_id=candidate.id)
    data = normalize_checks(res.data, requirements)
    value, rec = score(weighted(candidate.vacancy), {c.requirement_id: c.status for c in data.requirements})
    return Report(result={**data.model_dump(), "_fallback": res.fallback}, score=value, recommendation=rec,
                  provider=res.provider, model=res.model, prompt_version=prompts.PROMPT_VERSION, input_hash=key)


def screening_enabled(db: Session | None, org: str, router: AIRouter) -> bool:
    """Двухэтапный анализ включён и у быстрой и сильной ролей разные модели (иначе второй этап — повтор)."""
    from . import ai_settings

    st = ai_settings.get_settings_row(db, org) if db is not None else None
    if st is None or st.preset != "screening":
        return False
    fast, strong = router.roles.get("fast"), router.roles.get("strong")
    return fast is not None and strong is not None and (fast.name, fast.model) != (strong.name, strong.model)


def _store(db: Session, candidate: Candidate, rep: Report, meta: dict) -> Analysis:
    result = dict(rep.result)
    fallback = bool(result.pop("_fallback", False))
    # meta — служебные сведения о запуске: резервная модель, кэш, этап двухэтапного анализа.
    meta = {"fallback": fallback, **meta}
    if rep.cached:
        meta["cached"] = True
    analysis = Analysis(
        organization_id=candidate.organization_id, candidate_id=candidate.id, result={**result, "meta": meta},
        score=rep.score, recommendation=rep.recommendation, provider=rep.provider, model=rep.model,
        prompt_version=rep.prompt_version, requirements_hash=requirements_hash(candidate.vacancy.requirements),
        input_hash=rep.input_hash,
    )
    db.add(analysis)
    return analysis


def analyze_candidate(db: Session, candidate: Candidate, router: AIRouter | None = None,
                      user_id: str | None = None, fresh: bool = False, full: bool = False) -> Analysis:
    """fresh=True — модель вызывается заново, даже если такой вход уже был.
    full=True — сразу полный отчёт сильной моделью, даже при двухэтапном анализе."""
    org = candidate.organization_id
    router = router or router_for(db, org)
    if full or not screening_enabled(db, org, router):
        return _store(db, candidate, model_report(db, candidate, router, "strong", user_id, fresh), {"stage": "full"})
    # Схема Б: быстрая модель оценивает всех, сильная пишет отчёт только тем, кто прошёл отсев.
    screen = model_report(db, candidate, router, "fast", user_id, fresh)
    if screen.recommendation == "bad":
        return _store(db, candidate, screen, {"stage": "screen"})
    full_rep = model_report(db, candidate, router, "strong", user_id, fresh)
    return _store(db, candidate, full_rep, {"stage": "full", "screen": {
        "score": screen.score, "recommendation": screen.recommendation, "model": screen.model}})


# ---------- Сводка по вакансии ----------

SUMMARY_MAX = 40  # кандидатов в одном запросе: лучшие по баллу


def summary_pool(vacancy) -> list[tuple[Candidate, Analysis]]:
    expected = requirements_hash(vacancy.requirements)
    pool = [(c, c.latest_analysis) for c in vacancy.candidates
            if c.status == "done" and c.latest_analysis is not None and c.latest_analysis.requirements_hash == expected]
    pool.sort(key=lambda x: -x[1].score)
    return pool[:SUMMARY_MAX]


def summary_basis(vacancy) -> str:
    """Отпечаток того, по чему писалась сводка: требования и анализы кандидатов. Изменился — сводка устарела."""
    import hashlib

    data = requirements_hash(vacancy.requirements) + "|" + ",".join(sorted(a.id for _, a in summary_pool(vacancy)))
    data += "|" + ",".join(f"{r.id}:{r.weight or 1}" for r in vacancy.requirements)
    return hashlib.sha256(data.encode()).hexdigest()


class SummaryError(Exception):
    """Сводку сделать нельзя: текст показывается пользователю."""


def summarize_vacancy(db: Session, vacancy, user_id: str | None = None) -> dict:
    """Короткая сводка ИИ по пулу. В модель уходят только метки К1…, баллы, статусы и сводки анализов
    (они уже написаны по обезличенным резюме), без имён и файлов."""
    pool = summary_pool(vacancy)
    if len(pool) < 2:
        raise SummaryError("Для сводки нужно хотя бы два проанализированных кандидата по текущим требованиям")
    prefix = "C" if current() == "en" else "К"
    labels = {f"{prefix}{i + 1}": c.id for i, (c, _) in enumerate(pool)}
    requirements = [{"id": r.id, "text": r.text, "kind": r.kind, "weight": r.weight or 1} for r in vacancy.requirements]
    cands = [{"label": f"{prefix}{i + 1}", "score": a.score, "recommendation": a.recommendation,
              "statuses": {x["requirement_id"]: x["status"] for x in (a.result or {}).get("requirements", [])},
              "summary": (a.result or {}).get("summary", "")[:600]}
             for i, (_, a) in enumerate(pool)]
    request = LLMRequest(task="summarize_vacancy", system=prompts.localized(prompts.SUMMARY_SYSTEM),
                         user=prompts.summary_user(vacancy.title, requirements, cands),
                         payload={"requirements": requirements, "candidates": cands}, max_tokens=1500)
    router = router_for(db, vacancy.organization_id)
    res = _run(db, vacancy.organization_id, router, "strong", request, VacancySummaryAI, user_id=user_id)
    data = res.data
    leaders = [{"candidate_id": labels[x.candidate], "label": x.candidate, "why": x.why}
               for x in data.leaders if x.candidate in labels][:3]
    out = {"summary": data.summary, "leaders": leaders, "gaps": data.gaps, "advice": data.advice,
           "labels": labels, "count": len(pool), "basis": summary_basis(vacancy),
           "provider": res.provider, "model": res.model, "created_at": datetime.now(UTC).isoformat()}
    vacancy.ai_summary = out
    return out


class ChatError(Exception):
    """Спросить модель по этому резюме нельзя: текст показывается пользователю."""


CHAT_HISTORY = 10    # сколько прошлых сообщений модель видит как контекст
CHAT_KEEP = 200      # сколько сообщений хранится у кандидата


def chat_candidate(db: Session, candidate: Candidate, question: str, user) -> list[dict]:
    """Вопрос рекрутера модели об одном резюме. В модель уходят вакансия, итог анализа и обезличенный
    текст; имя, контакты и файл — нет. Вопрос и ответ сохраняются в candidate.chat."""
    if not candidate.anonymized_text.strip():
        raise ChatError("Текст резюме ещё не извлечён: спросить модель пока не о чем")
    vacancy = candidate.vacancy
    requirements = [{"id": r.id, "text": r.text, "kind": r.kind} for r in vacancy.requirements]
    a = candidate.latest_analysis
    analysis = None
    if a is not None:
        res = a.result or {}
        analysis = {"score": a.score, "recommendation": a.recommendation, "summary": res.get("summary", ""),
                    "statuses": {x["requirement_id"]: x["status"] for x in res.get("requirements", [])}}
    history = [{"role": m["role"], "text": m["text"]} for m in (candidate.chat or [])][-CHAT_HISTORY:]
    resume = candidate.anonymized_text[:RESUME_MODEL_CHARS]
    request = LLMRequest(task="chat_candidate", system=prompts.localized(prompts.CHAT_SYSTEM),
                         user=prompts.chat_user(vacancy.title, requirements, analysis, resume,
                                                history, question),
                         payload={"question": question, "resume_text": resume},
                         temperature=0.3, max_tokens=1500)
    router = router_for(db, candidate.organization_id)
    res = _run(db, candidate.organization_id, router, "strong", request, ChatAnswer,
               user_id=user.id, candidate_id=candidate.id)
    now = datetime.now(UTC).isoformat()
    chat = [
        *(candidate.chat or []),
        {"role": "user", "text": question, "at": now, "author": user.name or user.email},
        {"role": "assistant", "text": res.data.answer.strip(), "at": now, "model": res.model},
    ]
    candidate.chat = chat[-CHAT_KEEP:]  # новый list: JSON-колонка видит изменение
    return candidate.chat


class SecondOpinionError(Exception):
    """Второе мнение получить нельзя: текст показывается пользователю."""


def second_opinion(db: Session, candidate: Candidate, user_id: str | None = None) -> dict:
    """Отчёт другой модели по тому же резюме и сравнение статусов требований с основным анализом.
    Сохраняется в result["second_opinion"] последнего анализа; основная оценка не меняется."""
    a = candidate.latest_analysis
    if a is None:
        raise SecondOpinionError("Сначала нужен основной анализ")
    router = router_for(db, candidate.organization_id)
    role = next((r for r in ("fallback", "strong", "fast") if (p := router.roles.get(r)) is not None
                 and (p.name, p.model) != (a.provider, a.model)), None)
    if role is None:
        raise SecondOpinionError("Для второго мнения нужна другая модель: назначьте резервную модель в настройках ИИ")
    rep = model_report(db, candidate, router, role, user_id)
    main = {c["requirement_id"]: c["status"] for c in (a.result or {}).get("requirements", [])}
    other = {c["requirement_id"]: c for c in rep.result.get("requirements", [])}
    diffs = [{"requirement_id": rid, "main": st, "other": other[rid]["status"], "comment": other[rid].get("comment", ""),
              "evidence": other[rid].get("evidence", "")}
             for rid, st in main.items() if rid in other and other[rid]["status"] != st]
    opinion = {
        "provider": rep.provider, "model": rep.model, "score": rep.score, "recommendation": rep.recommendation,
        "summary": rep.result.get("summary", ""), "diffs": diffs, "agree": rep.recommendation == a.recommendation,
        "created_at": datetime.now(UTC).isoformat(),
    }
    a.result = {**a.result, "second_opinion": opinion}  # новый dict: JSON-колонка видит изменение
    return opinion


def run_analysis_job(org_id: str, payload: dict) -> None:
    """Обработчик задачи analyze_candidate. Ошибка пробрасывается: очередь повторит задачу."""
    from ..db import close_session, open_session
    from . import ai_settings

    db = open_session(org_id)
    try:
        cand = db.get(Candidate, payload["candidate_id"])
        if cand is None or cand.organization_id != org_id:
            return
        try:
            ai_settings.ensure_budget(db, org_id)
        except ai_settings.LimitError as exc:
            # Повтор не поможет до нового месяца или увеличения бюджета: сразу показываем причину.
            cand.status, cand.error = "error", str(exc)
            db.commit()
            return
        cand.status, cand.error = "processing", ""
        db.commit()
        try:
            analyze_candidate(db, cand, user_id=payload.get("user_id"), fresh=bool(payload.get("fresh")),
                              full=bool(payload.get("full")))
        except ProviderError as exc:
            if exc.kind not in ("policy", "no_model"):
                raise
            # Политика ПДн или отсутствие модели не изменятся от повтора: показываем причину сразу.
            db.rollback()
            cand.status, cand.error = "error", str(exc)
            db.commit()
            return
        cand.status = "done"
        db.commit()
    finally:
        close_session(db)


def mark_analysis_failed(org_id: str, payload: dict, error: str) -> None:
    from ..db import close_session, open_session

    db = open_session(org_id)
    try:
        cand = db.get(Candidate, payload["candidate_id"])
        if cand is not None and cand.organization_id == org_id:
            cand.status = "error"
            cand.error = "Не удалось проанализировать резюме: модель недоступна или вернула некорректный ответ."
            log.warning("analysis failed for %s: %s", cand.id, error)
            db.commit()
    finally:
        close_session(db)
