"""Извлечение текста из резюме: PDF, DOCX, DOC, RTF, ODT, TXT."""
import io
import re

from ..config import get_settings

SUPPORTED_EXTENSIONS = {".pdf", ".docx", ".doc", ".rtf", ".odt", ".txt"}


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


def ocr_available() -> bool:
    import shutil

    if not get_settings().ocr_enabled or shutil.which("tesseract") is None:
        return False
    try:
        import pypdfium2  # noqa: F401
        import pytesseract  # noqa: F401
    except ImportError:
        return False
    return True


# Не больше стольких пикселей на страницу при распознавании. Размер страницы задаёт сам файл: PDF
# со страницей 200×200 дюймов при 300 dpi дал бы картинку 60000×60000 (≈10 ГБ памяти) и уронил сервер.
# 300 dpi для листа A4 — около 8,7 млн пикселей, так что обычные резюме распознаются как раньше.
OCR_DPI = 300
OCR_MAX_PIXELS = 12_000_000
OCR_MAX_SIDE = 6000


def ocr_scale(width_pt: float, height_pt: float) -> float:
    """Масштаб отрисовки страницы (точки PDF → пиксели): 300 dpi, но в пределах лимитов памяти."""
    scale = OCR_DPI / 72
    w, h = max(float(width_pt), 1.0), max(float(height_pt), 1.0)
    scale = min(scale, OCR_MAX_SIDE / w, OCR_MAX_SIDE / h, (OCR_MAX_PIXELS / (w * h)) ** 0.5)
    return max(scale, 0.001)


def _ocr_pdf(data: bytes) -> str:
    """Распознать текст скана: страницы PDF → картинки → tesseract."""
    import pypdfium2 as pdfium
    import pytesseract

    settings = get_settings()
    try:
        pdf = pdfium.PdfDocument(data)
    except Exception as exc:
        raise ExtractionError(f"Не удалось прочитать PDF: {exc}") from exc
    parts = []
    for i in range(min(len(pdf), settings.ocr_max_pages)):
        page = pdf[i]
        image = page.render(scale=ocr_scale(page.get_width(), page.get_height())).to_pil()
        parts.append(pytesseract.image_to_string(image, lang=settings.ocr_languages, timeout=60))
    return "\n".join(parts)


def _from_docx(data: bytes) -> str:
    from docx import Document

    try:
        doc = Document(io.BytesIO(data))
        # Текст читается здесь же: python-docx разбирает части документа по мере обращения к ним.
        parts = [p.text for p in doc.paragraphs]
        for table in doc.tables:
            for row in table.rows:
                parts.append(" | ".join(cell.text for cell in row.cells))  # noqa: PERF401
    except Exception as exc:
        raise ExtractionError(f"Не удалось прочитать DOCX: {exc}") from exc
    return "\n".join(parts)


def _from_txt(data: bytes) -> str:
    for enc in ("utf-8-sig", "cp1251"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def normalize(text: str) -> str:
    # Эмодзи в RTF записаны двумя половинами (суррогатами): соединяем, одиночные заменяем. Их, как и
    # нулевой символ, база данных не принимает.
    text = text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace").replace("\x00", "")
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace(" ", " ")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def extract_text(data: bytes, file_name: str) -> str:
    ext = _ext(file_name)
    if ext == ".pdf":
        text = _from_pdf(data)
        if len(normalize(text)) < 30 and ocr_available():
            text = _ocr_pdf(data)
    elif ext == ".docx":
        text = _from_docx(data)
    elif ext == ".txt":
        text = _from_txt(data)
    elif ext in (".rtf", ".odt", ".doc"):
        from . import docformats

        convert = {".rtf": docformats.rtf_to_text, ".odt": docformats.odt_to_text, ".doc": docformats.doc_to_text}[ext]
        try:
            text = convert(data)
        except docformats.DocFormatError as exc:
            raise ExtractionError(str(exc)) from exc
    else:
        raise ExtractionError(f"Формат {ext or 'без расширения'} не поддерживается. "
                              "Нужен PDF, DOCX, DOC, RTF, ODT или TXT.")
    text = normalize(text)
    if not text:
        hint = "" if ocr_available() else " Возможно, это скан, а распознавание (OCR) на сервере не настроено."
        raise ExtractionError("В файле не найден текст." + hint)
    return text


def text_fingerprint(text: str) -> str:
    """Отпечаток резюме для поиска дубликатов: регистр, пробелы и знаки препинания не важны,
    поэтому одно резюме в PDF и DOCX обычно даёт один отпечаток."""
    import hashlib

    words = re.findall(r"\w+", text.lower().replace("ё", "е"))
    return hashlib.sha256(" ".join(words).encode()).hexdigest()
