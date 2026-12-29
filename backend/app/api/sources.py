"""Площадки с резюме: учётные записи (администратор), поиск и импорт кандидатов в вакансию, контакты."""
import logging
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select

from .. import jobs, keystore
from ..audit import audit
from ..models import Candidate, ResumeSource
from ..services import sources as svc
from ..sources import CATALOG, CONNECTORS, UNAVAILABLE, SourceError
from ..sources.base import SearchQuery, web_url
from . import schemas as s
from .deps import Ctx, admin_ctx, ctx
from .routes import _cand_out, _candidate, _limit, _limit_message, _vacancy

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api")

MAX_IMPORT = 20
EMAIL_HINT = "Почта для связи: hh.ru требует её в каждом запросе приложения"


class SourceOptions(BaseModel):
    # Контактная почта разработчика или компании для заголовка HH-User-Agent (обязательна для hh.ru).
    contact_email: str = Field(default="", max_length=255)
    # Регион поиска по умолчанию: id региона hh.ru (113 — Россия, 1 — Москва) или город SuperJob.
    default_area: str = Field(default="", max_length=64)
    # Кто может открывать контакты: all — все сотрудники, admin — только администраторы, off — никто.
    contacts: str = "all"

    @field_validator("contact_email")
    @classmethod
    def _email(cls, v: str) -> str:
        v = v.strip()
        if v and ("@" not in v or any(ch in v for ch in " <>()\r\n")):
            raise ValueError("Неверный адрес почты")
        return v

    @field_validator("contacts")
    @classmethod
    def _contacts(cls, v: str) -> str:
        if v not in svc.CONTACT_MODES:
            raise ValueError("Открытие контактов: all, admin или off")
        return v


class SourceIn(BaseModel):
    kind: str
    name: str = Field(min_length=1, max_length=64)
    enabled: bool = True
    client_id: str = Field(default="", max_length=255)
    # Пусто при изменении — оставить прежний.
    client_secret: str = Field(default="", max_length=1024)
    redirect_uri: str = Field(default="", max_length=512)
    options: SourceOptions = SourceOptions()

    @field_validator("kind")
    @classmethod
    def _kind(cls, v: str) -> str:
        if v not in CONNECTORS:
            raise ValueError("Площадка: hh или superjob")
        return v

    @field_validator("redirect_uri")
    @classmethod
    def _redirect(cls, v: str) -> str:
        v = v.strip()
        if v and not v.startswith(("https://", "http://localhost", "http://127.0.0.1")):
            raise ValueError("Адрес возврата должен начинаться с https:// (http — только для localhost)")
        if "#" in v:
            raise ValueError("Адрес возврата не может содержать #")
        return v


class SourceOut(BaseModel):
    id: str
    kind: str
    title: str
    name: str
    enabled: bool
    client_id: str
    key_hint: str
    has_secret: bool
    redirect_uri: str
    options: dict
    connected: bool
    status: str
    status_error: str
    checked_at: datetime | None
    account: dict


class SourceBrief(BaseModel):
    """Для поиска в вакансии: без ключей и настроек приложения."""
    id: str
    kind: str
    title: str
    name: str
    connected: bool
    status: str
    status_error: str
    default_area: str
    contacts: str


def _title(kind: str) -> str:
    return next((str(x["title"]) for x in CATALOG if x["kind"] == kind), kind)


def _out(src: ResumeSource) -> SourceOut:
    opts = src.options or {}
    return SourceOut(id=src.id, kind=src.kind, title=_title(src.kind), name=src.name, enabled=src.enabled,
                     client_id=src.client_id, key_hint=src.key_hint, has_secret=bool(src.client_secret_enc),
                     redirect_uri=src.redirect_uri, options=SourceOptions(**opts).model_dump(),
                     connected=bool(src.access_token_enc), status=src.status, status_error=src.status_error,
                     checked_at=src.checked_at, account=src.account or {})


