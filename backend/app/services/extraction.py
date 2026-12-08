"""Извлечение текста из резюме: PDF, DOCX, TXT."""
import io
import re

SUPPORTED_EXTENSIONS = {".pdf", ".docx", ".txt"}


class ExtractionError(Exception):
    pass


def _ext(file_name: str) -> str:
    dot = file_name.rfind(".")
    return file_name[dot:].lower() if dot >= 0 else ""


def _from_pdf(data: bytes) -> str:
    from pypdf import PdfReader

    try:
        reader = PdfReader(io.BytesIO(data))
        return "\n".join((page.extract_text() or "") for page in reader.pages)
    except Exception as exc:  # pypdf бросает разные исключения на битых файлах
        raise ExtractionError(f"Не удалось прочитать PDF: {exc}") from exc


def _from_docx(data: bytes) -> str:
    from docx import Document

    try:
        doc = Document(io.BytesIO(data))
    except Exception as exc:
        raise ExtractionError(f"Не удалось прочитать DOCX: {exc}") from exc
    parts = [p.text for p in doc.paragraphs]
    for table in doc.tables:
        for row in table.rows:
            parts.append(" | ".join(cell.text for cell in row.cells))
    return "\n".join(parts)


def _from_txt(data: bytes) -> str:
    for enc in ("utf-8-sig", "cp1251"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def normalize(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace(" ", " ")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def extract_text(data: bytes, file_name: str) -> str:
    ext = _ext(file_name)
    if ext == ".pdf":
        text = _from_pdf(data)
    elif ext == ".docx":
        text = _from_docx(data)
    elif ext == ".txt":
        text = _from_txt(data)
    else:
        raise ExtractionError(f"Формат {ext or 'без расширения'} не поддерживается. Нужен PDF, DOCX или TXT.")
    text = normalize(text)
    if not text:
        raise ExtractionError("В файле нет текста. Возможно, это скан: OCR появится на следующем этапе.")
    return text
