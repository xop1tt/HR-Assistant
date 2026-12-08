import io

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
        extract_text(b"data", "cv.rtf")
    with pytest.raises(ExtractionError):
        extract_text(b"   \n", "cv.txt")
    with pytest.raises(ExtractionError):
        extract_text(b"not a pdf", "cv.pdf")
