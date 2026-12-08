import uuid
from datetime import datetime, timezone
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import jobs
from ..ai.base import ProviderError
from ..audit import audit
from ..config import get_settings
from ..models import Candidate, Requirement, Vacancy
from ..services import analysis as analysis_service
from ..services.anonymize import anonymize
from ..services.extraction import ExtractionError, extract_text
from ..storage import get_storage
from . import schemas as s
from .deps import Ctx, ctx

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


def _cand_out(c: Candidate) -> s.CandidateOut:
    a = c.latest_analysis
    return s.CandidateOut(
        id=c.id, vacancy_id=c.vacancy_id, file_name=c.file_name, display_name=c.display_name,
        status=c.status, error=c.error, decision=c.decision, decided_at=c.decided_at,
        created_at=c.created_at, score=a.score if a else None, recommendation=a.recommendation if a else None,
    )


def _set_requirements(v: Vacancy, items: list[s.RequirementIn]) -> None:
    v.requirements.clear()
    for i, r in enumerate(items):
        v.requirements.append(Requirement(organization_id=v.organization_id, text=r.text.strip(), kind=r.kind, position=i))


@router.get("/health")
def health():
    return {"status": "ok"}


@router.get("/ai/status")
def ai_status(c: Ctx = Depends(ctx)):
    return {"roles": analysis_service.get_router().describe()}


@router.get("/vacancies", response_model=list[s.VacancySummary])
def list_vacancies(c: Ctx = Depends(ctx)):
    rows = c.db.scalars(select(Vacancy).where(Vacancy.organization_id == c.org).order_by(Vacancy.created_at.desc()))
    out = []
    for v in rows:
        done = [x for x in v.candidates if x.status == "done"]
        good = [x for x in done if x.latest_analysis and x.latest_analysis.recommendation == "good"]
        out.append(s.VacancySummary(id=v.id, title=v.title, created_at=v.created_at,
                                    candidates_total=len(v.candidates), candidates_done=len(done),
                                    candidates_good=len(good)))
    return out


@router.post("/vacancies/extract-requirements", response_model=s.ExtractOut)
def extract_requirements(body: s.ExtractIn, c: Ctx = Depends(ctx)):
    try:
        data = analysis_service.extract_requirements(body.description)
    except ProviderError:
        raise HTTPException(502, "Модель недоступна, попробуйте позже или добавьте требования вручную")
    return s.ExtractOut(requirements=[s.RequirementIn(text=r.text, kind=r.kind) for r in data.requirements])


@router.post("/vacancies", response_model=s.VacancyOut, status_code=201)
def create_vacancy(body: s.VacancyIn, c: Ctx = Depends(ctx)):
    v = Vacancy(organization_id=c.org, title=body.title.strip(), description=body.description)
    c.db.add(v)
    _set_requirements(v, body.requirements)
    c.db.flush()
    audit(c.db, c.org, c.user.id, "vacancy.create", "vacancy", v.id)
    c.db.commit()
    c.db.refresh(v)
    return v


@router.get("/vacancies/{vacancy_id}", response_model=s.VacancyOut)
def get_vacancy(vacancy_id: str, c: Ctx = Depends(ctx)):
    return _vacancy(c.db, c.org, vacancy_id)


@router.patch("/vacancies/{vacancy_id}", response_model=s.VacancyOut)
def update_vacancy(vacancy_id: str, body: s.VacancyPatch, c: Ctx = Depends(ctx)):
    v = _vacancy(c.db, c.org, vacancy_id)
    if body.title is not None:
        v.title = body.title.strip()
    if body.description is not None:
        v.description = body.description
    if body.requirements is not None:
        _set_requirements(v, body.requirements)
    audit(c.db, c.org, c.user.id, "vacancy.update", "vacancy", v.id)
    c.db.commit()
    c.db.refresh(v)
    return v


@router.delete("/vacancies/{vacancy_id}", status_code=204)
def delete_vacancy(vacancy_id: str, c: Ctx = Depends(ctx)):
    v = _vacancy(c.db, c.org, vacancy_id)
    storage = get_storage()
    for x in v.candidates:
        storage.delete(x.storage_key)
    c.db.delete(v)
    audit(c.db, c.org, c.user.id, "vacancy.delete", "vacancy", vacancy_id, candidates=len(v.candidates))
    c.db.commit()
    return Response(status_code=204)


