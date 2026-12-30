import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Annotated, Any
from urllib.parse import quote

from anyio import CapacityLimiter, to_thread
from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.orm import Session, defer, selectinload
from starlette.concurrency import run_in_threadpool

from .. import jobs
from ..ai.base import ProviderError
from ..audit import audit
from ..config import get_settings
from ..db import is_postgres
from ..i18n import tr
from ..models import Analysis, AuditEvent, Candidate, Requirement, Vacancy
from ..services import ai_settings
from ..services import analysis as analysis_service
from ..services.anonymize import anonymize
from ..services.extraction import ExtractionError, extract_text, text_fingerprint
from ..services.quotes import locate_all
from ..services.retention import delete_candidate_data, delete_file
from ..services.zipupload import MAX_FILES, ZIP_MAX_BYTES, ZipError, unpack_zip
from ..services.zipupload import safe_name as _safe_name
from ..storage import get_storage
from . import schemas as s
from .deps import Ctx, admin_ctx, ctx

router = APIRouter(prefix="/api")


def _vacancy(db: Session, org: str, vacancy_id: str) -> Vacancy:
    v = db.get(Vacancy, vacancy_id)
    if v is None or v.organization_id != org:
        raise HTTPException(404, "Вакансия не найдена")
    return v


def _candidate(db: Session, org: str, candidate_id: str) -> Candidate:
    c = db.get(Candidate, candidate_id)
    if c is None or c.organization_id != org:
        raise HTTPException(404, "Кандидат не найден")
    return c


# Поиск имён — чистая работа процессора на Python: больше двух сразу общей скорости не дают, а остальные запросы
# ждут своей очереди к интерпретатору тем дольше, чем больше потоков считают одновременно.
_NAMES_AT_ONCE = CapacityLimiter(2)


async def _without_db[T](c: Ctx, work: Callable[..., T], *args: Any, limiter: CapacityLimiter | None = None) -> T:
    """Долгая работа в пуле потоков; соединение с базой на это время возвращается в пул (commit). Их всего 15,
    а поиск имён и OCR идут от секунд до минут: столько одновременных загрузок останавливали бы всех остальных.
    Обратно соединение берём тоже в пуле потоков: ожидание свободного в цикле событий остановило бы весь сервер."""
    c.db.commit()
    try:
        return await to_thread.run_sync(work, *args, limiter=limiter)
    finally:
        await run_in_threadpool(c.db.connection)


# Поля анализа, которых хватает строке списка кандидатов (без тяжёлого JSON result).
_ANALYSIS_BRIEF = (Analysis.id, Analysis.candidate_id, Analysis.score, Analysis.recommendation,
                   Analysis.requirements_hash, Analysis.created_at)


def _list_candidates(db: Session, org: str, *, vacancy_id: str | None = None, with_result: bool = False,
                     newest_first: bool = False, limit: int | None = None) -> list[Candidate]:
    """Кандидаты для списков одним набором запросов, а не по запросу на каждого кандидата.

    Тексты резюме спискам не нужны и не читаются; анализы подгружаются пачкой (с result — только для матрицы)."""
    analyses = selectinload(Candidate.analyses)
    if not with_result:
        analyses = analyses.load_only(*_ANALYSIS_BRIEF)
    q = (select(Candidate).where(Candidate.organization_id == org)
         .options(defer(Candidate.raw_text), defer(Candidate.anonymized_text), analyses,
                  selectinload(Candidate.vacancy).selectinload(Vacancy.requirements)))
    if vacancy_id is not None:
        q = q.where(Candidate.vacancy_id == vacancy_id)
    q = q.order_by(Candidate.created_at.desc() if newest_first else Candidate.created_at)
    if limit is not None:
        q = q.limit(limit)
    return list(db.scalars(q).all())


