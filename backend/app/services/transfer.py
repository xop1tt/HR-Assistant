"""Перенос данных с этого компьютера (локальный режим) на сервер компании.

Локальный движок сам входит на сервер учётной записью владельца и отправляет вакансии порциями:
вакансия с требованиями и сводкой, затем кандидаты по 10 штук вместе с файлами резюме и всеми
версиями анализа. Идентификаторы сохраняются, поэтому повторный перенос продолжает с места
остановки и ничего не дублирует. Ключи ИИ, расход и журнал не переносятся: на сервере свои.
"""
import base64
import dataclasses
import ipaddress
import logging
import re
import threading
import uuid
from contextlib import suppress
from datetime import datetime
from urllib.parse import urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, SessionTransaction

from ..i18n import tr
from ..models import Analysis, Candidate, Requirement, Vacancy
from ..sources.base import web_url
from ..storage import get_storage

log = logging.getLogger(__name__)

BATCH = 10
VACANCY_FIELDS = ("id", "title", "description", "ai_summary", "created_at")
REQUIREMENT_FIELDS = ("id", "text", "kind", "weight", "position")
CANDIDATE_FIELDS = ("id", "file_name", "content_type", "display_name", "raw_text", "anonymized_text", "text_hash",
                    "status", "error", "decision", "decided_at", "consent", "consent_at", "created_at",
                    "source", "source_ref", "source_url")
# Откуда кандидат: прежние версии движка этих полей не присылают.
SOURCE_DEFAULTS = (("source", "upload", 16), ("source_ref", "", 128), ("source_url", "", 512))
ANALYSIS_FIELDS = ("id", "result", "score", "recommendation", "provider", "model", "prompt_version",
                   "requirements_hash", "input_hash", "created_at")


class TransferError(Exception):
    """Текст показывается пользователю."""


def _dump(obj, fields) -> dict:
    out = {}
    for f in fields:
        v = getattr(obj, f)
        out[f] = v.isoformat() if isinstance(v, datetime) else v
    return out


def check_server_url(url: str) -> str:
    u = urlparse(url.strip())
    if u.scheme not in ("https", "http") or not u.hostname:
        raise TransferError("Адрес сервера должен начинаться с https://")
    if u.scheme == "http":
        host = u.hostname
        try:
            private = host == "localhost" or not ipaddress.ip_address(host).is_global
        except ValueError:
            private = host.endswith((".local", ".lan", ".internal"))
        if not private:
            raise TransferError("Пароль нельзя отправлять по http: нужен адрес https://")
    return f"{u.scheme}://{u.netloc}"


# ---------- Локальная сторона: сбор и отправка ----------

def vacancy_payload(v: Vacancy) -> dict:
    return {**_dump(v, VACANCY_FIELDS), "requirements": [_dump(r, REQUIREMENT_FIELDS) for r in v.requirements]}


def candidate_payload(c: Candidate) -> dict:
    try:
        data = get_storage().get(c.storage_key)
    except Exception:  # noqa: BLE001 — файл мог удалиться по сроку хранения: переносим текст и анализ
        data = b""
    return {**_dump(c, CANDIDATE_FIELDS), "file": base64.b64encode(data).decode(),
            "analyses": [_dump(a, ANALYSIS_FIELDS) for a in c.analyses]}


@dataclasses.dataclass
class Progress:
    state: str = "idle"  # idle | running | done | error
    server: str = ""
    vacancies: int = 0
    vacancies_total: int = 0
    candidates: int = 0
    candidates_total: int = 0
    skipped: int = 0
    error: str = ""
    lock: threading.Lock = dataclasses.field(default_factory=threading.Lock, repr=False, compare=False)

    def _fields(self) -> list[str]:
        return [f.name for f in dataclasses.fields(self) if f.name != "lock"]

    def reset(self) -> None:
        fresh = Progress()
        for name in self._fields():
            setattr(self, name, getattr(fresh, name))

    def snapshot(self) -> dict:
        with self.lock:
            return {name: getattr(self, name) for name in self._fields()}


progress = Progress()


