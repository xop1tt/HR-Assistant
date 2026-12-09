"""Анализ кандидата: обезличенный текст + требования → провайдер-слой → отчёт."""
import logging
from functools import lru_cache

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..ai import prompts
from ..ai.base import LLMRequest, ProviderError
from ..ai.router import AIRouter, RouterError
from ..ai.schemas import CandidateAnalysis, ExtractedRequirements, RequirementCheck
from ..config import get_settings
from ..models import Analysis, Candidate

log = logging.getLogger(__name__)

WEIGHTS = {"must": 2.0, "nice": 1.0}
# «Нет данных» даёт половину веса: отсутствие данных не равно отсутствию навыка.
# «Заявлено» (упомянуто без подтверждения) — 0.75: выше, чем нет данных, ниже подтверждённого.
STATUS_VALUE = {"yes": 1.0, "claimed": 0.75, "unknown": 0.5, "no": 0.0}


@lru_cache
def get_router() -> AIRouter:
    """Маршрутизатор из конфига сервера: для организаций без своих настроек ИИ."""
    return AIRouter.from_config(get_settings().ai_config_path)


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
        task="extract_requirements", system=prompts.EXTRACT_SYSTEM,
        user=prompts.extract_user(description), payload={"description": description},
    )
    return _run(db, org, router, "fast", req, ExtractedRequirements, user_id=user_id).data


def score(requirements: list[dict], checks: dict[str, str]) -> tuple[int, str]:
    """Итоговый балл и рекомендация считаются на сервере по статусам — одинаково для всех моделей."""
    total = sum(WEIGHTS[r["kind"]] for r in requirements)
    if not total:
        return 0, "mid"
    got = sum(WEIGHTS[r["kind"]] * STATUS_VALUE[checks.get(r["id"], "unknown")] for r in requirements)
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
        c = by_id.get(r["id"])
        if c is None:
            c = RequirementCheck(requirement_id=r["id"], status="unknown", comment="Модель не дала оценку.")
        fixed.append(c)
    result.requirements = fixed
    return result


def input_hash(router: AIRouter, role: str, request: LLMRequest) -> str:
    """Отпечаток входа модели: промпт, модель и версия промпта. Одинаковый вход — одинаковый отчёт."""
    import hashlib
    import json

    p = router.roles[role]
    data = [prompts.PROMPT_VERSION, p.name, getattr(p, "base_url", ""), p.model, request.system, request.user]
    return hashlib.sha256(json.dumps(data, ensure_ascii=False).encode()).hexdigest()


def cached_analysis(db: Session, org: str, key: str) -> Analysis | None:
    return db.scalar(select(Analysis).where(Analysis.organization_id == org, Analysis.input_hash == key)
                     .order_by(Analysis.created_at.desc()).limit(1))


def analyze_candidate(db: Session, candidate: Candidate, router: AIRouter | None = None,
                      user_id: str | None = None, fresh: bool = False) -> Analysis:
    """fresh=True — явный повторный анализ: модель вызывается заново, даже если такой вход уже был."""
    router = router or router_for(db, candidate.organization_id)
    vacancy = candidate.vacancy
    requirements = [{"id": r.id, "text": r.text, "kind": r.kind} for r in vacancy.requirements]
    request = LLMRequest(
        task="analyze_candidate",
        system=prompts.ANALYZE_SYSTEM,
        user=prompts.analyze_user(vacancy.title, requirements, candidate.anonymized_text),
        payload={"requirements": requirements, "resume_text": candidate.anonymized_text},
    )
    key = input_hash(router, "strong", request)
    prev = None if fresh else cached_analysis(db, candidate.organization_id, key)
    if prev is not None:
        # Тот же текст, те же требования, та же модель: отчёт берётся из прошлого анализа без вызова модели.
        analysis = Analysis(
            organization_id=candidate.organization_id, candidate_id=candidate.id,
            result={**prev.result, "meta": {**(prev.result or {}).get("meta", {}), "cached": True}},
            score=prev.score, recommendation=prev.recommendation, provider=prev.provider, model=prev.model,
            prompt_version=prev.prompt_version, requirements_hash=requirements_hash(vacancy.requirements),
            input_hash=key,
        )
        db.add(analysis)
        return analysis
    res = _run(db, candidate.organization_id, router, "strong", request, CandidateAnalysis,
               user_id=user_id, candidate_id=candidate.id)
    data = normalize_checks(res.data, requirements)
    value, rec = score(requirements, {c.requirement_id: c.status for c in data.requirements})
    analysis = Analysis(
        organization_id=candidate.organization_id, candidate_id=candidate.id,
        # meta — служебные сведения о запуске: ответил ли резервный провайдер.
        result={**data.model_dump(), "meta": {"fallback": res.fallback}}, score=value, recommendation=rec,
        provider=res.provider, model=res.model, prompt_version=prompts.PROMPT_VERSION,
        requirements_hash=requirements_hash(vacancy.requirements), input_hash=key,
    )
    db.add(analysis)
    return analysis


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
            analyze_candidate(db, cand, user_id=payload.get("user_id"), fresh=bool(payload.get("fresh")))
        except ProviderError as exc:
            if exc.kind != "policy":
                raise
            # Политика ПДн не изменится от повтора: показываем причину сразу.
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
