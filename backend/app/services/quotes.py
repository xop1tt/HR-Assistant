"""Поиск цитаты-основания в обезличенном тексте резюме.

Модель возвращает цитату строкой. Чтобы интерфейс мог подсветить её в резюме, сервер
находит её положение: сначала точное совпадение с точностью до пробелов, регистра и кавычек,
затем самый длинный общий фрагмент, если он покрывает большую часть цитаты.
"""
import re
from difflib import SequenceMatcher

_QUOTES = str.maketrans({"«": '"', "»": '"', "“": '"', "”": '"', "„": '"', "’": "'", "‘": "'", "–": "-", "—": "-", "ё": "е", "Ё": "Е"})
_SPACE = re.compile(r"\s+")
MIN_SHARE = 0.6  # доля цитаты, которая должна совпасть при неточном поиске
MIN_LEN = 8


def _normalize(text: str) -> tuple[str, list[int]]:
    """Нормализованный текст и для каждого его символа — позиция в исходном тексте."""
    out: list[str] = []
    pos: list[int] = []
    prev_space = False
    for i, ch in enumerate(text.translate(_QUOTES)):
        if ch.isspace():
            if prev_space or not out:
                continue
            out.append(" ")
            pos.append(i)
            prev_space = True
        else:
            out.append(ch.lower())
            pos.append(i)
            prev_space = False
    return "".join(out), pos


def locate(text: str, quote: str) -> tuple[int, int] | None:
    """Начало и конец цитаты в text (конец не включается) или None, если не найдена."""
    q = _SPACE.sub(" ", quote.translate(_QUOTES)).strip().rstrip(".…").lower()
    if len(q) > 1 and q[0] == q[-1] and q[0] in "\"'":
        q = q[1:-1].strip().rstrip(".…")
    if len(q) < MIN_LEN or not text:
        return None
    norm, pos = _normalize(text)
    i = norm.find(q)
    if i >= 0:
        return pos[i], pos[i + len(q) - 1] + 1
    m = SequenceMatcher(None, norm, q, autojunk=False).find_longest_match(0, len(norm), 0, len(q))
    if m.size >= max(MIN_LEN, int(len(q) * MIN_SHARE)):
        return pos[m.a], pos[m.a + m.size - 1] + 1
    return None


def locate_all(text: str, quotes: dict[str, str]) -> dict[str, tuple[int, int]]:
    spans = {}
    for key, quote in quotes.items():
        span = locate(text, quote or "")
        if span:
            spans[key] = span
    return spans
