"""Перенос данных из программы на сервер: запуск на компьютере и приём на сервере."""
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Body, Depends, HTTPException
from pydantic import BaseModel, Field

from .. import jobs
from ..audit import audit
from ..config import get_settings
from ..services import transfer
from .deps import Ctx, admin_ctx

router = APIRouter(prefix="/api")


class TransferIn(BaseModel):
    server_url: str = Field(min_length=8, max_length=512)
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=1, max_length=256)
    # Код второго шага, если на сервере он включён у этого владельца.
    code: str = Field(default="", max_length=32)


@router.post("/transfer")
def start_transfer(body: TransferIn, c: Annotated[Ctx, Depends(admin_ctx)]):
    """На компьютере: войти на сервер и отправить туда все вакансии. Пароль не сохраняется."""
    if not get_settings().local_mode:
        raise HTTPException(403, "Перенос запускается из программы, работающей на компьютере")
    try:
        transfer.start(c.org, body.server_url, body.email, body.password, body.code)
    except transfer.TransferError as exc:
        raise HTTPException(422, str(exc)) from exc
    audit(c.db, c.org, c.user.id, "org.transfer", "organization", c.org, server=transfer.progress.server)
    c.db.commit()
    return transfer.progress.snapshot()


@router.get("/transfer")
def transfer_status(_c: Annotated[Ctx, Depends(admin_ctx)]):
    return transfer.progress.snapshot()


@router.post("/admin/import")
def import_batch(background: BackgroundTasks, body: Annotated[dict, Body()], c: Annotated[Ctx, Depends(admin_ctx)]):
    """На сервере: принять порцию данных из программы. Повтор безопасен: существующее пропускается."""
    if get_settings().local_mode:
        raise HTTPException(403, "Принимать данные может только сервер")
    try:
        res = transfer.import_batch(c.db, c.org, c.user.id, body)
    except (transfer.TransferError, KeyError, ValueError, TypeError) as exc:
        c.db.rollback()
        raise HTTPException(422, str(exc) if isinstance(exc, transfer.TransferError) else "Неверный формат данных") from exc
    queued = res.pop("jobs")
    if res["added"]:
        audit(c.db, c.org, c.user.id, "org.import", "vacancy", body["vacancy"]["id"], added=res["added"])
    c.db.commit()
    jobs.dispatch(background, queued)
    return res