def push(db: Session, org: str, client: httpx.Client, email: str, password: str, p: Progress = progress,
         code: str = "") -> None:
    """Войти на сервер и отправить все вакансии организации. client — с base_url сервера."""
    h = {"X-Requested-With": "hra"}
    try:
        r = client.post("/api/auth/login", json={"email": email, "password": password, "code": code}, headers=h)
    except httpx.HTTPError as exc:
        raise TransferError(f"Сервер не отвечает: {exc.__class__.__name__}") from exc
    if r.status_code == 428:
        raise TransferError("На сервере включён двухфакторный вход: впишите код из приложения-аутентификатора")
    if r.status_code == 401:
        raise TransferError("Сервер не принял код из приложения: впишите свежий" if code
                            else "Сервер не принял email или пароль")
    if r.status_code != 200:
        raise TransferError(f"Сервер ответил ошибкой при входе ({r.status_code})")
    if r.json().get("role") != "admin":
        raise TransferError("Нужна учётная запись владельца организации на сервере")
    vacancies = db.scalars(select(Vacancy).where(Vacancy.organization_id == org).order_by(Vacancy.created_at)).all()
    with p.lock:
        p.vacancies_total = len(vacancies)
        p.candidates_total = sum(len(v.candidates) for v in vacancies)
    for v in vacancies:
        cands = list(v.candidates)
        chunks = [cands[i:i + BATCH] for i in range(0, len(cands), BATCH)] or [[]]
        for chunk in chunks:
            body = {"vacancy": vacancy_payload(v), "candidates": [candidate_payload(c) for c in chunk]}
            try:
                r = client.post("/api/admin/import", json=body, headers=h, timeout=300)
            except httpx.HTTPError as exc:
                raise TransferError(f"Связь с сервером прервалась: {exc.__class__.__name__}. "
                                    "Запустите перенос ещё раз — он продолжит с того же места") from exc
            if r.status_code != 200:
                detail = ""
                with suppress(ValueError):
                    detail = r.json().get("detail", "")
                raise TransferError(f"Сервер не принял данные ({r.status_code}){': ' + detail if detail else ''}")
            res = r.json()
            with p.lock:
                p.candidates += res.get("added", 0) + res.get("skipped", 0)
                p.skipped += res.get("skipped", 0)
        with p.lock:
            p.vacancies += 1


def start(org: str, server_url: str, email: str, password: str, code: str = "") -> None:
    """Перенос в фоне: интерфейс опрашивает progress."""
    from ..db import close_session, open_session

    url = check_server_url(server_url)
    with progress.lock:
        if progress.state == "running":
            raise TransferError("Перенос уже идёт")
        progress.reset()
        progress.state, progress.server = "running", url

    def run():
        db = open_session(org)
        try:
            with httpx.Client(base_url=url, timeout=60, follow_redirects=False) as client:
                push(db, org, client, email, password, progress, code)
            with progress.lock:
                progress.state = "done"
        except TransferError as exc:
            with progress.lock:
                progress.state, progress.error = "error", str(exc)
        except Exception as exc:  # не оставляем «идёт» навсегда
            log.exception("transfer failed")
            with progress.lock:
                progress.state, progress.error = "error", f"Сбой переноса: {exc.__class__.__name__}"
        finally:
            close_session(db)

    threading.Thread(target=run, name="transfer", daemon=True).start()


# ---------- Серверная сторона: приём ----------

def _dt(v):
    return datetime.fromisoformat(v) if isinstance(v, str) and v else v


_ID = re.compile(r"[0-9a-f]{32}")


def _id(value) -> str | None:
    """Идентификатор из чужих данных: только формат uuid4().hex. Из него строится путь к файлу."""
    value = str(value or "")
    return value if _ID.fullmatch(value) else None


# Значения перечислений, которые понимает интерфейс и отчёты: чужие данные с другими значениями не принимаются.
STATUSES = ("uploaded", "processing", "done", "error")
DECISIONS = (None, "invite", "reserve", "reject")
CONSENTS = ("unknown", "given", "withdrawn")
RECOMMENDATIONS = ("good", "mid", "bad")
TEXT_LIMITS = {"file_name": 255, "content_type": 128, "display_name": 255, "text_hash": 64}


def _clean_candidate(f: dict) -> None:
    """Поля кандидата из присланной порции: строки, длины по схеме таблицы, известные значения.
    Иначе неверные данные дали бы ошибку базы (500) или непонятное состояние в интерфейсе."""
    for k in ("file_name", "content_type", "display_name", "raw_text", "anonymized_text", "text_hash", "error"):
        f[k] = str(f.get(k) or "")
    for k, size in TEXT_LIMITS.items():
        f[k] = f[k][:size]
    f["file_name"] = f["file_name"] or "resume"
    if f.get("status") not in STATUSES:
        f["status"] = "uploaded"
    if f.get("decision") not in DECISIONS:
        raise TransferError("Неверное решение по кандидату")
    if f.get("consent") not in CONSENTS:
        f["consent"] = "unknown"


def _clean_analysis(a: dict) -> None:
    if not isinstance(a.get("result"), dict):
        raise TransferError("Неверный формат анализа")
    try:
        a["score"] = max(0, min(100, int(a["score"])))
    except (KeyError, TypeError, ValueError):
        raise TransferError("Неверный балл анализа") from None
    if a.get("recommendation") not in RECOMMENDATIONS:
        raise TransferError("Неверная рекомендация анализа")
    if a.get("id") is not None:
        a["id"] = _id(a["id"]) or uuid.uuid4().hex
    for k, size in (("provider", 64), ("model", 128), ("prompt_version", 32), ("requirements_hash", 64),
                    ("input_hash", 64)):
        a[k] = str(a.get(k) or "")[:size]


