"""Текст из RTF, ODT и DOC без внешних библиотек Python.

RTF и ODT разбираются своим кодом (стандартная библиотека). DOC (Word 97–2003) — двоичный
формат: его конвертирует LibreOffice, если он установлен (soffice в PATH).
"""
import io
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

# Группы RTF, в которых нет текста документа.
_SKIP = {"fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "headerl",
         "headerr", "footerl", "footerr", "listtable", "listoverridetable", "rsidtbl", "generator",
         "themedata", "colorschememapping", "datastore", "latentstyles", "xmlnstbl", "filetbl",
         "revtbl", "pgdsctbl", "fldinst", "bkmkstart", "bkmkend"}
_TOKEN = re.compile(r"\\([a-zA-Z]+)(-?\d+)? ?|\\'([0-9a-fA-F]{2})|\\([^a-zA-Z])|([{}])|([^\\{}\r\n]+)|[\r\n]+")
_BREAKS = {"par": "\n", "line": "\n", "row": "\n", "sect": "\n", "page": "\n", "tab": "\t", "cell": " | "}
_SPECIAL = {"emdash": "—", "endash": "–", "bullet": "•", "lquote": "‘", "rquote": "’",
            "ldblquote": "“", "rdblquote": "”", "~": "\u00a0", "_": "-"}


class DocFormatError(Exception):
    pass


def rtf_to_text(data: bytes) -> str:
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
                uc = int(arg)
            elif word == "u" and arg:
                code = int(arg)
                if not skip:
                    out.append(chr(code + 65536 if code < 0 else code))
                to_skip = uc
            elif not skip:
                if word in _BREAKS:
                    out.append(_BREAKS[word])
                elif word in _SPECIAL:
                    out.append(_SPECIAL[word])
        elif text:
            if to_skip:
                n = min(to_skip, len(text))
                text, to_skip = text[n:], to_skip - n
            if not skip:
                out.append(text)
    flush()
    return "".join(out)


_NS_TEXT = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
_NS_TABLE = "urn:oasis:names:tc:opendocument:xmlns:table:1.0"
MAX_XML = 20 * 1024 * 1024


def odt_to_text(data: bytes) -> str:
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
        info = zf.getinfo("content.xml")
    except (zipfile.BadZipFile, KeyError) as exc:
        raise DocFormatError("Файл не похож на ODT") from exc
    if info.file_size > MAX_XML:
        raise DocFormatError("Документ слишком большой")
    try:
        root = ET.fromstring(zf.read(info))
    except ET.ParseError as exc:
        raise DocFormatError(f"Не удалось прочитать ODT: {exc}") from exc
    lines: list[str] = []

    def inline(el) -> str:
        parts = [el.text or ""]
        for ch in el:
            tag = ch.tag
            if tag == f"{{{_NS_TEXT}}}s":
                parts.append(" " * int(ch.get(f"{{{_NS_TEXT}}}c", "1")))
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
                cells = []
                for cell in ch.iter(f"{{{_NS_TABLE}}}table-cell"):
                    cells.append(" ".join(inline(p) for p in cell.iter(f"{{{_NS_TEXT}}}p")))
                lines.append(" | ".join(cells))
            else:
                walk(ch)

    walk(root)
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
            subprocess.run([office, f"-env:UserInstallation={profile}", "--headless", "--norestore",
                            "--convert-to", "txt:Text (encoded):UTF8", "--outdir", tmp, str(src)],
                           check=True, capture_output=True, timeout=timeout)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as exc:
            raise DocFormatError("LibreOffice не смог прочитать DOC") from exc
        out = Path(tmp) / "resume.txt"
        if not out.is_file():
            raise DocFormatError("LibreOffice не смог прочитать DOC")
        return out.read_text(encoding="utf-8-sig", errors="replace")