def _cand_out(c: Candidate, req_hash: str | None = None) -> s.CandidateOut:
    a = c.latest_analysis
    if a and req_hash is None:
        req_hash = analysis_service.requirements_hash(c.vacancy.requirements)
    stale = a is not None and a.requirements_hash != req_hash
    return s.CandidateOut(
        id=c.id, vacancy_id=c.vacancy_id, file_name=c.file_name, display_name=c.display_name,
        status=c.status, error=c.error, decision=c.decision, decided_at=c.decided_at,
        created_at=c.created_at, score=a.score if a else None, recommendation=a.recommendation if a else None,
        stale=stale, consent=c.consent, source=c.source or "upload", source_url=c.source_url or "",
    )


def _set_requirements(v: Vacancy, items: list[s.RequirementIn]) -> None:
    """Обновить список требований, сохранив id неизменённых формулировок:
    тогда старые анализы по ним остаются сопоставимыми."""
    existing: dict[str, list[Requirement]] = {}
    for r in v.requirements:
        existing.setdefault(r.text.strip(), []).append(r)
    new_list = []
    for i, item in enumerate(items):
        text = item.text.strip()
        reuse = existing.get(text)
        r = reuse.pop(0) if reuse else Requirement(organization_id=v.organization_id, text=text)
        r.kind, r.position, r.weight = item.kind, i, item.weight
        new_list.append(r)
    v.requirements[:] = new_list


@router.get("/ai/status")
def ai_status(c: Annotated[Ctx, Depends(ctx)]):
    own = ai_settings.org_roles(c.db, c.org)
    if own:
        return {"source": "organization", "roles": {r: {"provider": p.name, "model": m} for r, (p, m) in own.items()}}
    return {"source": "server", "roles": analysis_service.get_router().describe()}


def _limit(c: Ctx, wanted: int) -> int:
    """Сколько анализов можно запустить: 409, если исчерпан бюджет организации."""
    try:
        return ai_settings.allowed_analyses(c.db, c.org, c.user.id, wanted)
    except ai_settings.LimitError as exc:
        raise HTTPException(409, str(exc)) from exc


def _limit_message(c: Ctx) -> str:
    st = ai_settings.get_settings_row(c.db, c.org)
    return ai_settings.LIMIT_MESSAGE.format(n=st.user_daily_limit if st else 0)


@router.get("/vacancies", response_model=list[s.VacancySummary])
def list_vacancies(c: Annotated[Ctx, Depends(ctx)]):
    rows = c.db.scalars(
        select(Vacancy).where(Vacancy.organization_id == c.org).order_by(Vacancy.created_at.desc())
        .options(selectinload(Vacancy.candidates).load_only(Candidate.id, Candidate.vacancy_id, Candidate.status,
                                                            Candidate.created_at)
                 .selectinload(Candidate.analyses).load_only(Analysis.id, Analysis.candidate_id,
                                                             Analysis.recommendation, Analysis.created_at)))
    out = []
    for v in rows:
        done = [x for x in v.candidates if x.status == "done"]
        good = [x for x in done if x.latest_analysis and x.latest_analysis.recommendation == "good"]
        out.append(s.VacancySummary(id=v.id, title=v.title, created_at=v.created_at,
                                    candidates_total=len(v.candidates), candidates_done=len(done),
                                    candidates_good=len(good)))
    return out


@router.post("/vacancies/extract-requirements", response_model=s.ExtractOut)
def extract_requirements(body: s.ExtractIn, c: Annotated[Ctx, Depends(ctx)]):
    _limit(c, 0)
    try:
        data = analysis_service.extract_requirements(body.description, db=c.db, org=c.org, user_id=c.user.id)
        c.db.commit()
    except ProviderError as exc:
        if exc.kind in ("policy", "no_model"):
            raise HTTPException(409, str(exc)) from exc
        raise HTTPException(502, "Модель недоступна, попробуйте позже или добавьте требования вручную") from exc
    return s.ExtractOut(requirements=[s.RequirementIn(text=r.text, kind=r.kind) for r in data.requirements])


@router.post("/vacancies", response_model=s.VacancyOut, status_code=201)
def create_vacancy(body: s.VacancyIn, c: Annotated[Ctx, Depends(ctx)]):
    v = Vacancy(organization_id=c.org, title=body.title.strip(), description=body.description)
    c.db.add(v)
    _set_requirements(v, body.requirements)
    c.db.flush()
    audit(c.db, c.org, c.user.id, "vacancy.create", "vacancy", v.id)
    c.db.commit()
    c.db.refresh(v)
    return v


