import io
import zipfile

import pytest

from app.services.extraction import ExtractionError, extract_text


def make_pdf(text: str) -> bytes:
    """Минимальный PDF с одной страницей и латинским текстом."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode()
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = []
    for i, body in enumerate(objs, 1):
        offsets.append(out.tell())
        out.write(b"%d 0 obj\n" % i + body + b"\nendobj\n")
    xref = out.tell()
    out.write(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1))
    for off in offsets:
        out.write(b"%010d 00000 n \n" % off)
    out.write(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref))
    return out.getvalue()


def make_docx(paragraphs: list[str]) -> bytes:
    from docx import Document

    doc = Document()
    for p in paragraphs:
        doc.add_paragraph(p)
    table = doc.add_table(rows=1, cols=2)
    table.rows[0].cells[0].text = "Навык"
    table.rows[0].cells[1].text = "PostgreSQL"
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def test_txt_utf8_and_cp1251():
    assert extract_text("Опыт Python".encode(), "a.txt") == "Опыт Python"
    assert extract_text("Опыт Python".encode("cp1251"), "a.txt") == "Опыт Python"


def test_pdf():
    assert "Senior Python developer" in extract_text(make_pdf("Senior Python developer"), "cv.PDF")


def test_docx_with_table():
    text = extract_text(make_docx(["Иван Петров", "FastAPI 3 года"]), "cv.docx")
    assert "FastAPI 3 года" in text and "PostgreSQL" in text


def test_unsupported_and_empty():
    with pytest.raises(ExtractionError):
        extract_text(b"data", "cv.rtf")  # не RTF внутри
    with pytest.raises(ExtractionError):
        extract_text(b"data", "cv.pages")
    with pytest.raises(ExtractionError):
        extract_text(b"   \n", "cv.txt")
    with pytest.raises(ExtractionError):
        extract_text(b"not a pdf", "cv.pdf")


RTF = (rb"{\rtf1\ansi\ansicpg1251\deff0{\fonttbl{\f0 Times New Roman;}}{\colortbl;\red0\green0\blue0;}"
       rb"{\*\generator Word;}{\info{\author HR}}"
       rb"\f0\fs24 \'c8\'e2\'e0\'ed \'cf\'e5\'f2\'f0\'ee\'e2\par "
       rb"Python \'97 5 \'eb\'e5\'f2\tab FastAPI\par "
       rb"\uc1\u1054?\u1087?\u1099?\u1090? PostgreSQL\par }")


def test_rtf_cp1251_and_unicode():
    text = extract_text(RTF, "cv.rtf")
    assert "Иван Петров" in text
    assert "Python — 5 лет" in text and "FastAPI" in text
    assert "Опыт PostgreSQL" in text
    assert "Times New Roman" not in text and "HR" not in text and "Word" not in text


def make_odt(paragraphs: list[str]) -> bytes:
    import zipfile

    t = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
    tb = "urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    body = "".join(f"<text:p>{p}</text:p>" for p in paragraphs)
    xml = (f'<?xml version="1.0" encoding="UTF-8"?><office:document-content '
           f'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="{t}" xmlns:table="{tb}">'
           f'<office:body><office:text><text:h>Резюме</text:h>{body}'
           f'<text:p>Навыки:<text:s text:c="2"/><text:span>SQL</text:span><text:tab/>Git</text:p>'
           f'<table:table><table:table-row><table:table-cell><text:p>Язык</text:p></table:table-cell>'
           f'<table:table-cell><text:p>Python</text:p></table:table-cell></table:table-row></table:table>'
           f'</office:text></office:body></office:document-content>')
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("mimetype", "application/vnd.oasis.opendocument.text")
        z.writestr("content.xml", xml)
    return buf.getvalue()


def test_odt_paragraphs_spans_and_tables():
    text = extract_text(make_odt(["Иван Петров", "FastAPI 3 года"]), "cv.odt")
    assert "Резюме" in text and "FastAPI 3 года" in text
    assert "Навыки: SQL" in text and "Git" in text
    assert "Язык | Python" in text


def test_odt_not_a_zip():
    with pytest.raises(ExtractionError):
        extract_text(b"plain", "cv.odt")


def test_doc_without_libreoffice(monkeypatch):
    from app.services import docformats

    monkeypatch.setattr(docformats, "libreoffice", lambda: None)
    with pytest.raises(ExtractionError, match="DOCX"):
        extract_text(b"\xd0\xcf\x11\xe0", "cv.doc")


def test_fingerprint_ignores_case_spaces_and_punctuation():
    from app.services.extraction import text_fingerprint

    a = text_fingerprint("Иван Петров\nPython, 5 лет.")
    assert a == text_fingerprint("  иван   петров  python 5 лет ")
    assert a != text_fingerprint("Иван Петров Python 6 лет")


def test_doc_through_libreoffice(tmp_path):
    import subprocess

    from app.services import docformats

    office = docformats.libreoffice()
    if office is None:
        pytest.skip("LibreOffice не установлен")
    (tmp_path / "r.txt").write_text("Иван Петров\nPython 5 лет, FastAPI\n", encoding="utf-8")
    subprocess.run([office, f"-env:UserInstallation={(tmp_path / 'p').as_uri()}", "--headless", "--convert-to", "doc",
                    "--outdir", str(tmp_path), str(tmp_path / "r.txt")], check=True, capture_output=True, timeout=120)
    text = extract_text((tmp_path / "r.doc").read_bytes(), "cv.DOC")
    assert "Python 5 лет, FastAPI" in text


# ---------- Битые и нарочно испорченные файлы (находки фаззинга, fuzz/fuzz_resume.py) ----------

def _odt(body: str) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("content.xml", f'<o xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">{body}</o>')
    return buf.getvalue()


@pytest.mark.parametrize("rtf", [rb"\u9999999 ?", rb"\u-9999999 ?", rb"\u" + b"9" * 5000 + b" ", rb"\uc-5\u1055 ?"])
def test_rtf_with_bad_numbers_is_read(rtf):
    assert "Python" in extract_text(rb"{\rtf1 Python " + rtf + b"}", "a.rtf")


def test_rtf_emoji_and_nul_are_safe_for_database():
    # Эмодзи в RTF — две половины; половина без пары и нулевой символ в базу не записались бы.
    assert extract_text(rb"{\rtf1\uc0 Python \u-10179\u-8704}", "a.rtf") == "Python \U0001f600"
    text = extract_text(rb"{\rtf1\uc0 Python \u-10179 \'00!}", "a.rtf")
    assert text.encode() and "\x00" not in text


def test_odt_with_bad_space_count_is_read():
    assert extract_text(_odt('<text:p>a<text:s text:c="zz"/>b</text:p>'), "a.odt") == "a b"
    assert extract_text(_odt('<text:p>a<text:s text:c="999999999"/>b</text:p>'), "a.odt") == "a b"


def test_odt_with_deep_nesting_is_rejected():
    with pytest.raises(ExtractionError):
        extract_text(_odt("<text:span>" * 50_000 + "</text:span>" * 50_000), "a.odt")


def test_damaged_file_in_zip_does_not_stop_others():
    from app.services.zipupload import ZipError, unpack_zip

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("bad.txt", b"first resume")
        zf.writestr("good.txt", b"second resume")
    data = buf.getvalue().replace(b"first resume", b"FIRST resume")  # не сходится контрольная сумма
    assert [name for name, _, _ in unpack_zip(data)] == ["good.txt"]
    # Сдвинутое оглавление архива: zipfile отвечает не BadZipFile, а ValueError.
    shifted = bytearray(buf.getvalue())
    end = shifted.rfind(b"PK\x05\x06")
    shifted[end + 18] = 0xFF
    with pytest.raises(ZipError):
        unpack_zip(bytes(shifted))


@pytest.mark.parametrize(("source", "text"), [
    (rb"{\rtf1\ansi\ansicpg99999 caf\'e9}", "café"),  # неизвестная кодировка — cp1252
    (rb"{\rtf1 \{a\}\~b\_c \emdash \bullet}", "{a} b-c —•"),
    (rb"{\rtf1 {\*\secret \{hidden\} \u1054? \'e9}ok}", "ok"),
    (rb"{\rtf1\uc2 \u1054\'3f\'3f\'41}", "ОA"),  # после \u пропускается столько байтов-замен, сколько велит \uc
    (rb"{\rtf1 a}}}b", "ab"),  # лишние скобки не мешают
])
def test_rtf_details(source, text):
    from app.services.docformats import rtf_to_text

    assert " ".join(rtf_to_text(source).split()) == text


def test_odt_limits_and_damage(monkeypatch):
    import zipfile

    from app.services import docformats

    data = make_odt(["Иван"])
    monkeypatch.setattr(docformats, "MAX_XML", 10)
    with pytest.raises(ExtractionError, match="слишком большой"):
        extract_text(data, "cv.odt")
    monkeypatch.undo()

    def odt(xml: bytes, **kw) -> bytes:
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", **kw) as z:
            z.writestr("content.xml", xml)
        return buf.getvalue()

    with pytest.raises(ExtractionError, match="Не удалось прочитать ODT"):
        extract_text(odt(b"<a><b></a>"), "cv.odt")
    broken = bytearray(odt(b"<a>" + b"x" * 200 + b"</a>"))
    broken[60:80] = b"\0" * 20
    with pytest.raises(ExtractionError, match="Не удалось прочитать ODT"):
        extract_text(bytes(broken), "cv.odt")


def test_doc_conversion_failures(monkeypatch):
    import subprocess

    from app.services import docformats

    monkeypatch.setattr(docformats, "libreoffice", lambda: "/usr/bin/soffice")

    def fail(*_, **__):
        raise subprocess.TimeoutExpired("soffice", 90)

    # Завис, а потом завершился без результата: в обоих случаях понятная ошибка, а не сбой.
    for run in (fail, lambda *_, **__: None):
        monkeypatch.setattr(docformats.subprocess, "run", run)
        with pytest.raises(ExtractionError, match="LibreOffice не смог прочитать DOC"):
            extract_text(b"\xd0\xcf\x11\xe0", "cv.doc")


def test_doc_conversion_result(monkeypatch):
    from pathlib import Path

    from app.services import docformats

    def convert(cmd, **kw):
        assert kw["timeout"] == 90 and not kw.get("shell")
        Path(cmd[cmd.index("--outdir") + 1], "resume.txt").write_text("\ufeffИван Петров, Python", encoding="utf-8")

    monkeypatch.setattr(docformats, "libreoffice", lambda: "/usr/bin/soffice")
    monkeypatch.setattr(docformats.subprocess, "run", convert)
    assert extract_text(b"\xd0\xcf\x11\xe0", "cv.doc") == "Иван Петров, Python"


def test_zip_skips_what_is_not_a_resume(monkeypatch):
    import zipfile

    from app.config import get_settings
    from app.services import zipupload

    def pack(files):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            for name, data in files.items():
                z.writestr(name, data)
        return buf.getvalue()

    monkeypatch.setattr(get_settings(), "max_upload_mb", 1)
    out = zipupload.unpack_zip(pack({"папка/": b"", "папка/../cv.txt": b"ok", ".hidden.txt": b"x", "__MACOSX/a.txt": b"x",
                                     "photo.png": b"x", "без расширения": b"x", "big.txt": b"0" * (1024 * 1024 + 1)}))
    assert out == [("cv.txt", b"ok", "text/plain")]
    with pytest.raises(zipupload.ZipError, match="нет резюме"):
        zipupload.unpack_zip(pack({"photo.png": b"x"}))
    with pytest.raises(zipupload.ZipError, match="не похож на ZIP"):
        zipupload.unpack_zip(b"PK\x03\x04 broken")
    monkeypatch.setattr(zipupload, "ZIP_MAX_BYTES", 3)
    with pytest.raises(zipupload.ZipError, match="больше 100 МБ"):
        zipupload.unpack_zip(b"1234")
    assert zipupload.safe_name("a\\b/..\x00") == ".."


def test_ocr_is_off_without_tesseract(monkeypatch):
    import shutil
    import sys

    from app.config import get_settings
    from app.services import extraction

    monkeypatch.setattr(shutil, "which", lambda _: "/usr/bin/tesseract")
    monkeypatch.setattr(get_settings(), "ocr_enabled", True)
    monkeypatch.setitem(sys.modules, "pytesseract", None)  # библиотека не установлена
    assert extraction.ocr_available() is False
    monkeypatch.setattr(shutil, "which", lambda _: None)
    assert extraction.ocr_available() is False


def test_ocr_of_a_broken_file():
    from app.services import extraction

    with pytest.raises(ExtractionError, match="Не удалось прочитать PDF"):
        extraction._ocr_pdf(b"not a pdf")
