"""Текст из RTF, ODT и DOC без внешних библиотек Python.

RTF и ODT разбираются своим кодом (стандартная библиотека). DOC (Word 97–2003) — двоичный
формат: его конвертирует LibreOffice, если он установлен (soffice в PATH).
"""
import io
import re
import shutil

# subprocess — только LibreOffice со списком аргументов, без shell (bandit B404).
import subprocess  # nosec B404
import tempfile
import zipfile
from pathlib import Path
from typing import NoReturn

# XML из файлов разбирается только через _parse_no_dtd: DTD и сущности запрещены (bandit B405).
from xml.etree import ElementTree as ET  # nosec B405

# Группы RTF, в которых нет текста документа.
_SKIP = {"fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "headerl",
         "headerr", "footerl", "footerr", "listtable", "listoverridetable", "rsidtbl", "generator",
         "themedata", "colorschememapping", "datastore", "latentstyles", "xmlnstbl", "filetbl",
         "revtbl", "pgdsctbl", "fldinst", "bkmkstart", "bkmkend"}
_TOKEN = re.compile(r"\\([a-zA-Z]+)(-?\d{1,10})? ?|\\'([0-9a-fA-F]{2})|\\([^a-zA-Z])|([{}])|([^\\{}\r\n]+)|[\r\n]+")
_BREAKS = {"par": "\n", "line": "\n", "row": "\n", "sect": "\n", "page": "\n", "tab": "\t", "cell": " | "}
_SPECIAL = {"emdash": "—", "endash": "–", "bullet": "•", "lquote": "‘", "rquote": "’",
            "ldblquote": "“", "rdblquote": "”", "~": "\u00a0", "_": "-"}


class DocFormatError(Exception):
    pass


def _char(code: int) -> str:
    """Символ из \\uN. Отрицательное N — тот же код минус 65536; несуществующий код — знак замены."""
    if code < 0:
        code += 65536
    return chr(code) if 0 <= code <= 0x10FFFF else "\ufffd"


def rtf_to_text(data: bytes) -> str:  # noqa: C901, PLR0912
    if not data.lstrip().startswith(b"{\\rtf"):
        raise DocFormatError("Файл не похож на RTF")
    src = data.decode("latin-1")
    m = re.search(r"\\ansicpg(\d+)", src[:4000])
    codepage = f"cp{m.group(1)}" if m else "cp1252"
    try:
        "".encode(codepage)
    except LookupError:
        codepage = "cp1252"
    out: list[str] = []
    pending = bytearray()  # байты \'hh копятся и декодируются вместе (многобайтные кодировки)
    stack: list[tuple[bool, int]] = []
    skip, uc, to_skip = False, 1, 0

    def flush() -> None:
        if pending:
            if not skip:
                out.append(pending.decode(codepage, errors="replace"))
            pending.clear()

    for word, arg, hexbyte, sym, brace, text in _TOKEN.findall(src):
        if hexbyte:
            if to_skip:
                to_skip -= 1
            else:
                pending.append(int(hexbyte, 16))
            continue
        flush()
        if brace == "{":
            stack.append((skip, uc))
        elif brace == "}":
            skip, uc = stack.pop() if stack else (False, 1)
        elif sym:
            if sym == "*":
                skip = True
            elif sym in "\\{}":
                if not skip:
                    out.append(sym)
            elif sym in _SPECIAL and not skip:
                out.append(_SPECIAL[sym])
        elif word:
            if word in _SKIP:
                skip = True
            elif word == "uc" and arg:
                uc = max(int(arg), 0)
            elif word == "u" and arg:
                if not skip:
                    out.append(_char(int(arg)))
                to_skip = uc
            elif not skip:
                if word in _BREAKS:
                    out.append(_BREAKS[word])
                elif word in _SPECIAL:
                    out.append(_SPECIAL[word])
        elif text:
            if to_skip:
                n = min(to_skip, len(text))
                text, to_skip = text[n:], to_skip - n  # noqa: PLW2901
            if not skip:
                out.append(text)
    flush()
    return "".join(out)


_NS_TEXT = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
_NS_TABLE = "urn:oasis:names:tc:opendocument:xmlns:table:1.0"
MAX_XML = 20 * 1024 * 1024
# <text:s text:c="N"/> — N пробелов подряд. Число задаёт файл: без предела он занял бы всю память.
MAX_SPACES = 1000


def _spaces(count: str) -> str:
    return " " * min(int(count), MAX_SPACES) if re.fullmatch(r"[0-9]{1,9}", count) else " "


class _DTDForbiddenError(Exception):
    pass


def _forbid_dtd(*_args) -> NoReturn:
    raise _DTDForbiddenError


