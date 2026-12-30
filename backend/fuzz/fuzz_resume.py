"""Фаззинг разбора резюме (Atheris): файл присылает посторонний человек, поэтому разбор обязан
выдержать любые байты. Правило одно: либо текст, который примет база данных, либо понятная ошибка
ExtractionError / ZipError. Любое другое исключение, зависание или рост памяти — ошибка программы.

    pip install --require-hashes -r requirements.txt -c requirements-lock.txt -r fuzz/requirements.txt
    python fuzz/fuzz_resume.py -max_total_time=60

Найденный файл лежит рядом (crash-…); повторить: python fuzz/fuzz_resume.py crash-…
После исправления такой случай добавляют в tests/test_extraction.py.
"""
import io
import logging
import os
import sys
import tempfile
import zipfile
from contextlib import suppress
from pathlib import Path

import atheris

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("HRA_OCR_ENABLED", "false")  # tesseract — отдельная программа, её здесь не проверяем

with atheris.instrument_imports(include=["app.services", "docx", "pypdf"]):
    from app.services import extraction, zipupload

ODT = ('<o xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
       'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">')
DOCX = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'


def zipped(name: str, content: bytes) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(name, content)
    return buf.getvalue()


def docx_with(document: bytes) -> bytes:
    """Настоящий DOCX, в котором текст документа (document.xml) заменён."""
    from docx import Document

    src, out = io.BytesIO(), io.BytesIO()
    Document().save(src)
    with zipfile.ZipFile(src) as a, zipfile.ZipFile(out, "w") as b:
        for item in a.namelist():
            b.writestr(item, document if item == "word/document.xml" else a.read(item))
    return out.getvalue()


def check(data: bytes, name: str) -> None:
    try:
        text = extraction.extract_text(data, name)
    except extraction.ExtractionError:
        return
    text.encode()  # одиночные суррогаты база не примет
    if "\x00" in text:
        raise AssertionError("в тексте остался нулевой байт")
    extraction.text_fingerprint(text)


def one_input(data: bytes) -> None:
    kind, body = data[:1], data[1:]
    if kind == b"r":
        check(body if body.startswith(b"{\\rtf") else b"{\\rtf1 " + body, "a.rtf")
    elif kind == b"o":  # сам XML, без угадывания структуры ZIP
        check(zipped("content.xml", body), "a.odt")
    elif kind == b"O":
        check(body, "a.odt")
    elif kind == b"p":
        check(body, "a.pdf")
    elif kind == b"d":
        check(docx_with(body), "a.docx")
    elif kind == b"D":
        check(body, "a.docx")
    elif kind == b"t":
        check(body, "a.txt")
    elif kind == b"z":
        with suppress(zipupload.ZipError):
            zipupload.unpack_zip(body)


def seeds(folder: Path) -> None:
    """Начальные примеры каждого формата: от них фаззер идёт к необычным файлам."""
    pdf = (b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
           b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/Contents 4 0 R"
           b"/Resources<</Font<</F<</Type/Font/Subtype/Type1/BaseFont/Arial>>>>>>>>endobj\n"
           b"4 0 obj<</Length 24>>stream\nBT /F 9 Tf (Resume) Tj ET\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF")
    samples = {
        "rtf": b"r{\\rtf1\\ansi\\ansicpg1251\\uc1\\u1055?\\'cf\\par{\\*\\fonttbl x}\\tab\\cell\\row text}",
        "odt": b"o" + (ODT + '<text:p>a<text:s text:c="3"/><text:tab/>b<text:note/>c</text:p><table:table-row>'
                       "<table:table-cell><text:p>d</text:p></table:table-cell></table:table-row></o>").encode(),
        "odt-zip": b"O" + zipped("content.xml", (ODT + "<text:p>a</text:p></o>").encode()),
        "pdf": b"p" + pdf,
        "docx": b"d" + (DOCX + "<w:p><w:r><w:t>a</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>"
                        "</w:body></w:document>").encode(),
        "docx-zip": b"D" + docx_with((DOCX + "</w:body></w:document>").encode()),
        "txt": b"t" + "Резюме".encode("cp1251"),
        "zip": b"z" + zipped("a.txt", b"resume"),
    }
    for name, content in samples.items():
        (folder / name).write_bytes(content)


def main() -> None:
    logging.getLogger().setLevel(logging.CRITICAL + 1)  # pypdf подробно описывает каждый битый файл
    with tempfile.TemporaryDirectory(prefix="hra-fuzz-") as tmp:
        args = sys.argv
        if not any(not a.startswith("-") for a in args[1:]):  # файл или своя папка примеров не заданы
            seeds(Path(tmp))
            args = [*args, tmp]
        atheris.Setup([*args, "-timeout=20", "-rss_limit_mb=3072"], one_input)
        atheris.Fuzz()


if __name__ == "__main__":
    main()