def _brief(src: ResumeSource) -> SourceBrief:
    opts = src.options or {}
    return SourceBrief(id=src.id, kind=src.kind, title=_title(src.kind), name=src.name,
                       connected=bool(src.access_token_enc), status=src.status, status_error=src.status_error,
                       default_area=str(opts.get("default_area") or ""), contacts=str(opts.get("contacts") or "all"))


def _source(c: Ctx, source_id: str) -> ResumeSource:
    src = c.db.get(ResumeSource, source_id)
    if src is None or src.organization_id != c.org:
        raise HTTPException(404, "Учётная запись площадки не найдена")
    return src


def _http(exc: SourceError) -> HTTPException:
    code = {"config": 400, "state": 400, "auth": 409, "access": 403, "limit": 429, "not_found": 404,
            "network": 502}.get(exc.code, 502)
    return HTTPException(code, str(exc))


def _require_keystore() -> None:
    if not keystore.available():
        raise HTTPException(400, "На сервере не задан HRA_SECRET_KEY: ключи площадок сохранить нельзя")


# ---------- Настройки: меняет администратор ----------

@router.get("/sources/catalog")
def get_catalog(c: Annotated[Ctx, Depends(ctx)]):  # noqa: ARG001
    return {"available": CATALOG, "unavailable": UNAVAILABLE, "keys_storable": keystore.available()}


@router.get("/sources", response_model=list[SourceOut])
def list_sources(c: Annotated[Ctx, Depends(admin_ctx)]):
    rows = c.db.scalars(select(ResumeSource).where(ResumeSource.organization_id == c.org).order_by(ResumeSource.created_at))
    return [_out(x) for x in rows]


@router.get("/sources/enabled", response_model=list[SourceBrief])
def enabled_sources(c: Annotated[Ctx, Depends(ctx)]):
    rows = c.db.scalars(select(ResumeSource).where(ResumeSource.organization_id == c.org, ResumeSource.enabled.is_(True))
                        .order_by(ResumeSource.created_at))
    return [_brief(x) for x in rows]


def _apply(src: ResumeSource, body: SourceIn) -> None:
    if body.kind == "hh" and not body.options.contact_email:
        raise HTTPException(422, EMAIL_HINT)
    relogin = bool(src.access_token_enc) and (body.client_id != src.client_id or bool(body.client_secret))
    src.name, src.enabled, src.client_id, src.redirect_uri = body.name.strip(), body.enabled, body.client_id.strip(), body.redirect_uri
    src.options = body.options.model_dump()
    if body.client_secret:
        _require_keystore()
        src.client_secret_enc = keystore.encrypt(body.client_secret.strip())
        src.key_hint = body.client_secret.strip()[-4:]
    if relogin:
        # Другое приложение площадки — прежний вход к нему не относится.
        svc.disconnect(src)


