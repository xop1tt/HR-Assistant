"""Настройки обновлений в БД, проверка канала и автоскачивание (API и воркер)."""
from __future__ import annotations

import fcntl
import hashlib
import logging
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import SessionLocal, close_session
from ..models import UpdateSettings
from . import core

log = logging.getLogger(__name__)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def get_row(db: Session) -> UpdateSettings:
    row = db.get(UpdateSettings, 1)
    if row is None:
        # По умолчанию стабильный канал: бету включает только администратор сам.
        row = UpdateSettings(id=1, channel="stable", auto_download=True)
        db.add(row)
        db.flush()
    return row


@contextmanager
def _lock():
    """Одна проверка за раз на сервер (API и воркер работают с одной папкой)."""
    root = Path(get_settings().updates_dir)
    root.mkdir(parents=True, exist_ok=True)
    with open(root / ".lock", "w") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
            return
        try:
            yield True
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


def _set(**values) -> None:
    db = SessionLocal()
    try:
        row = get_row(db)
        for k, v in values.items():
            setattr(row, k, v)
        db.commit()
    finally:
        close_session(db)


def check(download: bool | None = None) -> None:
    """Проверить выбранный канал и, если включено автоскачивание (или download=True),
    скачать и проверить новую версию. Ошибки сохраняются в настройках для показа в окне."""
    s = get_settings()
    if not s.updates_enabled:
        return
    db = SessionLocal()
    try:
        row = get_row(db)
        db.commit()
        channel, auto = row.channel, row.auto_download
    finally:
        close_session(db)
    want_download = auto if download is None else download
    if download is None and core.current_version_parsed() is None:
        want_download = False  # сборка разработчика: только проверка, скачивание вручную

    with _lock() as got:
        if not got:
            return
        _set(state="checking")
        try:
            m = core.fetch_manifest(channel)
            available = None
            if m is not None:
                available = m.summary() | {"size": m.bundle["size"], "newer": core.is_newer(m)}
            _set(available=available, last_check_at=_now(), last_error="",
                 state="downloading" if (m and want_download and available["newer"]) else "idle")
            if m is None or not available["newer"] or not want_download:
                return
            if _downloaded_matches(m):
                _set(state="idle", downloaded_version=str(m.version))
                return
            core.download(m)
            _set(state="idle", downloaded_version=str(m.version))
            log.info("update %s downloaded and verified", m.version)
        except core.UpdateError as exc:
            log.warning("update check failed: %s", exc)
            _set(state="idle", last_error=str(exc), last_check_at=_now())
        except Exception as exc:  # не роняем воркер
            log.exception("update check failed")
            _set(state="idle", last_error=f"Внутренняя ошибка: {exc.__class__.__name__}", last_check_at=_now())


def _downloaded_matches(m: core.Manifest) -> bool:
    f = Path(get_settings().updates_dir) / str(m.version) / m.bundle["name"]
    if not f.is_file():
        return False
    h = hashlib.sha256()
    with f.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest() == m.bundle["sha256"]


_next_check = 0.0


def maybe_check() -> None:
    """Вызывается из цикла воркера: проверка раз в update_check_hours."""
    global _next_check
    s = get_settings()
    if not s.updates_enabled or time.monotonic() < _next_check:
        return
    _next_check = time.monotonic() + max(s.update_check_hours, 0.25) * 3600
    check()
