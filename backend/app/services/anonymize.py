"""Обезличивание резюме перед отправкой во внешнюю модель.

Убирает прямые идентификаторы (ФИО, контакты, ссылки на профили) и признаки,
которые нельзя использовать при оценке: дату рождения, возраст, пол, семейное
положение, детей, гражданство, национальность, адрес. Основа — регулярные выражения;
если установлена Natasha (backend/requirements-ner.txt), её NER-модель дополнительно находит
имена людей в любом месте текста (руководители, рекомендатели, имя не в первой строке).
"""
import logging
import re
import threading
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any

log = logging.getLogger(__name__)

# Текст резюме присылают посторонние, поэтому время каждого выражения должно расти линейно. Правила: повтор
# начинается только с границы (иначе его пробуют с каждого символа), и рядом нет двух повторов по одним
# и тем же символам (``\s*:?\s*``). Проверяет test_anonymize.py::test_hostile_text_is_fast.
# Предел повторов — длина всего адреса по RFC 5321 (254 символа): существующий адрес скрывается целиком.
EMAIL = re.compile(r"[\w.+-]{1,254}+@[\w-]{1,254}+(?:\.[\w-]{1,254}+){1,127}+")
URL = re.compile(r"(?:https?://|www\.)\S+|\b(?:t\.me|vk\.com|github\.com|linkedin\.com|hh\.ru)/\S+", re.IGNORECASE)
TELEGRAM = re.compile(r"(?<![\w.])@[A-Za-z][\w]{3,}")
PHONE = re.compile(r"(?:\+7|\b8)[\s\-().]*\d{3}[\s\-().]*\d{3}[\s\-.]*\d{2}[\s\-.]*\d{2}\b|\+\d{1,3}[\s\-().]*\d[\d\s\-().]{7,}\d")
# Почта, записанная «через слова», чтобы её не узнали: ivan[собака]mail.ru, ivan (at) mail (dot) ru.
# Замена «@» обязана стоять в скобках — иначе обычный текст «data at rest» принимали бы за адрес.
# Повторы possessive и с верхней границей: длинное резюме не заставит выражение перебирать варианты.
OBFUSCATED_EMAIL = re.compile(
    r"[\w.+-]{1,64}+\s*+[\[({<]\s*+(?:собак\w*|dog|at)\s*+[\])}>]\s*+"
    r"[\w-]{1,64}+(?:\s*+(?:\.|[\[({<]\s*+(?:точк\w*|dot)\s*+[\])}>])\s*+[\w-]{1,24}+){1,4}+",
    re.IGNORECASE,
)
# Номера документов. У паспорта и ИНН обязательна метка рядом: иначе любые 10 цифр (телефон, номер заказа,
# год с цифрами) принимались бы за документ. СНИЛС узнаём и по характерной группировке 3-3-3-2 через дефис.
# Разделитель после метки — один класс [\s:№]*+ (possessive): ловит и «№ …», и не даёт regex перебирать
# варианты на мусорном вводе из одних пробелов (ReDoS).
PASSPORT = re.compile(
    r"паспорт[\s:№]*+(?:рф\s*+)?\d{2}\s?+\d{2}\s?+\d{6}\b"
    r"|сери[ия][\s:№]*+\d{4}[\s,]*+(?:№|номер)[\s:]*+\d{6}\b",
    re.IGNORECASE,
)
SNILS = re.compile(
    r"снилс[\s:№]*+\d{3}[\s-]?+\d{3}[\s-]?+\d{3}[\s-]?+\d{2}\b|\b\d{3}-\d{3}-\d{3}[\s-]\d{2}\b",
    re.IGNORECASE,
)
INN = re.compile(r"инн[\s:№]*+\d{10}(?:\d{2})?\b", re.IGNORECASE)
_MONTH = (
    r"(?:\d{1,2}|янв\w*|фев\w*|мар\w*|апр\w*|ма[йя]|июн\w*|июл\w*|авг\w*|сен\w*|окт\w*|ноя\w*|дек\w*|"
    r"jan\w*|feb\w*|mar\w*|apr\w*|may|jun\w*|jul\w*|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*)"
)
# Короткая метка — отдельное слово: «др» внутри «внедрил», «кадры» или «и др.» не повод стирать год из опыта работы.
# Длинную узнаём и слитно с соседним текстом: так её иногда отдают PDF.
_BIRTH_LABEL = (
    r"(?:дата\s+рожд(?:ения|\.)|родил(?:ся|ась)|date\s+of\s+birth"
    r"|(?<![\w.])(?:д\.\s?р\.?|д/р|др(?=\s*[:\d])|dob|born)(?![^\W\d]))"
)
# Пояснения между меткой и годом допускаются только в строке метки: иначе «Дата рождения:» без даты заберёт год
# из следующего раздела вместе с его заголовком. На других строках подходит полная дата или год, стоящий отдельно.
# «*+» не возвращает пробелы: иначе длинный пропуск после метки перебирался бы заново для каждого варианта.
BIRTH = re.compile(
    _BIRTH_LABEL + r"(?:[^\S\n]|:)*+(?:[\w:().,/-]|[^\S\n]){0,40}?"
    r"(?:\d{4}(?:-\d\d-\d\d)?(?!\d)|[\s:]{0,20}(?:\d{4}-\d\d-\d\d|\d{1,2}[\s.,/-]{1,5}" + _MONTH + r"[\s.,/-]{1,5}\d{4}"
    r"|\d{4}(?=[^\S\n]*(?:г(?:од|ода|\.)?)?[^\S\n]*(?:\n|\Z))))(?:\s*г(?:ода|оду|\.|\b))?",
    re.IGNORECASE,
)
AGE = re.compile(r"\b(?:возраст|age)[\s:]*\d{1,3}(?:\s*(?:год|года|лет|years?))?", re.IGNORECASE)
SENSITIVE_LINE = re.compile(
    r"^.*\b(?:пол|gender|sex|семейное\s+положение|marital\s+status|дети|children|гражданство|citizenship|"
    r"национальность|nationality|вероисповедание|religion|женат|замужем|холост|не\s+замужем|разведен[а]?)\b.*$",
    re.IGNORECASE | re.MULTILINE,
)
ADDRESS_LINE = re.compile(r"^[^\S\n]*(?:адрес|address|место\s+жительства|проживает)\s*:.*$", re.IGNORECASE | re.MULTILINE)
STREET = re.compile(
    r"\b(?:ул\.|улица|пр-т|проспект|пер\.|переулок|ш\.|шоссе|наб\.|набережная|бульвар|б-р)\s+[^,\n]{2,40}"
    r"(?:,\s*(?:д\.|дом)\s*\d+[\w/-]*)?(?:,\s*(?:корп\.|к\.|стр\.)\s*\w+)?(?:,\s*(?:кв\.|квартира)\s*\d+)?",
    re.IGNORECASE,
)
# Строка вида «Мужчина, 34 года, родился …» (формат hh.ru) скрывается целиком.
# «Мужской» или «женский» — только отдельной строкой: таблица, где метка «Пол» осталась строкой выше.
GENDER_LINE = re.compile(
    r"^.*\b(?:мужчина|женщина|male|female)\b.*$|^[^\S\n]*(?:мужской|женский)[^\S\n]*$", re.IGNORECASE | re.MULTILINE)