def _parse_no_dtd(raw: bytes):
    """XML без DTD. Сначала проход expat: его обработчики обрывают разбор на <!DOCTYPE> и <!ENTITY>
    в любой кодировке файла (проверка по байтам UTF-16 не увидела бы). Потом обычный разбор."""
    from xml.parsers import expat

    probe = expat.ParserCreate()
    probe.StartDoctypeDeclHandler = _forbid_dtd
    probe.EntityDeclHandler = _forbid_dtd
    probe.ExternalEntityRefHandler = _forbid_dtd
    try:
        probe.Parse(raw, True)  # nosec B314
    except _DTDForbiddenError:
        raise ET.ParseError("DTD и объявления сущностей в документе запрещены") from None
    except expat.ExpatError as exc:
        raise ET.ParseError(str(exc)) from None
    return ET.fromstring(raw)  # nosec B314  # noqa: S314


def odt_to_text(data: bytes) -> str:  # noqa: C901
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
        info = zf.getinfo("content.xml")
    except Exception as exc:  # zipfile бросает разные исключения на битых архивах (нашёл фаззинг)
        raise DocFormatError("Файл не похож на ODT") from exc
    if info.file_size > MAX_XML:
        raise DocFormatError("Документ слишком большой")
    try:
        raw = zf.read(info)
    except Exception as exc:  # архив повреждён, зашифрован или сжат неизвестным способом
        raise DocFormatError(f"Не удалось прочитать ODT: {exc}") from exc
    if len(raw) > MAX_XML:
        raise DocFormatError("Документ слишком большой")
    # В content.xml настоящего ODT нет DTD. <!DOCTYPE>/<!ENTITY> — признак XML-бомбы («billion laughs»)
    # или внешних сущностей: такой файл не разбираем (_parse_no_dtd).
    try:
        root = _parse_no_dtd(raw)
    except ET.ParseError as exc:
        raise DocFormatError(f"Не удалось прочитать ODT: {exc}") from exc
    lines: list[str] = []

    def inline(el) -> str:
        parts = [el.text or ""]
        for ch in el:
            tag = ch.tag
            if tag == f"{{{_NS_TEXT}}}s":
                parts.append(_spaces(ch.get(f"{{{_NS_TEXT}}}c", "1")))
            elif tag == f"{{{_NS_TEXT}}}tab":
                parts.append("\t")
            elif tag == f"{{{_NS_TEXT}}}line-break":
                parts.append("\n")
            elif tag != f"{{{_NS_TEXT}}}note":
                parts.append(inline(ch))
            parts.append(ch.tail or "")
        return "".join(parts)

    def walk(el) -> None:
        for ch in el:
            if ch.tag in (f"{{{_NS_TEXT}}}p", f"{{{_NS_TEXT}}}h"):
                lines.append(inline(ch))
            elif ch.tag == f"{{{_NS_TABLE}}}table-row":
                cells = [" ".join(inline(p) for p in cell.iter(f"{{{_NS_TEXT}}}p"))
                         for cell in ch.iter(f"{{{_NS_TABLE}}}table-cell")]
                lines.append(" | ".join(cells))
            else:
                walk(ch)

    try:
        walk(root)
    except RecursionError as exc:  # тысячи вложенных тегов: у настоящих документов такого не бывает
        raise DocFormatError("Не удалось прочитать ODT: слишком большая вложенность") from exc
    return "\n".join(lines)


def libreoffice() -> str | None:
    return shutil.which("soffice") or shutil.which("libreoffice")


def doc_to_text(data: bytes, timeout: int = 90) -> str:
    office = libreoffice()
    if office is None:
        raise DocFormatError("Формат DOC (Word 97–2003) читается через LibreOffice, а он не установлен. "
                             "Сохраните файл как DOCX или PDF.")
    with tempfile.TemporaryDirectory(prefix="hra-doc-") as tmp:
        src = Path(tmp) / "resume.doc"
        src.write_bytes(data)
        # Отдельный профиль: не мешает LibreOffice пользователя и не зависит от его настроек.
        profile = (Path(tmp) / "profile").as_uri()
        try:
            # Путь к soffice из PATH, список аргументов без shell; имя входного файла задаём сами.
            subprocess.run([office, f"-env:UserInstallation={profile}", "--headless", "--norestore",  # nosec B603  # noqa: S603
                            "--convert-to", "txt:Text (encoded):UTF8", "--outdir", tmp, str(src)],
                           check=True, capture_output=True, timeout=timeout)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as exc:
            raise DocFormatError("LibreOffice не смог прочитать DOC") from exc
        out = Path(tmp) / "resume.txt"
        if not out.is_file():
            raise DocFormatError("LibreOffice не смог прочитать DOC")
        return out.read_text(encoding="utf-8-sig", errors="replace")
