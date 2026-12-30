"""Экспорт матрицы сравнения в XLSX."""
import io

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

from ..i18n import tr

STATUS = {"yes": ("Да", "E5F3EC"), "claimed": ("Заявлено", "FDF3DC"), "no": ("Нет", "FBE7E2"),
          "unknown": ("Нет данных", "F3F4F6"), "pending": ("…", "FFFFFF")}
REC = {"good": "рекомендован", "mid": "под вопросом", "bad": "не рекомендован"}
DECISION = {"invite": "интервью", "reserve": "резерв", "reject": "отказ"}


def _cell_text(value: str) -> str:
    # Защита от формул в Excel (CSV/формульная инъекция): текст не начинается с = + - @
    return "'" + value if value[:1] in ("=", "+", "-", "@") else value


def matrix_workbook(title: str, m) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = tr("Сравнение")
    ws.append([_cell_text(title)])
    ws["A1"].font = Font(bold=True, size=14)
    ws.append([tr("Решение принимает рекрутер; оценка ИИ носит рекомендательный характер.")])
    header = [tr(x) for x in ("Кандидат", "Балл", "Рекомендация ИИ", "Решение")] + [
        _cell_text(f"{r.text} ({tr('обяз.' if r.kind == 'must' else 'жел.')})") for r in m.requirements]
    ws.append(header)
    for cell in ws[3]:
        cell.font = Font(bold=True)
        cell.alignment = Alignment(wrap_text=True, vertical="top")
    for row in m.rows:
        c = row.candidate
        values = [_cell_text(c.display_name), c.score if c.score is not None else "",
                  tr(REC.get(c.recommendation or "", "")), tr(DECISION.get(c.decision or "", ""))]
        values += [tr(STATUS[x.status][0]) for x in row.cells]
        ws.append(values)
        for i, x in enumerate(row.cells):
            ws.cell(row=ws.max_row, column=5 + i).fill = PatternFill("solid", fgColor=STATUS[x.status][1])
    ws.column_dimensions["A"].width = 28
    for i in range(len(header) - 4):
        ws.column_dimensions[ws.cell(row=3, column=5 + i).column_letter].width = 18
    ws.freeze_panes = "B4"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