@router.get("/vacancies/{vacancy_id}", response_model=s.VacancyOut)
def get_vacancy(vacancy_id: str, c: Annotated[Ctx, Depends(ctx)]):
    return _vacancy(c.db, c.org, vacancy_id)


@router.patch("/vacancies/{vacancy_id}", response_model=s.VacancyOut)
def update_vacancy(vacancy_id: str, body: s.VacancyPatch, c: Annotated[Ctx, Depends(ctx)]):
    v = _vacancy(c.db, c.org, vacancy_id)
    if body.title is not None:
        v.title = body.title.strip()
    if body.description is not None:
        v.description = body.description
    if body.requirements is not None:
        _set_requirements(v, body.requirements)
        c.db.flush()
        # Важность влияет только на балл: он пересчитывается по сохранённым статусам, без модели.
        analysis_service.rescore_vacancy(v)
    audit(c.db, c.org, c.user.id, "vacancy.update", "vacancy", v.id)
    c.db.commit()
    c.db.refresh(v)
    return v


@router.delete("/vacancies/{vacancy_id}", status_code=204)
def delete_vacancy(vacancy_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Удаляет вакансию со всеми резюме и отчётами: только владелец."""
    v = _vacancy(c.db, c.org, vacancy_id)
    storage = get_storage()
    for x in v.candidates:
        storage.delete(x.storage_key)
    c.db.delete(v)
    audit(c.db, c.org, c.user.id, "vacancy.delete", "vacancy", vacancy_id, candidates=len(v.candidates))
    c.db.commit()
    return Response(status_code=204)


async def _drop_late(c: Ctx, vacancy_id: str, created: list[Candidate], errors: list[s.UploadError]) -> list[Candidate]:
    """Пока разбирались файлы, ту же пачку могла записать вторая загрузка (двойное нажатие): сверяемся ещё раз.
    Две записи в одну вакансию ждут друг друга: в SQLite пишет кто-то один и после сверки до commit нет await, а в PostgreSQL,
    где процессов сервера может быть несколько, вакансия запирается до commit (вставке кандидатов из других мест это не мешает)."""
    if is_postgres(c.db):  # ждать чужую запись — в пуле потоков: в цикле событий ожидание остановило бы весь сервер
        await run_in_threadpool(c.db.execute, select(Vacancy.id).where(Vacancy.id == vacancy_id).with_for_update(key_share=True))
    known = set(c.db.scalars(select(Candidate.text_hash).where(
        Candidate.organization_id == c.org, Candidate.vacancy_id == vacancy_id,
        Candidate.text_hash.in_([x.text_hash for x in created]))))
    late = [x for x in created if x.text_hash in known]
    for x in late:
        created.remove(x)
        errors.append(s.UploadError(file_name=x.file_name, error=f"Это резюме уже загружено ({x.display_name})"))
    return late


@router.post("/vacancies/{vacancy_id}/candidates", response_model=s.UploadOut, status_code=201)
async def upload_candidates(vacancy_id: str, background: BackgroundTasks, files: Annotated[list[UploadFile], File()],
                            c: Annotated[Ctx, Depends(ctx)]):
    v = _vacancy(c.db, c.org, vacancy_id)
    if not v.requirements:
        raise HTTPException(400, "Сначала добавьте требования к вакансии")
    settings = get_settings()
    limit = settings.max_upload_mb * 1024 * 1024
    allowed = _limit(c, MAX_FILES)
    storage = get_storage()
    created: list[Candidate] = []
    errors = []
    seen: dict[str, Candidate] = {}
    items: list[tuple[str, bytes, str]] = []
    for f in files[:MAX_FILES]:
        name = _safe_name(f.filename or "resume")
        if len(items) > MAX_FILES:
            # Лимит уже превышен: следующие файлы и архивы не читаем в память вовсе (сообщение о лимите ниже).
            continue
        data = await f.read(limit + 1)
        if name.lower().endswith(".zip"):
            # Архив может весить больше одного резюме: читаем остаток до лимита архива.
            data += await f.read(ZIP_MAX_BYTES - len(data) + 1)
            try:
                items.extend(unpack_zip(data, MAX_FILES - len(items)))
            except ZipError as exc:
                errors.append(s.UploadError(file_name=name, error=str(exc)))
            continue
        if len(data) > limit:
            errors.append(s.UploadError(file_name=name, error=f"Файл больше {settings.max_upload_mb} МБ"))
            continue
        items.append((name, data, f.content_type or ""))
    if len(files) > MAX_FILES or len(items) > MAX_FILES:
        errors.append(s.UploadError(file_name="…", error=f"За раз можно загрузить не больше {MAX_FILES} резюме"))
    for name, data, content_type in items[:MAX_FILES]:
        if len(created) >= allowed:
            errors.append(s.UploadError(file_name=name, error=_limit_message(c)))
            continue
        if len(data) > limit:
            errors.append(s.UploadError(file_name=name, error=f"Файл больше {settings.max_upload_mb} МБ"))
            continue
        try:
            # Разбор PDF, OCR и DOC — долгая работа процессора: в пуле потоков, а не в цикле событий,
            # иначе пока идёт загрузка пачки резюме, сервер не отвечает остальным пользователям.
            text = await _without_db(c, extract_text, data, name)
        except ExtractionError as exc:
            errors.append(s.UploadError(file_name=name, error=str(exc)))
            continue
        fp = text_fingerprint(text)
        dup = seen.get(fp) or c.db.scalar(select(Candidate).where(
            Candidate.organization_id == c.org, Candidate.vacancy_id == v.id, Candidate.text_hash == fp))
        if dup is not None:
            # Повторная загрузка не стоит ни места, ни запроса к ИИ: кандидат уже есть.
            who = dup.display_name or dup.file_name
            errors.append(s.UploadError(file_name=name, error=f"Это резюме уже загружено ({who})"))
            continue
        anon = await _without_db(c, anonymize, text, limiter=_NAMES_AT_ONCE)
        key = f"{c.org}/{v.id}/{uuid.uuid4().hex}"
        await _without_db(c, storage.put, key, data, content_type)
        # Длины по схеме таблицы: имя из метки «ФИО:» и content_type присылает загружающий,
        # а слишком длинное значение иначе роняет вставку (500) и попадает в журнал ошибкой БД.
        cand = Candidate(organization_id=c.org, vacancy_id=v.id, file_name=name, content_type=content_type[:128],
                         storage_key=key, display_name=(anon.name or name.rsplit(".", 1)[0])[:255],
                         raw_text=text, anonymized_text=anon.text, text_hash=fp, status="uploaded")
        seen[fp] = cand
        created.append(cand)
    # Запись — одной короткой транзакцией после разбора всех файлов: в SQLite она запирает базу. Начатая раньше,
    # она на всё время разбора (сканы — минуты) не давала бы сохранить решение, а вторая загрузка, ожидая
    # замок в цикле событий, останавливала бы весь сервер: освободить замок первой было бы некому.
    late = await _drop_late(c, v.id, created, errors)
    c.db.add_all(created)
    c.db.flush()
    queued = [jobs.enqueue(c.db, c.org, "analyze_candidate", {"candidate_id": x.id, "user_id": c.user.id}) for x in created]
    audit(c.db, c.org, c.user.id, "candidate.upload", "vacancy", v.id, count=len(created))
    c.db.commit()
    jobs.dispatch(background, queued)
    for x in late:
        await run_in_threadpool(delete_file, x.storage_key)
    # _cand_out дочитывает анализы из базы, а соединение после commit уже отдано: брать его снова — тоже не в цикле событий.
    return s.UploadOut(candidates=await run_in_threadpool(lambda: [_cand_out(x) for x in created]), errors=errors)


@router.get("/vacancies/{vacancy_id}/candidates", response_model=list[s.CandidateOut])
def list_candidates(vacancy_id: str, c: Annotated[Ctx, Depends(ctx)]):
    v = _vacancy(c.db, c.org, vacancy_id)
    rh = analysis_service.requirements_hash(v.requirements)
    items = [_cand_out(x, rh) for x in _list_candidates(c.db, c.org, vacancy_id=v.id)]
    return sorted(items, key=lambda x: (x.score is None, -(x.score or 0)))


@router.get("/candidates", response_model=list[s.CandidateListItem])
def all_candidates(c: Annotated[Ctx, Depends(ctx)], limit: int = 1000):
    """Все кандидаты организации по всем вакансиям, сначала новые (раздел «Кандидаты»)."""
    limit = max(1, min(limit, 5000))
    rows = _list_candidates(c.db, c.org, newest_first=True, limit=limit)
    hashes: dict[str, str] = {}
    for x in rows:
        if x.vacancy_id not in hashes:
            hashes[x.vacancy_id] = analysis_service.requirements_hash(x.vacancy.requirements)
    return [s.CandidateListItem(**_cand_out(x, hashes[x.vacancy_id]).model_dump(), vacancy_title=x.vacancy.title)
            for x in rows]


@router.get("/vacancies/{vacancy_id}/matrix", response_model=s.MatrixOut)
def matrix(vacancy_id: str, c: Annotated[Ctx, Depends(ctx)]):
    v = _vacancy(c.db, c.org, vacancy_id)
    rh = analysis_service.requirements_hash(v.requirements)
    rows = []
    for cand in _list_candidates(c.db, c.org, vacancy_id=v.id, with_result=True):
        a = cand.latest_analysis
        checks = {x["requirement_id"]: x for x in (a.result["requirements"] if a else [])}
        cells = [s.MatrixCell(requirement_id=r.id,
                              status=checks.get(r.id, {}).get("status", "unknown" if a else "pending"),
                              evidence=checks.get(r.id, {}).get("evidence", "")) for r in v.requirements]
        rows.append(s.MatrixRow(candidate=_cand_out(cand, rh), cells=cells))
    rows.sort(key=lambda r: (r.candidate.score is None, -(r.candidate.score or 0)))
    return s.MatrixOut(requirements=v.requirements, rows=rows)


# Просмотр карточки кандидата — доступ к персональным данным (152-ФЗ, ст. 19: учёт действий с ПДн).
# Одна запись на человека и кандидата в окне, чтобы обновления экрана не заваливали журнал.
VIEW_AUDIT_WINDOW = timedelta(minutes=30)


def _audit_view(c: Ctx, candidate_id: str) -> None:
    since = datetime.now(UTC) - VIEW_AUDIT_WINDOW
    seen = c.db.scalar(select(AuditEvent.id).where(
        AuditEvent.organization_id == c.org, AuditEvent.user_id == c.user.id, AuditEvent.action == "candidate.view",
        AuditEvent.object_id == candidate_id, AuditEvent.created_at >= since).limit(1))
    if seen is None:
        audit(c.db, c.org, c.user.id, "candidate.view", "candidate", candidate_id)
        c.db.commit()


@lru_cache(maxsize=512)
def _removed_personal_data(raw_text: str) -> tuple[tuple[str, int], ...]:
    """Что убрано из резюме при обезличивании. Обезличивание с поиском имён (Natasha) занимает
    до секунды, а карточку открывают и опрашивают часто, поэтому результат кэшируется по тексту."""
    return tuple(anonymize(raw_text).removed.items())


@router.get("/candidates/{candidate_id}", response_model=s.CandidateDetail)
def get_candidate(candidate_id: str, c: Annotated[Ctx, Depends(ctx)]):
    cand = _candidate(c.db, c.org, candidate_id)
    _audit_view(c, cand.id)
    a = cand.latest_analysis
    return s.CandidateDetail(**_cand_out(cand).model_dump(),
                             analysis=s.AnalysisOut.model_validate(a) if a else None,
                             anonymized_text=cand.anonymized_text,
                             removed_personal_data=dict(_removed_personal_data(cand.raw_text)),
                             evidence_spans=locate_all(cand.anonymized_text, {
                                 x["requirement_id"]: x.get("evidence", "")
                                 for x in (a.result.get("requirements", []) if a else [])
                                 if x.get("status") != "unknown"}))


@router.get("/candidates/{candidate_id}/file")
def candidate_file(candidate_id: str, c: Annotated[Ctx, Depends(ctx)]):
    cand = _candidate(c.db, c.org, candidate_id)
    audit(c.db, c.org, c.user.id, "candidate.download", "candidate", cand.id)
    c.db.commit()
    return Response(get_storage().get(cand.storage_key), media_type="application/octet-stream",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(cand.file_name)}",
                             "X-Content-Type-Options": "nosniff"})


@router.post("/candidates/{candidate_id}/reanalyze", response_model=s.CandidateOut)
def reanalyze(candidate_id: str, background: BackgroundTasks, c: Annotated[Ctx, Depends(ctx)], full: bool = False):
    """full=true — полный отчёт сильной моделью для кандидата, которого двухэтапный анализ оценил только быстрой."""
    cand = _candidate(c.db, c.org, candidate_id)
    if _limit(c, 1) < 1:
        raise HTTPException(429, _limit_message(c))
    cand.status, cand.error = "uploaded", ""
    job = jobs.enqueue(c.db, c.org, "analyze_candidate", {"candidate_id": cand.id, "user_id": c.user.id, "fresh": True, "full": full})
    audit(c.db, c.org, c.user.id, "candidate.reanalyze", "candidate", cand.id, full=full)
    c.db.commit()
    jobs.dispatch(background, [job])
    return _cand_out(cand)


@router.post("/candidates/{candidate_id}/second-opinion", response_model=s.CandidateDetail)
def second_opinion(candidate_id: str, c: Annotated[Ctx, Depends(ctx)]):
    """Отчёт другой модели по тому же резюме: где модели расходятся в статусах требований."""
    cand = _candidate(c.db, c.org, candidate_id)
    if _limit(c, 1) < 1:
        raise HTTPException(429, _limit_message(c))
    try:
        analysis_service.second_opinion(c.db, cand, c.user.id)
    except analysis_service.SecondOpinionError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ProviderError as exc:
        c.db.commit()  # расход токенов уже записан
        if exc.kind in ("policy", "no_model"):
            raise HTTPException(409, str(exc)) from exc
        raise HTTPException(502, "Вторая модель недоступна или ответила некорректно, попробуйте позже") from exc
    audit(c.db, c.org, c.user.id, "candidate.second_opinion", "candidate", cand.id)
    c.db.commit()
    c.db.refresh(cand)
    return get_candidate(candidate_id, c)


@router.get("/candidates/{candidate_id}/chat", response_model=list[s.ChatMessage])
def get_chat(candidate_id: str, c: Annotated[Ctx, Depends(ctx)]):
    """Переписка с моделью по этому резюме (общая для всех, кто видит кандидата)."""
    return _candidate(c.db, c.org, candidate_id).chat or []


@router.post("/candidates/{candidate_id}/chat", response_model=list[s.ChatMessage])
def ask_chat(candidate_id: str, body: s.ChatIn, c: Annotated[Ctx, Depends(ctx)]):
    cand = _candidate(c.db, c.org, candidate_id)
    question = body.message.strip()
    if not question:
        raise HTTPException(422, "Напишите вопрос")
    _limit(c, 0)  # бюджет организации; дневной лимит пользователя считает анализы резюме
    try:
        chat = analysis_service.chat_candidate(c.db, cand, question, c.user)
    except analysis_service.ChatError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ProviderError as exc:
        c.db.commit()  # расход токенов уже записан
        if exc.kind in ("policy", "no_model"):
            raise HTTPException(409, str(exc)) from exc
        raise HTTPException(502, "Модель недоступна или ответила некорректно, попробуйте позже") from exc
    # В журнал — только факт вопроса, без текста: он может содержать сведения о кандидате.
    audit(c.db, c.org, c.user.id, "candidate.chat", "candidate", cand.id)
    c.db.commit()
    return chat


@router.delete("/candidates/{candidate_id}/chat", status_code=204)
def clear_chat(candidate_id: str, c: Annotated[Ctx, Depends(ctx)]):
    cand = _candidate(c.db, c.org, candidate_id)
    cand.chat = None
    audit(c.db, c.org, c.user.id, "candidate.chat_clear", "candidate", cand.id)
    c.db.commit()
    return Response(status_code=204)


@router.put("/candidates/{candidate_id}/decision", response_model=s.CandidateOut)
def set_decision(candidate_id: str, body: s.DecisionIn, c: Annotated[Ctx, Depends(ctx)]):
    cand = _candidate(c.db, c.org, candidate_id)
    cand.decision = body.decision
    cand.decided_at = datetime.now(UTC) if body.decision else None
    cand.decided_by = c.user.id if body.decision else None
    a = cand.latest_analysis
    extra = {}
    if body.decision == "reject" and body.reason:
        extra = {"reason": body.reason, **({"comment": body.comment.strip()} if body.comment.strip() else {})}
    audit(c.db, c.org, c.user.id, "candidate.decision", "candidate", cand.id, decision=body.decision,
          ai_recommendation=a.recommendation if a else None, **extra)
    c.db.commit()
    return _cand_out(cand)


@router.delete("/candidates/{candidate_id}", status_code=204)
def delete_candidate(candidate_id: str, c: Annotated[Ctx, Depends(ctx)]):
    cand = _candidate(c.db, c.org, candidate_id)
    delete_candidate_data(c.db, cand, c.user.id, "удалено пользователем")
    c.db.commit()
    return Response(status_code=204)


@router.put("/candidates/{candidate_id}/consent", response_model=s.CandidateOut | None)
def set_consent(candidate_id: str, body: s.ConsentIn, c: Annotated[Ctx, Depends(ctx)]):
    """Отзыв согласия = удаление всех данных кандидата (152-ФЗ, ст. 9 ч. 2, ст. 21 ч. 5)."""
    cand = _candidate(c.db, c.org, candidate_id)
    if body.consent == "withdrawn":
        delete_candidate_data(c.db, cand, c.user.id, "кандидат отозвал согласие")
        c.db.commit()
        return None
    cand.consent = body.consent
    cand.consent_at = datetime.now(UTC) if body.consent == "given" else None
    audit(c.db, c.org, c.user.id, "candidate.consent", "candidate", cand.id, consent=body.consent)
    c.db.commit()
    return _cand_out(cand)


@router.get("/candidates/{candidate_id}/export")
def export_candidate(candidate_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Все данные, которые хранятся о кандидате: для ответа на запрос субъекта ПДн. Только владелец."""
    cand = _candidate(c.db, c.org, candidate_id)
    audit(c.db, c.org, c.user.id, "candidate.export", "candidate", cand.id)
    c.db.commit()
    data = {
        "candidate": {"id": cand.id, "display_name": cand.display_name, "file_name": cand.file_name,
                      "uploaded_at": cand.created_at.isoformat(), "vacancy": cand.vacancy.title,
                      "consent": cand.consent, "consent_at": cand.consent_at.isoformat() if cand.consent_at else None,
                      "decision": cand.decision, "decided_at": cand.decided_at.isoformat() if cand.decided_at else None},
        "resume_text": cand.raw_text,
        "text_sent_to_ai": cand.anonymized_text,
        "analyses": [{"created_at": a.created_at.isoformat(), "provider": a.provider, "model": a.model,
                      "score": a.score, "recommendation": a.recommendation, "result": a.result} for a in cand.analyses],
    }
    import json

    return Response(json.dumps(data, ensure_ascii=False, indent=2), media_type="application/json",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote('candidate-' + cand.id + '.json')}"})


@router.post("/vacancies/{vacancy_id}/reanalyze", response_model=list[s.CandidateOut])
def reanalyze_vacancy(vacancy_id: str, background: BackgroundTasks, c: Annotated[Ctx, Depends(ctx)], only_stale: bool = True):
    """Повторный анализ после правки требований: по умолчанию только устаревшие."""
    v = _vacancy(c.db, c.org, vacancy_id)
    allowed = _limit(c, len(v.candidates))
    queued = []
    touched: list[Candidate] = []
    for cand in v.candidates:
        out = _cand_out(cand)
        if cand.status in ("uploaded", "processing") or (only_stale and not out.stale and cand.status != "error"):
            continue
        if len(touched) >= allowed:
            break
        cand.status, cand.error = "uploaded", ""
        queued.append(jobs.enqueue(c.db, c.org, "analyze_candidate", {"candidate_id": cand.id, "user_id": c.user.id}))
        touched.append(cand)
    audit(c.db, c.org, c.user.id, "vacancy.reanalyze", "vacancy", v.id, count=len(touched))
    c.db.commit()
    jobs.dispatch(background, queued)
    return [_cand_out(x) for x in touched]


def _summary_out(v: Vacancy) -> dict:
    cur = v.ai_summary
    pool = len(analysis_service.summary_pool(v))
    return {"summary": cur, "stale": bool(cur and cur.get("basis") != analysis_service.summary_basis(v)),
            "pool": pool}


@router.get("/vacancies/{vacancy_id}/summary")
def get_vacancy_summary(vacancy_id: str, c: Annotated[Ctx, Depends(ctx)]):
    """Сводка ИИ по пулу кандидатов; stale — после неё появились новые анализы или изменились требования."""
    return _summary_out(_vacancy(c.db, c.org, vacancy_id))


@router.post("/vacancies/{vacancy_id}/summary")
def make_vacancy_summary(vacancy_id: str, c: Annotated[Ctx, Depends(ctx)]):
    v = _vacancy(c.db, c.org, vacancy_id)
    _limit(c, 0)  # бюджет организации; дневной лимит пользователя считает анализы резюме
    try:
        analysis_service.summarize_vacancy(c.db, v, c.user.id)
    except analysis_service.SummaryError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ProviderError as exc:
        c.db.commit()
        if exc.kind in ("policy", "no_model"):
            raise HTTPException(409, str(exc)) from exc
        raise HTTPException(502, "Модель недоступна или ответила некорректно, попробуйте позже") from exc
    audit(c.db, c.org, c.user.id, "vacancy.summary", "vacancy", v.id)
    c.db.commit()
    return _summary_out(v)


@router.post("/vacancies/{vacancy_id}/duplicate", response_model=s.VacancyOut, status_code=201)
def duplicate_vacancy(vacancy_id: str, c: Annotated[Ctx, Depends(ctx)]):
    """Новая вакансия по образцу: те же описание и требования, без кандидатов."""
    src = _vacancy(c.db, c.org, vacancy_id)
    v = Vacancy(organization_id=c.org, title=f"{src.title} {tr('(копия)')}"[:255], description=src.description)
    c.db.add(v)
    _set_requirements(v, [s.RequirementIn(text=r.text, kind=r.kind, weight=r.weight or 1) for r in src.requirements])
    c.db.flush()
    audit(c.db, c.org, c.user.id, "vacancy.create", "vacancy", v.id, copied_from=src.id)
    c.db.commit()
    c.db.refresh(v)
    return v


@router.get("/vacancies/{vacancy_id}/matrix.xlsx")
def matrix_xlsx(vacancy_id: str, c: Annotated[Ctx, Depends(ctx)], ids: str | None = None):
    """Матрица в XLSX. ids — через запятую: только эти кандидаты и в этом порядке (экран сравнения)."""
    from ..services.export import matrix_workbook

    data = matrix(vacancy_id, c)
    picked = [x for x in (ids or "").split(",") if x][:50]
    if picked:
        by_id = {r.candidate.id: r for r in data.rows}
        data.rows = [by_id[x] for x in dict.fromkeys(picked) if x in by_id]
    content = matrix_workbook(_vacancy(c.db, c.org, vacancy_id).title, data)
    audit(c.db, c.org, c.user.id, "vacancy.export", "vacancy", vacancy_id, format="xlsx",
          **({"candidates": len(data.rows)} if picked else {}))
    c.db.commit()
    return Response(content, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote('matrix.xlsx')}"})
