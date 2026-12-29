"""Загрузка резюме архивом ZIP с защитой от zip-бомб и опасных путей."""
import io
import zipfile

from ..config import get_settings
from .extraction import SUPPORTED_EXTENSIONS

MAX_FILES = 100
ZIP_MAX_BYTES = 100 * 1024 * 1024  # сам архив
ZIP_MAX_UNPACKED = 200 * 1024 * 1024  # всё содержимое после распаковки
CONTENT_TYPES = {".pdf": "application/pdf", ".txt": "text/plain",
                 ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                 ".doc": "application/msword", ".rtf": "application/rtf",
                 ".odt": "application/vnd.oasis.opendocument.text"}


class ZipError(Exception):
    pass


def safe_name(name: str) -> str:
    """Только имя файла, без каталогов и управляющих символов."""
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    base = "".join(ch for ch in base if ch.isprintable()).strip() or "resume"
    return base[-200:]


def unpack_zip(data: bytes, limit: int = MAX_FILES) -> list[tuple[str, bytes, str]]:
    """Резюме из архива. limit — сколько ещё файлов можно принять в этой загрузке: распаковывается
    не больше limit + 1 файла (лишний — чтобы вызывающий увидел превышение и сообщил о лимите)."""
    if len(data) > ZIP_MAX_BYTES:
        raise ZipError("Архив больше 100 МБ")
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except Exception as exc:  # не только BadZipFile: битый архив даёт и ValueError, и struct.error
        raise ZipError("Файл не похож на ZIP-архив") from exc
    per_file = get_settings().max_upload_mb * 1024 * 1024
    out: list[tuple[str, bytes, str]] = []
    total = 0
    with zf:
        for info in zf.infolist():
            if info.is_dir() or info.flag_bits & 0x1:  # каталоги и зашифрованные файлы пропускаем
                continue
            name = safe_name(info.filename)
            if name.startswith((".", "__MACOSX")) or "__MACOSX/" in info.filename:
                continue
            ext = name[name.rfind("."):].lower() if "." in name else ""
            if ext not in SUPPORTED_EXTENSIONS:
                continue
            if info.file_size > per_file:
                continue
            if len(out) > limit:
                break  # места в этой загрузке больше нет: вызывающий сообщит о лимите, остальное не распаковываем
            if total + info.file_size > ZIP_MAX_UNPACKED or len(out) >= MAX_FILES:
                raise ZipError(f"В архиве слишком много данных: не больше {MAX_FILES} резюме и 200 МБ")
            try:
                with zf.open(info) as fh:
                    content = fh.read(per_file + 1)  # не доверяем заявленному размеру
            except Exception:  # nosec B112  # noqa: BLE001, S112 — zipfile бросает разные исключения на битых архивах (нашёл фаззинг)
                continue  # файл повреждён или сжат неизвестным способом: остальные читаем
            # Считаем то, что реально распаковалось: заявленный в архиве размер можно подделать.
            total += len(content)
            if len(content) > per_file:
                continue
            if total > ZIP_MAX_UNPACKED:
                raise ZipError(f"В архиве слишком много данных: не больше {MAX_FILES} резюме и 200 МБ")
            out.append((name, content, CONTENT_TYPES[ext]))
    if not out:
        raise ZipError("В архиве нет резюме в PDF, DOCX, DOC, RTF, ODT или TXT")
    return out
