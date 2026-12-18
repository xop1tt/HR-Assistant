from app.services.quotes import locate, locate_all

CV = """[ФИО]
Опыт работы
03.2020 — н. в. · ООО «Северный код»
— Перевела монолит на   FastAPI: 14 сервисов, 3 000 RPS.
Навыки: Python, PostgreSQL"""


def test_exact_ignoring_case_spaces_and_quotes():
    s, e = locate(CV, 'перевела монолит на FastAPI: 14 сервисов')
    assert CV[s:e] == "Перевела монолит на   FastAPI: 14 сервисов"
    s, e = locate(CV, 'ООО "Северный код"')
    assert CV[s:e] == "ООО «Северный код»"


def test_trailing_punctuation_and_fuzzy():
    s, e = locate(CV, "«Перевела монолит на FastAPI: 14 сервисов, 3000 RPS».")
    assert CV[s:e].startswith("Перевела монолит на")


def test_not_found_and_short():
    assert locate(CV, "Руководила командой из пяти человек в банке") is None
    assert locate(CV, "Python") is None
    assert locate("", "что угодно длинное") is None


def test_locate_all_skips_missing():
    spans = locate_all(CV, {"a": "Навыки: Python, PostgreSQL", "b": "", "c": "нет такого текста в резюме"})
    assert set(spans) == {"a"}