NAME_LINE = re.compile(r"^\s*([А-ЯЁA-Z][а-яёa-z\-]+(?:\s+[А-ЯЁA-Z][а-яёa-z\-]+){1,2})\s*$")
NAME_LABEL = re.compile(r"^[^\S\n]*(?:ФИО|Имя|Name)\s*:\s*(\S.*)$", re.IGNORECASE | re.MULTILINE)

WORD = re.compile(r"\w+")
MARKS = ("[ФИО]", "[EMAIL]", "[ССЫЛКА]", "[КОНТАКТ]", "[ТЕЛЕФОН]", "[ДАТА РОЖДЕНИЯ]", "[ЛИЧНЫЕ ДАННЫЕ СКРЫТЫ]", "[ВОЗРАСТ]",
         "[АДРЕС]", "[ДОКУМЕНТ]")
WORD_OR_MARK = re.compile("|".join(map(re.escape, MARKS)) + r"|\w+")
# Полное имя ищется целиком и без учёта регистра; длинная строка «ФИО:» не должна раздувать это выражение.
MAX_NAME_PARTS = 10

# Слова, с которых часто начинаются заголовки — это не имя.
NOT_NAMES = {
    "резюме", "опыт", "образование", "навыки", "контакты", "о себе", "цель", "проекты",
    "ключевые", "профессиональные", "curriculum", "resume", "experience", "education", "skills",
    "summary", "senior", "middle", "junior", "lead", "python", "java", "frontend", "backend",
}


@dataclass
class AnonymizedText:
    text: str
    name: str = ""
    removed: dict[str, int] = field(default_factory=dict)


def guess_name(text: str) -> str:
    m = NAME_LABEL.search(text)
    if m:
        return m.group(1).strip()
    for line in text.splitlines()[:6]:
        if not line.strip():
            continue
        m = NAME_LINE.match(line)
        if m and m.group(1).split()[0].lower() not in NOT_NAMES:
            return m.group(1).strip()
    return ""