@router.post("/vacancies/{vacancy_id}/candidates", response_model=s.UploadOut, status_code=201)
async def upload_candidates(vacancy_id: str, background: BackgroundTasks, files: list[UploadFile] = File(...),
                            c: Ctx = Depends(ctx)):
    v = _vacancy(c.db, c.org, vacancy_id)
    if not v.requirements:
        raise HTTPException(400, "Сначала добавьте требования к вакансии")
    settings = get_settings()
    limit = settings.max_upload_mb * 1024 * 1024
    storage = get_storage()
    created, errors, queued = [], [], []
    for f in files[:50]:
        name = (f.filename or "resume").replace("/", "_").replace("\\", "_")[-200:]
        data = await f.read(limit + 1)
        if len(data) > limit:
            errors.append(s.UploadError(file_name=name, error=f"Файл больше {settings.max_upload_mb} МБ"))
            continue
        try:
            text = extract_text(data, name)
        except ExtractionError as exc:
            errors.append(s.UploadError(file_name=name, error=str(exc)))
            continue
        anon = anonymize(text)
        key = f"{c.org}/{v.id}/{uuid.uuid4().hex}"
        storage.put(key, data, f.content_type or "")
        cand = Candidate(organization_id=c.org, vacancy_id=v.id, file_name=name, content_type=f.content_type or "",
                         storage_key=key, display_name=anon.name or name.rsplit(".", 1)[0],
                         raw_text=text, anonymized_text=anon.text, status="uploaded")
        c.db.add(cand)
        c.db.flush()
        created.append(cand)
        queued.append(jobs.enqueue(c.db, c.org, "analyze_candidate", {"candidate_id": cand.id}))
    if len(files) > 50:
        errors.append(s.UploadError(file_name="…", error="За раз можно загрузить не больше 50 файлов"))
    audit(c.db, c.org, c.user.id, "candidate.upload", "vacancy", v.id, count=len(created))
    c.db.commit()
    jobs.dispatch(background, queued)
    return s.UploadOut(candidates=[_cand_out(x) for x in created], errors=errors)


@router.get("/vacancies/{vacancy_id}/candidates", response_model=list[s.CandidateOut])
def list_candidates(vacancy_id: str, c: Ctx = Depends(ctx)):
    v = _vacancy(c.db, c.org, vacancy_id)
    items = [_cand_out(x) for x in v.candidates]
    return sorted(items, key=lambda x: (x.score is None, -(x.score or 0)))


@router.get("/vacancies/{vacancy_id}/matrix", response_model=s.MatrixOut)
def matrix(vacancy_id: str, c: Ctx = Depends(ctx)):
    v = _vacancy(c.db, c.org, vacancy_id)
    rows = []
    for cand in v.candidates:
        a = cand.latest_analysis
        checks = {x["requirement_id"]: x for x in (a.result["requirements"] if a else [])}
        cells = [s.MatrixCell(requirement_id=r.id,
                              status=checks.get(r.id, {}).get("status", "unknown" if a else "pending"),
                              evidence=checks.get(r.id, {}).get("evidence", "")) for r in v.requirements]
        rows.append(s.MatrixRow(candidate=_cand_out(cand), cells=cells))
    rows.sort(key=lambda r: (r.candidate.score is None, -(r.candidate.score or 0)))
    return s.MatrixOut(requirements=v.requirements, rows=rows)


@router.get("/candidates/{candidate_id}", response_model=s.CandidateDetail)
def get_candidate(candidate_id: str, c: Ctx = Depends(ctx)):
    cand = _candidate(c.db, c.org, candidate_id)
    a = cand.latest_analysis
    return s.CandidateDetail(**_cand_out(cand).model_dump(),
                             analysis=s.AnalysisOut.model_validate(a) if a else None,
                             anonymized_text=cand.anonymized_text,
                             removed_personal_data=anonymize(cand.raw_text).removed)


@router.get("/candidates/{candidate_id}/file")
def candidate_file(candidate_id: str, c: Ctx = Depends(ctx)):
    cand = _candidate(c.db, c.org, candidate_id)
    audit(c.db, c.org, c.user.id, "candidate.download", "candidate", cand.id)
    c.db.commit()
    return Response(get_storage().get(cand.storage_key), media_type="application/octet-stream",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(cand.file_name)}",
                             "X-Content-Type-Options": "nosniff"})


@router.post("/candidates/{candidate_id}/reanalyze", response_model=s.CandidateOut)
def reanalyze(candidate_id: str, background: BackgroundTasks, c: Ctx = Depends(ctx)):
    cand = _candidate(c.db, c.org, candidate_id)
    cand.status, cand.error = "uploaded", ""
    job = jobs.enqueue(c.db, c.org, "analyze_candidate", {"candidate_id": cand.id})
    audit(c.db, c.org, c.user.id, "candidate.reanalyze", "candidate", cand.id)
    c.db.commit()
    jobs.dispatch(background, [job])
    return _cand_out(cand)


@router.put("/candidates/{candidate_id}/decision", response_model=s.CandidateOut)
def set_decision(candidate_id: str, body: s.DecisionIn, c: Ctx = Depends(ctx)):
    cand = _candidate(c.db, c.org, candidate_id)
    cand.decision = body.decision
    cand.decided_at = datetime.now(timezone.utc) if body.decision else None
    cand.decided_by = c.user.id if body.decision else None
    a = cand.latest_analysis
    audit(c.db, c.org, c.user.id, "candidate.decision", "candidate", cand.id, decision=body.decision,
          ai_recommendation=a.recommendation if a else None)
    c.db.commit()
    return _cand_out(cand)


@router.delete("/candidates/{candidate_id}", status_code=204)
def delete_candidate(candidate_id: str, c: Ctx = Depends(ctx)):
    cand = _candidate(c.db, c.org, candidate_id)
    get_storage().delete(cand.storage_key)
    c.db.delete(cand)
    audit(c.db, c.org, c.user.id, "candidate.delete", "candidate", candidate_id)
    c.db.commit()
    return Response(status_code=204)