def _import_vacancy(db: Session, org: str, vd: dict) -> str:
    """Создать вакансию из порции, если её ещё нет. Возвращает идентификатор."""
    vid = _id(vd.get("id"))
    if vid is None:
        raise TransferError("Нет идентификатора вакансии")
    v = db.get(Vacancy, vid)
    if v is not None:
        if v.organization_id != org:
            raise TransferError("Эта вакансия уже перенесена в другую организацию")
        return vid
    # Под RLS вакансия другой организации не видна: столкновение id ловим на вставке.
    savepoint = db.begin_nested()
    db.add(Vacancy(id=vid, organization_id=org, title=str(vd.get("title", ""))[:255] or tr("Без названия"),
                   description=str(vd.get("description", "")), ai_summary=vd.get("ai_summary"),
                   created_at=_dt(vd.get("created_at"))))
    for r in vd.get("requirements", []):
        db.add(Requirement(id=_id(r.get("id")) or uuid.uuid4().hex, organization_id=org, vacancy_id=vid, text=str(r["text"]),
                           kind=r.get("kind") if r.get("kind") in ("must", "nice") else "must",
                           weight=min(3, max(1, int(r.get("weight") or 1))), position=int(r.get("position") or 0)))
    _flush(db, savepoint, "Эта вакансия уже перенесена в другую организацию")
    return vid


def _flush(db: Session, savepoint: SessionTransaction, taken: str) -> None:
    """Записать до точки сохранения; занятый идентификатор — понятная ошибка, а не сбой базы."""
    try:
        db.flush()
    except IntegrityError:
        savepoint.rollback()
        raise TransferError(taken) from None
    savepoint.commit()


def _candidate_fields(cd: dict) -> dict:
    values = {f: cd.get(f) for f in CANDIDATE_FIELDS if f != "id"}
    for f in ("decided_at", "consent_at", "created_at"):
        values[f] = _dt(values[f])
    for f, default, size in SOURCE_DEFAULTS:
        values[f] = str(values.get(f) or default)[:size]
    if values["source"] not in ("upload", "hh", "superjob"):
        values["source"] = "upload"
    # Ссылка показывается в карточке кандидата: из чужих данных — только http(s).
    values["source_url"] = web_url(values["source_url"])[:512]
    _clean_candidate(values)
    return values


def _import_candidate(db: Session, org: str, user_id: str, vid: str, cd: dict) -> Candidate | None:
    """Создать кандидата с анализами и файлом. None — уже есть или переносить нельзя."""
    cid = _id(cd.get("id"))
    if cid is None:
        raise TransferError("Неверный идентификатор кандидата")
    if db.get(Candidate, cid) is not None or cd.get("consent") == "withdrawn":
        # Отозванное согласие означает удаление данных: такие кандидаты не переносятся.
        return None
    data = base64.b64decode(cd.get("file") or "")
    key = f"{org}/{vid}/{cid}"
    values = _candidate_fields(cd)
    cand = Candidate(id=cid, organization_id=org, vacancy_id=vid, storage_key=key,
                     decided_by=user_id if values.get("decision") else None, **values)
    savepoint = db.begin_nested()
    db.add(cand)
    for ad in cd.get("analyses", []):
        af = {f: ad.get(f) for f in ANALYSIS_FIELDS}
        af["created_at"] = _dt(af["created_at"])
        _clean_analysis(af)
        db.add(Analysis(organization_id=org, candidate_id=cid, **af))
    _flush(db, savepoint, "Этот кандидат уже перенесён в другую организацию")
    get_storage().put(key, data, cd.get("content_type") or "")
    return cand


def import_batch(db: Session, org: str, user_id: str, body: dict) -> dict:
    """Принять порцию: вакансию (если её ещё нет) и кандидатов, которых ещё нет. Возвращает счётчики."""
    from .. import jobs

    vid = _import_vacancy(db, org, body.get("vacancy") or {})
    added = skipped = 0
    queued = []
    for cd in body.get("candidates", []):
        cand = _import_candidate(db, org, user_id, vid, cd)
        if cand is None:
            skipped += 1
            continue
        # Незаконченные анализы на сервере ставятся в очередь заново.
        if cand.status in ("uploaded", "processing"):
            cand.status = "uploaded"
            queued.append(jobs.enqueue(db, org, "analyze_candidate", {"candidate_id": cand.id, "user_id": user_id}))
        added += 1
    return {"added": added, "skipped": skipped, "jobs": queued}
