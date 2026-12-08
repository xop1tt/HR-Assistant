import uuid
from collections.abc import Iterator
from datetime import datetime, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, File, Header, HTTPException, UploadFile
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..ai.base import ProviderError
from ..config import get_settings
from ..db import open_session
from ..models import Candidate, Organization, Requirement, Vacancy
from ..services import analysis as analysis_service
from ..services.anonymize import anonymize
from ..services.extraction import SUPPORTED_EXTENSIONS, ExtractionError, extract_text
from ..storage import LocalStorage
from . import schemas as s

router = APIRouter(prefix="/api")


def org_id(x_organization_id: str | None = Header(default=None)) -> str:
    # MVP: организация из заголовка. Этап 1: из токена пользователя.
    return x_organization_id or get_settings().default_org_id


def get_db(org: str = Depends(org_id)) -> Iterator[Session]:
    db = open_session(org)
    try:
        if db.get(Organization, org) is None:
            db.add(Organization(id=org, name=org))
            db.commit()
        yield db
    finally:
        db.close()


def get_storage() -> LocalStorage:
    return LocalStorage(get_settings().storage_dir)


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
def ai_status():
    return {"roles": analysis_service.get_router().describe()}


@router.get("/vacancies", response_model=list[s.VacancySummary])
def list_vacancies(db: Session = Depends(get_db), org: str = Depends(org_id)):
    rows = db.scalars(select(Vacancy).where(Vacancy.organization_id == org).order_by(Vacancy.created_at.desc()))
    out = []
    for v in rows:
        done = [c for c in v.candidates if c.status == "done"]
        good = [c for c in done if c.latest_analysis and c.latest_analysis.recommendation == "good"]
        out.append(s.VacancySummary(id=v.id, title=v.title, created_at=v.created_at,
                                    candidates_total=len(v.candidates), candidates_done=len(done),
                                    candidates_good=len(good)))
    return out


@router.post("/vacancies/extract-requirements", response_model=s.ExtractOut)
def extract_requirements(body: s.ExtractIn):
    try:
        data = analysis_service.extract_requirements(body.description)
    except ProviderError as exc:
        raise HTTPException(502, f"Модель недоступна: {exc}")
    return s.ExtractOut(requirements=[s.RequirementIn(text=r.text, kind=r.kind) for r in data.requirements])


@router.post("/vacancies", response_model=s.VacancyOut, status_code=201)
def create_vacancy(body: s.VacancyIn, db: Session = Depends(get_db), org: str = Depends(org_id)):
    v = Vacancy(organization_id=org, title=body.title.strip(), description=body.description)
    db.add(v)
    _set_requirements(v, body.requirements)
    db.commit()
    db.refresh(v)
    return v


@router.get("/vacancies/{vacancy_id}", response_model=s.VacancyOut)
def get_vacancy(vacancy_id: str, db: Session = Depends(get_db), org: str = Depends(org_id)):
    return _vacancy(db, org, vacancy_id)


@router.patch("/vacancies/{vacancy_id}", response_model=s.VacancyOut)
def update_vacancy(vacancy_id: str, body: s.VacancyPatch, db: Session = Depends(get_db), org: str = Depends(org_id)):
    v = _vacancy(db, org, vacancy_id)
    if body.title is not None:
        v.title = body.title.strip()
    if body.description is not None:
        v.description = body.description
    if body.requirements is not None:
        _set_requirements(v, body.requirements)
    db.commit()
    db.refresh(v)
    return v


@router.delete("/vacancies/{vacancy_id}", status_code=204)
def delete_vacancy(vacancy_id: str, db: Session = Depends(get_db), org: str = Depends(org_id),
                   storage: LocalStorage = Depends(get_storage)):
    v = _vacancy(db, org, vacancy_id)
    for c in v.candidates:
        storage.delete(c.storage_key)
    db.delete(v)
    db.commit()
    return Response(status_code=204)