def _mask_name_words(text: str, name: str, removed: dict[str, int]) -> str:
    """Скрыть отдельные части имени. Текст проходится один раз, сколько бы слов ни стояло после «ФИО:»."""
    parts = {w for w in WORD.findall(name) if len(w) > 1}
    folded = {w.casefold() for w in parts}
    # Готовые метки вида «[ДАТА РОЖДЕНИЯ]» не трогаем, даже если их слово есть в строке «ФИО:».
    words = [m for m in WORD_OR_MARK.finditer(text) if not m.group().startswith("[")]
    known = [m.group().casefold() in folded for m in words]

    def together(i: int, j: int) -> bool:
        """Две разные части имени через пробел: «иван петров» — это имя, даже строчными."""
        if not (i >= 0 and j < len(words) and known[i] and known[j]):
            return False
        gap = text[words[i].end():words[j].start()]
        return gap.isspace() and words[i].group().casefold() != words[j].group().casefold()

    out, end, hits = [], 0, 0
    for i, m in enumerate(words):
        word = m.group()
        # «ИВАНОВ» и «Иванов» — одно имя, а одиночное строчное «роман» или «вера» — обычное слово.
        if word in parts or (known[i] and (word[0].isupper() or together(i - 1, i) or together(i, i + 1))):
            out += [text[end:m.start()], "[ФИО]"]
            end = m.end()
            hits += 1
    if hits:
        removed["name"] = removed.get("name", 0) + hits
    return "".join([*out, text[end:]])


def anonymize(text: str) -> AnonymizedText:
    removed: dict[str, int] = {}

    def sub(pattern: re.Pattern, repl: str, src: str, key: str) -> str:
        out, n = pattern.subn(repl, src)
        if n:
            removed[key] = removed.get(key, 0) + n
        return out

    name = guess_name(text)
    out = text
    out = sub(NAME_LABEL, "[ФИО]", out, "name")
    out = sub(EMAIL, "[EMAIL]", out, "email")
    out = sub(OBFUSCATED_EMAIL, "[EMAIL]", out, "email")
    out = sub(URL, "[ССЫЛКА]", out, "url")
    out = sub(TELEGRAM, "[КОНТАКТ]", out, "contact")
    out = sub(PHONE, "[ТЕЛЕФОН]", out, "phone")
    out = sub(PASSPORT, "[ДОКУМЕНТ]", out, "doc")
    out = sub(SNILS, "[ДОКУМЕНТ]", out, "doc")
    out = sub(INN, "[ДОКУМЕНТ]", out, "doc")
    out = sub(BIRTH, "[ДАТА РОЖДЕНИЯ]", out, "birth_date")
    out = sub(SENSITIVE_LINE, "[ЛИЧНЫЕ ДАННЫЕ СКРЫТЫ]", out, "personal")
    out = sub(GENDER_LINE, "[ЛИЧНЫЕ ДАННЫЕ СКРЫТЫ]", out, "personal")
    out = sub(AGE, "[ВОЗРАСТ]", out, "age")
    out = sub(ADDRESS_LINE, "[АДРЕС]", out, "address")
    out = sub(STREET, "[АДРЕС]", out, "address")
    # Имя — после остальных правил: слово из «ФИО:» («…, родился в Москве») иначе сотрёт метку даты или адреса.
    if name:
        full = re.compile(r"\s+".join(map(re.escape, name.split()[:MAX_NAME_PARTS])), re.IGNORECASE)
        out = sub(full, "[ФИО]", out, "name")
        out = _mask_name_words(out, name, removed)
    out = _mask_ner_names(out, removed)
    return AnonymizedText(text=out, name=name, removed=removed)


_ner_lock = threading.Lock()


@lru_cache(maxsize=1)
def _load_ner() -> tuple[Any, Any] | None:
    try:
        from natasha import NewsEmbedding, NewsNERTagger, Segmenter

        return Segmenter(), NewsNERTagger(NewsEmbedding())
    except Exception as exc:  # noqa: BLE001 — не установлен или не загрузился — остаются регулярные выражения
        log.info("NER Natasha недоступна: %s", exc)
        return None


def _ner_models():
    """NER Natasha, если пакет установлен и не выключен (HRA_NER_ENABLED=false). Загружается один раз."""
    from ..config import get_settings

    if not get_settings().ner_enabled:
        return None
    with _ner_lock:  # lru_cache сам не мешает двум потокам загрузить модель одновременно
        return _load_ner()


def ner_available() -> bool:
    return _ner_models() is not None


def _mask_ner_names(text: str, removed: dict[str, int]) -> str:
    models = _ner_models()
    if models is None:
        return text
    from natasha import Doc

    segmenter, tagger = models
    doc = Doc(text)
    doc.segment(segmenter)
    doc.tag_ner(tagger)
    spans = [sp for sp in doc.spans if sp.type == "PER" and "[" not in sp.text]
    for sp in sorted(spans, key=lambda x: x.start, reverse=True):
        text = text[:sp.start] + "[ФИО]" + text[sp.stop:]
    if spans:
        removed["name"] = removed.get("name", 0) + len(spans)
    return text
