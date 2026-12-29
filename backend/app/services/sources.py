"""Учётные записи площадок с резюме: вход работодателя, хранение и обновление токенов, импорт резюме.

Секреты хранятся только зашифрованными (keystore). Параметр state при входе зашифрован и подписан:
в нём организация, учётная запись площадки, пользователь, срок действия и PKCE-verifier.
"""
import base64
import hashlib
import json
import secrets
import time
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import jobs, keystore
from ..db import is_postgres
from ..i18n import tr
from ..models import Candidate, ResumeSource, Vacancy
from ..sources import SourceError, connector
from ..sources.base import Connector, ResumeDoc, web_url
from ..storage import get_storage
from .anonymize import anonymize
from .extraction import text_fingerprint

STATE_PREFIX = "hra1."
STATE_TTL = 15 * 60
# Обновлять токен немного заранее не нужно: hh.ru выдаёт новый только после истечения старого.
CONTACT_MODES = ("all", "admin", "off")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt: datetime | None) -> datetime | None:
    return dt.replace(tzinfo=timezone.utc) if dt and not dt.tzinfo else dt


def make_connector(src: ResumeSource) -> Connector:
    secret = keystore.decrypt(src.client_secret_enc) if src.client_secret_enc else ""
    return connector(src.kind, src.client_id, secret, src.options)


# Вход на площадке
def _pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def start_login(src: ResumeSource, user_id: str) -> str:
    if not src.client_id or not src.client_secret_enc:
        raise SourceError("Сначала укажите Client ID и Client Secret приложения площадки", "config")
    if not src.redirect_uri:
        raise SourceError("Укажите адрес возврата: тот же, что в настройках приложения площадки", "config")
    verifier, challenge = _pkce()
    payload = {"o": src.organization_id, "s": src.id, "u": user_id, "e": int(time.time()) + STATE_TTL, "v": verifier}
    state = STATE_PREFIX + keystore.encrypt(json.dumps(payload, separators=(",", ":")))
    return make_connector(src).authorize_url(src.redirect_uri, state, challenge)


def read_state(state: str, org: str, user_id: str) -> dict:
    if not state.startswith(STATE_PREFIX):
        raise SourceError("Ссылка входа не от этой программы: начните подключение заново", "state")
    try:
        data = json.loads(keystore.decrypt(state[len(STATE_PREFIX):]))
    except (keystore.SecretError, ValueError):
        raise SourceError("Ссылка входа повреждена: начните подключение заново", "state") from None
    if data.get("o") != org or data.get("u") != user_id:
        raise SourceError("Подключение начал другой пользователь: начните его заново под своей учётной записью", "state")
    if int(data.get("e") or 0) < time.time():
        raise SourceError("Ссылка входа устарела: начните подключение заново", "state")
    return data


def parse_redirect(value: str) -> tuple[str, str, str]:
    """Код и state из адреса, на который площадка вернула браузер (его можно вставить вручную)."""
    q = parse_qs(urlparse(value.strip()).query)
    get = lambda k: (q.get(k) or [""])[0]  # noqa: E731
    return get("code"), get("state"), get("error")


def _store_tokens(src: ResumeSource, tokens) -> None:
    src.access_token_enc = keystore.encrypt(tokens.access_token)
    src.refresh_token_enc = keystore.encrypt(tokens.refresh_token) if tokens.refresh_token else ""
    src.token_expires_at = _now() + timedelta(seconds=tokens.expires_in) if tokens.expires_in else None


def finish_login(db: Session, src: ResumeSource, code: str, verifier: str) -> None:
    conn = make_connector(src)
    tokens = conn.exchange_code(code, src.redirect_uri, verifier)
    _store_tokens(src, tokens)
    check(db, src, conn=conn)


def disconnect(src: ResumeSource) -> None:
    # Bandit B105: очистка токенов при отключении.
    src.access_token_enc = src.refresh_token_enc = ""  # nosec B105
    src.token_expires_at = None
    src.account = None
    src.status, src.status_error = "disconnected", ""


def _fail(src: ResumeSource, exc: SourceError) -> None:
    if exc.code == "auth":
        disconnect(src)
    src.status, src.status_error, src.checked_at = "error", str(exc)[:255], _now()


