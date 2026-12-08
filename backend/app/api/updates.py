"""Окно «Настройки → Обновления»: канал (stable/beta), автоскачивание, проверка сейчас."""
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select

from ..audit import audit
from ..config import get_settings
from ..models import Organization
from ..updates import core, service
from .deps import Ctx, admin_ctx

router = APIRouter(prefix="/api/updates")


class UpdateStatus(BaseModel):
    enabled: bool
    can_manage: bool
    current_version: str
    channel: Literal["stable", "beta"]
    auto_download: bool
    signature_configured: bool
    state: str
    last_check_at: datetime | None
    last_error: str
    available: dict | None
    update_available: bool
    downloaded_version: str | None


class UpdatePatch(BaseModel):
    channel: Literal["stable", "beta"] | None = None
    auto_download: bool | None = None


def _can_manage(c: Ctx) -> bool:
    """Канал общий для всего сервера. В установке с открытой регистрацией (SaaS) его меняют
    только администраторы первой организации — владельца установки."""
    if not get_settings().allow_signup:
        return True
    first = c.db.scalars(select(Organization.id).order_by(Organization.created_at, Organization.id).limit(1)).first()
    return first == c.org


def _status(c: Ctx) -> UpdateStatus:
    row = service.get_row(c.db)
    c.db.commit()
    try:
        signed = core.public_key() is not None
    except core.UpdateError:
        signed = False
    avail = row.available
    return UpdateStatus(
        enabled=get_settings().updates_enabled, can_manage=_can_manage(c), current_version=core.current_version(),
        channel=row.channel, auto_download=row.auto_download, signature_configured=signed, state=row.state,
        last_check_at=row.last_check_at, last_error=row.last_error, available=avail,
        update_available=bool(avail and avail.get("newer") and avail.get("version") != row.downloaded_version),
        downloaded_version=row.downloaded_version,
    )


def _manager(c: Ctx = Depends(admin_ctx)) -> Ctx:
    if not _can_manage(c):
        raise HTTPException(403, "Обновления сервера настраивает администратор установки")
    return c


@router.get("", response_model=UpdateStatus)
def get_status(c: Ctx = Depends(admin_ctx)):
    return _status(c)


@router.put("", response_model=UpdateStatus)
def update_settings(body: UpdatePatch, background: BackgroundTasks, c: Ctx = Depends(_manager)):
    row = service.get_row(c.db)
    changes = body.model_dump(exclude_none=True)
    channel_changed = "channel" in changes and changes["channel"] != row.channel
    for k, v in changes.items():
        setattr(row, k, v)
    if channel_changed:
        row.available = None  # прежний канал больше не актуален
    row.updated_by = c.user.id
    audit(c.db, c.org, c.user.id, "updates.settings", "update_settings", "1", **changes)
    c.db.commit()
    if channel_changed and get_settings().updates_enabled:
        background.add_task(service.check)
    return _status(c)


@router.post("/check", response_model=UpdateStatus)
def check_now(background: BackgroundTasks, download: bool = False, c: Ctx = Depends(_manager)):
    """Проверить канал сейчас. download=true — скачать найденную версию, даже если
    автоскачивание выключено. Скачивание идёт в фоне, статус обновляется."""
    if not get_settings().updates_enabled:
        raise HTTPException(409, "Обновления отключены на сервере (HRA_UPDATES_ENABLED=false)")
    audit(c.db, c.org, c.user.id, "updates.check", "update_settings", "1", download=download)
    c.db.commit()
    background.add_task(service.check, True if download else None)
    return _status(c)
