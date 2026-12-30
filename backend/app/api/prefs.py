"""Личные настройки пользователя: внешний вид и состояние интерфейса.

Хранятся в базе, а не в localStorage браузера: у настольной программы движок слушает случайный порт,
поэтому адрес интерфейса (и его localStorage) меняется при каждом запуске. На сервере компании
так же настройки следуют за сотрудником на любой компьютер.
"""
import io
import logging
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator

from ..audit import audit
from ..storage import get_storage
from .deps import Ctx, ctx

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/me")

HEX = r"^#[0-9a-fA-F]{6}$"
# Встроенные фоны интерфейса (лежат в сборке интерфейса, а не в базе).
BUILTIN = ("graphite", "dusk", "aurora", "dunes", "grid", "waves")
# Колонки таблицы кандидатов, которые можно скрыть.
COLUMNS = ("score", "coverage", "recommendation", "decision", "uploaded", "consent")
MAX_BG_BYTES = 15 * 1024 * 1024
MAX_BG_SIDE = 2560
MAX_BG_PIXELS = 60_000_000


class Appearance(BaseModel):
    """Внешний вид. Все поля ограничены: в базу не попадает произвольный текст или CSS."""

    bg_mode: Literal["none", "image", "color", "gradient"] = "none"
    # upload — своя картинка пользователя, иначе один из встроенных фонов.
    bg_image: str = Field(default="graphite", max_length=16)
    bg_color: str = Field(default="#101317", pattern=HEX)
    gradient: list[str] = Field(default_factory=lambda: ["#141821", "#1d1530"], min_length=2, max_length=4)
    gradient_angle: int = Field(default=135, ge=0, le=360)
    # Затемнение фона, %: чем больше, тем лучше читается текст поверх картинки.
    dim: int = Field(default=55, ge=0, le=90)
    # Непрозрачность панелей, %.
    panel_opacity: int = Field(default=92, ge=60, le=100)
    blur: bool = False
    accent: str = Field(default="#4C8DFF", pattern=HEX)
    density: Literal["compact", "normal", "comfortable"] = "normal"
    font_scale: int = Field(default=100, ge=85, le=130)
    motion: Literal["system", "reduce"] = "system"
    contrast: Literal["normal", "high"] = "normal"
    # Тёмная по умолчанию: у тех, кто уже работает в программе, вид сам не меняется.
    theme: Literal["light", "dark", "system"] = "dark"
    # None — язык ещё не выбирали: интерфейс берёт выбранный на экране входа (cookie hra_lang).
    language: Literal["ru", "en"] | None = None

    @field_validator("bg_image")
    @classmethod
    def _image(cls, v: str) -> str:
        if v != "upload" and v not in BUILTIN:
            raise ValueError("Неизвестный фон")
        return v

    @field_validator("gradient")
    @classmethod
    def _gradient(cls, v: list[str]) -> list[str]:
        import re

        if not all(re.fullmatch(HEX, x) for x in v):
            raise ValueError("Цвета градиента в формате #RRGGBB")
        return v


class UIState(BaseModel):
    rail_collapsed: bool = False
    evidence_open: bool = True
    # Предлагать отправить отчёт после сбоя. Без согласия человека отчёт не уходит в любом случае.
    crash_reports: bool = True
    # Просмотренные уведомления: идентификатор → сколько было (кандидатов, ошибок). Стало больше — снова новое.
    seen_notes: dict[str, int] = Field(default_factory=dict)
    columns: list[str] = Field(default_factory=lambda: list(COLUMNS), max_length=len(COLUMNS))

    @field_validator("seen_notes")
    @classmethod
    def _seen(cls, v: dict[str, int]) -> dict[str, int]:
        return {k[:64]: n for k, n in list(v.items())[:500]}

    @field_validator("columns")
    @classmethod
    def _columns(cls, v: list[str]) -> list[str]:
        return [x for x in dict.fromkeys(v) if x in COLUMNS]


class Prefs(BaseModel):
    appearance: Appearance = Field(default_factory=Appearance)
    ui: UIState = Field(default_factory=UIState)


class PrefsOut(Prefs):
    # Номер версии своей картинки: меняется при каждой загрузке, чтобы браузер не показывал старую.
    background_version: int = 0


def _bg_key(c: Ctx) -> str:
    return f"appearance/{c.org}/{c.user.id}.webp"


def _stored(c: Ctx) -> dict:
    return dict(c.user.prefs or {})


def _out(raw: dict) -> PrefsOut:
    try:
        base = Prefs.model_validate({k: raw[k] for k in ("appearance", "ui") if k in raw})
    except Exception:  # noqa: BLE001 — старые или повреждённые настройки не должны ломать вход
        base = Prefs()
    return PrefsOut(**base.model_dump(), background_version=int(raw.get("background_version", 0) or 0))


@router.get("/prefs", response_model=PrefsOut)
def get_prefs(c: Annotated[Ctx, Depends(ctx)]):
    return _out(_stored(c))


@router.put("/prefs", response_model=PrefsOut)
def put_prefs(body: Prefs, c: Annotated[Ctx, Depends(ctx)]):
    raw = _stored(c)
    if body.appearance.bg_mode == "image" and body.appearance.bg_image == "upload" and not raw.get("background_version"):
        raise HTTPException(400, "Сначала загрузите картинку")
    raw.update(body.model_dump())
    c.user.prefs = raw
    c.db.commit()
    return _out(raw)