def token(db: Session, src: ResumeSource, force_refresh: bool = False) -> str:
    """Действующий access token; просроченный обновляется (с блокировкой строки в PostgreSQL)."""
    if not src.enabled:
        raise SourceError(f"Учётная запись «{src.name}» выключена в настройках", "config")
    if not src.access_token_enc:
        raise SourceError(f"Учётная запись «{src.name}» не подключена: войдите на площадке в настройках", "auth")
    exp = _aware(src.token_expires_at)
    if not force_refresh and (exp is None or exp > _now()):
        return keystore.decrypt(src.access_token_enc)
    if is_postgres(db):
        db.refresh(src, with_for_update=True)
        exp = _aware(src.token_expires_at)
        if not force_refresh and exp and exp > _now():
            return keystore.decrypt(src.access_token_enc)
    if not src.refresh_token_enc:
        disconnect(src)
        db.commit()
        raise SourceError(f"Вход в «{src.name}» истёк: подключите учётную запись заново", "auth")
    try:
        tokens = make_connector(src).refresh(keystore.decrypt(src.refresh_token_enc))
    except SourceError as exc:
        _fail(src, exc if exc.code != "auth" else SourceError(f"Вход в «{src.name}» истёк: подключите учётную запись заново", "auth"))
        db.commit()
        raise SourceError(src.status_error or str(exc), exc.code) from exc
    _store_tokens(src, tokens)
    db.commit()
    return tokens.access_token


def call(db: Session, src: ResumeSource, fn):
    """Вызвать метод площадки с токеном; при «токен истёк» обновить его и повторить один раз."""
    try:
        return fn(make_connector(src), token(db, src))
    except SourceError as exc:
        if exc.code != "expired":
            if exc.code == "auth":
                _fail(src, exc)
                db.commit()
            raise
    try:
        return fn(make_connector(src), token(db, src, force_refresh=True))
    except SourceError as exc:
        if exc.code in ("auth", "expired"):
            _fail(src, SourceError(str(exc), "auth"))
            db.commit()
        raise


def check(db: Session, src: ResumeSource, conn: Connector | None = None) -> None:
    """Проверить вход и доступы; результат — в status, status_error, account."""
    try:
        def run(c, tok):
            acc = c.account(tok)
            return acc, c.access(tok, acc)
        acc, access = call(db, src, run)
    except SourceError as exc:
        _fail(src, exc)
        return
    src.account = {**acc, "access": access}
    src.status, src.status_error, src.checked_at = "ok", "", _now()


# Импорт
def imported_refs(db: Session, org: str, vacancy_id: str, kind: str) -> set[str]:
    rows = db.scalars(select(Candidate.source_ref).where(Candidate.organization_id == org,
                                                         Candidate.vacancy_id == vacancy_id,
                                                         Candidate.source == kind))
    return {r for r in rows if r}


def add_candidate(db: Session, v: Vacancy, src: ResumeSource, doc: ResumeDoc, user_id: str):
    """Кандидат из резюме площадки: текст сохраняется как .txt, дальше — как при загрузке файла.
    Возвращает (кандидат, задача анализа) или (None, причина, почему не добавлен)."""
    ref = doc.id[:128]
    dup = db.scalar(select(Candidate).where(Candidate.organization_id == v.organization_id,
                                            Candidate.vacancy_id == v.id, Candidate.source == src.kind,
                                            Candidate.source_ref == ref))
    fp = text_fingerprint(doc.text)
    dup = dup or db.scalar(select(Candidate).where(Candidate.organization_id == v.organization_id,
                                                   Candidate.vacancy_id == v.id, Candidate.text_hash == fp))
    if dup is not None:
        return None, f"уже в вакансии ({dup.display_name or dup.file_name})"
    anon = anonymize(doc.text)
    data = doc.text.encode("utf-8")
    key = f"{v.organization_id}/{v.id}/{uuid.uuid4().hex}"
    get_storage().put(key, data, "text/plain; charset=utf-8")
    # ФИО берётся из полей площадки, в текст для модели оно не попадает.
    name = doc.name or tr(f"Кандидат {src.name} {ref[:8]}")
    cand = Candidate(organization_id=v.organization_id, vacancy_id=v.id, file_name=f"{src.kind}-{ref}.txt"[:255],
                     content_type="text/plain", storage_key=key, display_name=name[:255], raw_text=doc.text,
                     anonymized_text=anon.text, text_hash=fp, status="uploaded", source=src.kind,
                     source_ref=ref, source_url=web_url(doc.url)[:512], source_account_id=src.id)
    db.add(cand)
    db.flush()
    job = jobs.enqueue(db, v.organization_id, "analyze_candidate", {"candidate_id": cand.id, "user_id": user_id})
    return cand, job