@router.post("/vacancies/{vacancy_id}/candidates", response_model=s.UploadOut, status_code=201)
async def upload_candidates(vacancy_id: str, background: BackgroundTasks, files: list[UploadFile] = File(...),
                            db: Session = Depends(get_db), org: str = Depends(org_id),
                            storage: LocalStorage = Depends(get_storage)):
    v = _vacancy(db, org, vacancy_id)
    if not v.requirements:
        raise HTTPException(400, "Сначала добавьте требования к вакансии")
    limit = get_settings().max_upload_mb * 1024 * 1024
    created, errors = [], []
    for f in files:
        name = (f.filename or "resume").replace("/", "_").replace("\\", "_")
        data = await f.read()
        if len(data) > limit:
            errors.append(s.UploadError(file_name=name, error=f"Файл больше {get_settings().max_upload_mb} МБ"))
            continue
        try:
            text = extract_text(data, name)
        except ExtractionError as exc:
            errors.append(s.UploadError(file_name=name, error=str(exc)))
            continue
        anon = anonymize(text)
        key = f"{org}/{v.id}/{uuid.uuid4().hex}_{name}"
        storage.put(key, data)
        c = Candidate(organization_id=org, vacancy_id=v.id, file_name=name, content_type=f.content_type or "",
                      storage_key=key, display_name=anon.name or name.rsplit(".", 1)[0],
                      raw_text=text, anonymized_text=anon.text, status="uploaded")
        db.add(c)
        created.append(c)
    db.commit()
    for c in created:
        background.add_task(analysis_service.run_analysis_job, org, c.id)
    return s.UploadOut(candidates=[_cand_out(c) for c in created], errors=errors)


@router.get("/vacancies/{vacancy_id}/candidates", response_model=list[s.CandidateOut])
def list_candidates(vacancy_id: str, db: Session = Depends(get_db), org: str = Depends(org_id)):
    v = _vacancy(db, org, vacancy_id)
    items = [_cand_out(c) for c in v.candidates]
    return sorted(items, key=lambda c: (c.score is None, -(c.score or 0)))


@router.get("/vacancies/{vacancy_id}/matrix", response_model=s.MatrixOut)
def matrix(vacancy_id: str, db: Session = Depends(get_db), org: str = Depends(org_id)):
    v = _vacancy(db, org, vacancy_id)
    rows = []
    for c in v.candidates:
        a = c.latest_analysis
        checks = {x["requirement_id"]: x for x in (a.result["requirements"] if a else [])}
        cells = [s.MatrixCell(requirement_id=r.id, status=checks.get(r.id, {}).get("status", "pending" if not a else "unknown"),
                              evidence=checks.get(r.id, {}).get("evidence", "")) for r in v.requirements]
        rows.append(s.MatrixRow(candidate=_cand_out(c), cells=cells))
    rows.sort(key=lambda r: (r.candidate.score is None, -(r.candidate.score or 0)))
    return s.MatrixOut(requirements=v.requirements, rows=rows)


@router.get("/candidates/{candidate_id}", response_model=s.CandidateDetail)
def get_candidate(candidate_id: str, db: Session = Depends(get_db), org: str = Depends(org_id)):
    c = _candidate(db, org, candidate_id)
    base = _cand_out(c)
    a = c.latest_analysis
    return s.CandidateDetail(**base.model_dump(), analysis=s.AnalysisOut.model_validate(a) if a else None,
                             anonymized_text=c.anonymized_text,
                             removed_personal_data=anonymize(c.raw_text).removed)


@router.get("/candidates/{candidate_id}/file")
def candidate_file(candidate_id: str, db: Session = Depends(get_db), org: str = Depends(org_id),
                   storage: LocalStorage = Depends(get_storage)):
    c = _candidate(db, org, candidate_id)
    return Response(storage.get(c.storage_key), media_type=c.content_type or "application/octet-stream",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{_quote(c.file_name)}"})


@router.post("/candidates/{candidate_id}/reanalyze", response_model=s.CandidateOut)
def reanalyze(candidate_id: str, background: BackgroundTasks, db: Session = Depends(get_db), org: str = Depends(org_id)):
    c = _candidate(db, org, candidate_id)
    c.status, c.error = "uploaded", ""
    db.commit()
    background.add_task(analysis_service.run_analysis_job, org, c.id)
    return _cand_out(c)


@router.put("/candidates/{candidate_id}/decision", response_model=s.CandidateOut)
def set_decision(candidate_id: str, body: s.DecisionIn, db: Session = Depends(get_db), org: str = Depends(org_id)):
    c = _candidate(db, org, candidate_id)
    c.decision = body.decision
    c.decided_at = datetime.now(timezone.utc) if body.decision else None
    db.commit()
    return _cand_out(c)


@router.delete("/candidates/{candidate_id}", status_code=204)
def delete_candidate(candidate_id: str, db: Session = Depends(get_db), org: str = Depends(org_id),
                     storage: LocalStorage = Depends(get_storage)):
    c = _candidate(db, org, candidate_id)
    storage.delete(c.storage_key)
    db.delete(c)
    db.commit()
    return Response(status_code=204)


def _quote(name: str) -> str:
    from urllib.parse import quote

    return quote(name)