def _normalize_image(data: bytes, square: int = 0) -> bytes:
    """Проверить картинку и пересохранить: без метаданных (EXIF, геометки), не больше 2560 px по стороне.
    square — обрезать по центру до квадрата этой стороны (фото учётной записи)."""
    from PIL import Image, ImageOps, UnidentifiedImageError

    Image.MAX_IMAGE_PIXELS = MAX_BG_PIXELS
    try:
        with Image.open(io.BytesIO(data)) as probe:
            fmt = probe.format
            probe.verify()
        if fmt not in ("JPEG", "PNG", "WEBP"):
            raise HTTPException(400, "Подойдёт картинка JPG, PNG или WebP")
        with Image.open(io.BytesIO(data)) as src:
            img = ImageOps.exif_transpose(src).convert("RGB")
            if square:
                img = ImageOps.fit(img, (square, square))
            else:
                img.thumbnail((MAX_BG_SIDE, MAX_BG_SIDE))
            out = io.BytesIO()
            img.save(out, "WEBP", quality=82, method=4)
            return out.getvalue()
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError):
        raise HTTPException(400, "Не удалось прочитать картинку") from None


@router.put("/background", response_model=PrefsOut)
async def upload_background(file: Annotated[UploadFile, File()], c: Annotated[Ctx, Depends(ctx)]):
    data = await file.read(MAX_BG_BYTES + 1)
    if len(data) > MAX_BG_BYTES:
        raise HTTPException(413, "Картинка больше 15 МБ")
    webp = _normalize_image(data)
    get_storage().put(_bg_key(c), webp, "image/webp")
    raw = _stored(c)
    raw["background_version"] = int(raw.get("background_version", 0) or 0) + 1
    ap = dict(raw.get("appearance") or Appearance().model_dump())
    ap.update(bg_mode="image", bg_image="upload")
    raw["appearance"] = ap
    c.user.prefs = raw
    c.db.commit()
    audit(c.db, c.org, c.user.id, "user.background", "user", c.user.id, bytes=len(webp))
    return _out(raw)


@router.get("/background")
def get_background(c: Annotated[Ctx, Depends(ctx)]):
    if not _stored(c).get("background_version"):
        raise HTTPException(404, "Картинка не загружена")
    try:
        data = get_storage().get(_bg_key(c))
    except Exception:  # noqa: BLE001 — у каждого хранилища (папка, S3) свои исключения
        raise HTTPException(404, "Картинка не найдена") from None
    # Своя картинка видна только её владельцу: кешируем в браузере, но не в общих прокси.
    return Response(data, media_type="image/webp", headers={"Cache-Control": "private, max-age=31536000"})


@router.delete("/background", response_model=PrefsOut)
def delete_background(c: Annotated[Ctx, Depends(ctx)]):
    try:
        get_storage().delete(_bg_key(c))
    except Exception:
        log.warning("background delete failed", exc_info=True)
    raw = _stored(c)
    raw["background_version"] = 0
    ap = dict(raw.get("appearance") or Appearance().model_dump())
    if ap.get("bg_image") == "upload":
        ap.update(bg_mode="none", bg_image="graphite")
    raw["appearance"] = ap
    c.user.prefs = raw
    c.db.commit()
    return _out(raw)


# ---------- Фото учётной записи ----------
AVATAR_SIDE = 256


class AvatarOut(BaseModel):
    avatar_version: int


def _avatar_key(c: Ctx) -> str:
    return f"avatars/{c.org}/{c.user.id}.webp"


@router.put("/avatar", response_model=AvatarOut)
async def upload_avatar(file: Annotated[UploadFile, File()], c: Annotated[Ctx, Depends(ctx)]):
    data = await file.read(MAX_BG_BYTES + 1)
    if len(data) > MAX_BG_BYTES:
        raise HTTPException(413, "Картинка больше 15 МБ")
    webp = _normalize_image(data, square=AVATAR_SIDE)
    get_storage().put(_avatar_key(c), webp, "image/webp")
    raw = _stored(c)
    raw["avatar_version"] = int(raw.get("avatar_version", 0) or 0) + 1
    c.user.prefs = raw
    audit(c.db, c.org, c.user.id, "user.avatar", "user", c.user.id, bytes=len(webp))
    c.db.commit()
    return AvatarOut(avatar_version=raw["avatar_version"])


@router.get("/avatar")
def get_avatar(c: Annotated[Ctx, Depends(ctx)]):
    if not _stored(c).get("avatar_version"):
        raise HTTPException(404, "Фото не загружено")
    try:
        data = get_storage().get(_avatar_key(c))
    except Exception:  # noqa: BLE001 — у каждого хранилища (папка, S3) свои исключения
        raise HTTPException(404, "Фото не найдено") from None
    return Response(data, media_type="image/webp", headers={"Cache-Control": "private, max-age=31536000"})


@router.delete("/avatar", response_model=AvatarOut)
def delete_avatar(c: Annotated[Ctx, Depends(ctx)]):
    try:
        get_storage().delete(_avatar_key(c))
    except Exception:
        log.warning("avatar delete failed", exc_info=True)
    raw = _stored(c)
    raw["avatar_version"] = 0
    c.user.prefs = raw
    c.db.commit()
    return AvatarOut(avatar_version=0)