@router.post("/sources", response_model=SourceOut, status_code=201)
def add_source(body: SourceIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    src = ResumeSource(organization_id=c.org, kind=body.kind, name=body.name)
    _apply(src, body)
    c.db.add(src)
    c.db.flush()
    audit(c.db, c.org, c.user.id, "source.create", "resume_source", src.id, kind=src.kind, name=src.name)
    c.db.commit()
    return _out(src)


@router.put("/sources/{source_id}", response_model=SourceOut)
def update_source(source_id: str, body: SourceIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    src = _source(c, source_id)
    if body.kind != src.kind:
        raise HTTPException(400, "Площадку у учётной записи сменить нельзя: добавьте новую")
    _apply(src, body)
    audit(c.db, c.org, c.user.id, "source.update", "resume_source", src.id, name=src.name, enabled=src.enabled)
    c.db.commit()
    return _out(src)


@router.delete("/sources/{source_id}", status_code=204)
def delete_source(source_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    src = _source(c, source_id)
    for cand in c.db.scalars(select(Candidate).where(Candidate.organization_id == c.org,
                                                     Candidate.source_account_id == src.id)):
        cand.source_account_id = None
    audit(c.db, c.org, c.user.id, "source.delete", "resume_source", src.id, kind=src.kind, name=src.name)
    c.db.delete(src)
    c.db.commit()


@router.post("/sources/{source_id}/connect")
def connect_source(source_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    """Ссылка на вход работодателя на площадке. Браузер вернётся на redirect_uri с code и state."""
    _require_keystore()
    src = _source(c, source_id)
    try:
        url = svc.start_login(src, c.user.id)
    except SourceError as exc:
        raise _http(exc) from None
    return {"url": url}


class CompleteIn(BaseModel):
    # Либо code и state, либо целиком адрес, на который вернула площадка (если вернуться в программу не вышло).
    code: str = Field(default="", max_length=2048)
    state: str = Field(default="", max_length=2048)
    redirect_url: str = Field(default="", max_length=8192)


@router.post("/sources/oauth/complete", response_model=SourceOut)
def complete_login(body: CompleteIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    code, state = body.code.strip(), body.state.strip()
    if body.redirect_url:
        code, state, error = svc.parse_redirect(body.redirect_url)
        if error:
            raise HTTPException(400, "Площадка не дала доступ: вход отменён или запрещён")
    if not code or not state:
        raise HTTPException(400, "Нет кода входа: вставьте адрес целиком, вместе с ?code=…&state=…")
    try:
        data = svc.read_state(state, c.org, c.user.id)
    except SourceError as exc:
        raise _http(exc) from None
    src = _source(c, data["s"])
    try:
        svc.finish_login(c.db, src, code, data["v"])
    except SourceError as exc:
        c.db.rollback()
        raise _http(exc) from None
    audit(c.db, c.org, c.user.id, "source.connect", "resume_source", src.id, kind=src.kind, status=src.status)
    c.db.commit()
    return _out(src)


@router.post("/sources/{source_id}/check", response_model=SourceOut)
def check_source(source_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    src = _source(c, source_id)
    if not src.access_token_enc:
        raise HTTPException(409, "Учётная запись не подключена: сначала войдите на площадке")
    svc.check(c.db, src)
    c.db.commit()
    return _out(src)


@router.post("/sources/{source_id}/disconnect", response_model=SourceOut)
def disconnect_source(source_id: str, c: Annotated[Ctx, Depends(admin_ctx)]):
    src = _source(c, source_id)
    svc.disconnect(src)
    audit(c.db, c.org, c.user.id, "source.disconnect", "resume_source", src.id, kind=src.kind)
    c.db.commit()
    return _out(src)


# Поиск и импорт
class SearchIn(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    area: str = Field(default="", max_length=64)
    experience: str = Field(default="", max_length=32)
    salary_from: int | None = Field(default=None, ge=0, le=100_000_000)
    salary_to: int | None = Field(default=None, ge=0, le=100_000_000)
    period_days: int = Field(default=0, ge=0, le=365)
    order_by: str = Field(default="relevance", max_length=32)
    page: int = Field(default=0, ge=0, le=99)
    per_page: int = Field(default=20, ge=1, le=50)


class SearchItemOut(BaseModel):
    id: str
    title: str
    url: str
    area: str
    salary: str
    experience_months: int | None
    recent_jobs: list[str]
    updated_at: str
    imported: bool


class SearchOut(BaseModel):
    items: list[SearchItemOut]
    found: int
    page: int
    pages: int


@router.post("/vacancies/{vacancy_id}/sources/{source_id}/search", response_model=SearchOut)
def search_resumes(vacancy_id: str, source_id: str, body: SearchIn, c: Annotated[Ctx, Depends(ctx)]):
    """Поиск резюме на площадке. Выдача не сохраняется: в базу попадают только импортированные кандидаты."""
    v = _vacancy(c.db, c.org, vacancy_id)
    src = _source(c, source_id)
    q = SearchQuery(**body.model_dump())
    try:
        page = svc.call(c.db, src, lambda conn, tok: conn.search(tok, q))
    except SourceError as exc:
        raise _http(exc) from None
    done = svc.imported_refs(c.db, c.org, v.id, src.kind)
    # В журнале — факт поиска и запрос, без самих резюме.
    audit(c.db, c.org, c.user.id, "source.search", "vacancy", v.id, source=src.kind, text=body.text[:200],
          found=page.found)
    c.db.commit()
    return SearchOut(items=[SearchItemOut(**{**it.__dict__, "url": web_url(it.url)}, imported=it.id in done)
                            for it in page.items],
                     found=page.found, page=page.page, pages=page.pages)


class ImportIn(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=MAX_IMPORT)


@router.post("/vacancies/{vacancy_id}/sources/{source_id}/import", response_model=s.UploadOut)
def import_resumes(vacancy_id: str, source_id: str, body: ImportIn, background: BackgroundTasks, c: Annotated[Ctx, Depends(ctx)]):
    """Добавить резюме с площадки в вакансию: дальше они анализируются и сравниваются как загруженные файлы."""
    v = _vacancy(c.db, c.org, vacancy_id)
    if not v.requirements:
        raise HTTPException(400, "Сначала добавьте требования к вакансии")
    src = _source(c, source_id)
    allowed = _limit(c, len(body.ids))
    created: list[Candidate] = []
    errors, queued = [], []
    for rid in dict.fromkeys(x.strip() for x in body.ids if x.strip()):
        label = f"{src.name}: {rid}"
        if len(created) >= allowed:
            errors.append(s.UploadError(file_name=label, error=_limit_message(c)))
            continue
        try:
            doc = svc.call(c.db, src, lambda conn, tok, rid=rid: conn.resume(tok, rid))
        except SourceError as exc:
            errors.append(s.UploadError(file_name=label, error=str(exc)))
            if exc.code in ("auth", "access", "limit", "network", "config"):
                break  # следующие резюме упадут так же
            continue
        cand, extra = svc.add_candidate(c.db, v, src, doc, c.user.id)
        if cand is None:
            errors.append(s.UploadError(file_name=label, error=f"Это резюме {extra}"))
            continue
        created.append(cand)
        queued.append(extra)
    audit(c.db, c.org, c.user.id, "candidate.import", "vacancy", v.id, source=src.kind, count=len(created))
    c.db.commit()
    jobs.dispatch(background, queued)
    return s.UploadOut(candidates=[_cand_out(x) for x in created], errors=errors)


class ContactsIn(BaseModel):
    # Явное подтверждение: открытие контактов может расходовать платный лимит компании на площадке.
    confirm: bool = False


@router.post("/candidates/{candidate_id}/contacts")
def open_contacts(candidate_id: str, body: ContactsIn, c: Annotated[Ctx, Depends(ctx)]):
    """Контакты кандидата с площадки. Не сохраняются в базе: показываются один раз, факт — в журнале."""
    cand = _candidate(c.db, c.org, candidate_id)
    if cand.source == "upload" or not cand.source_ref:
        raise HTTPException(400, "Кандидат загружен файлом: контакты смотрите в самом резюме")
    if not cand.source_account_id:
        raise HTTPException(409, "Учётная запись площадки, через которую импортировали резюме, удалена")
    src = _source(c, cand.source_account_id)
    mode = str((src.options or {}).get("contacts") or "all")
    if mode == "off" or (mode == "admin" and c.user.role != "admin"):
        raise HTTPException(403, "Открывать контакты с этой площадки запрещено настройками организации")
    if not body.confirm:
        raise HTTPException(400, "Подтвердите открытие контактов: оно может расходовать лимит компании на площадке")
    try:
        contacts = svc.call(c.db, src, lambda conn, tok: conn.contacts(tok, cand.source_ref))
    except SourceError as exc:
        raise _http(exc) from None
    audit(c.db, c.org, c.user.id, "candidate.contacts", "candidate", cand.id, source=src.kind)
    c.db.commit()
    return {"contacts": [x.__dict__ for x in contacts]}




