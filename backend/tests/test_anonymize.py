import re
import time

import pytest

from app.services import anonymize as rules
from app.services.anonymize import anonymize


def test_removes_identifiers_and_sensitive_attributes(fixture_text):
    res = anonymize(fixture_text("resume_good.txt"))
    t = res.text
    assert res.name == "Алексей Королёв"
    for leaked in ["Алексей", "Королёв", "korolev@example.com", "916", "@korolev_example", "github.com",
                   "1992", "34 года", "Мужчина", "женат", "гражданство"]:
        assert leaked not in t, leaked
    # Профессиональные данные остаются.
    for kept in ["FastAPI", "PostgreSQL", "5 лет", "2021–2023", "ООО «Альфа»"]:
        assert kept in t, kept
    assert res.removed["email"] == 1 and res.removed["phone"] == 1


def test_age_label(fixture_text):
    res = anonymize(fixture_text("resume_junior.txt"))
    assert "22" not in res.text and "Мария" not in res.text
    assert "1 год опыта" in res.text


def test_no_false_name_on_heading():
    res = anonymize("Резюме\nPython разработчик\nОпыт 3 года")
    assert res.name == ""
    assert "Python" in res.text


def test_address_is_masked():
    from app.services.anonymize import anonymize

    out = anonymize("Опыт: 5 лет\nАдрес: Москва, Ленинский проспект, 10\nЖиву: ул. Ленина, д. 5, кв. 12, работаю удалённо").text
    assert "Ленинский" not in out and "Ленина" not in out and "кв. 12" not in out
    assert "Опыт: 5 лет" in out and "работаю удалённо" in out


def test_ner_masks_names_anywhere():
    import pytest

    from app.services import anonymize as a

    if not a.ner_available():
        pytest.skip("Natasha не установлена (requirements-ner.txt)")
    text = "Python-разработчик\nОпыт 5 лет. Рекомендация: руководитель отдела Анна Сергеевна Смирнова.\nFastAPI, PostgreSQL."
    out = a.anonymize(text).text
    assert "Смирнова" not in out and "Анна" not in out
    assert "FastAPI, PostgreSQL" in out and "Python-разработчик" in out


def test_wide_spacing_is_still_removed():
    res = anonymize("Дата рождения  :   12 мая 1992\nВозраст :  34\n\n  Адрес: Москва, Тверская 1\nпочта: a.b+c@mail.example.ru")
    for leaked in ["1992", "34", "Тверская", "example"]:
        assert leaked not in res.text, leaked


def test_birth_year_after_very_wide_gap_is_removed():
    assert "1992" not in anonymize("Родился:" + "\u00a0" * 200 + "12.05.1992").text


@pytest.mark.parametrize("line", ["Дата рождения указана: 12.05.1992", "Дата рождения (полная): 12.05.1992"])
def test_birth_date_after_words_and_colon_is_removed(line):
    assert "1992" not in anonymize(line).text


@pytest.mark.parametrize("text", [
    "Дата рождения\n12 марта 1992", "Дата рождения (число, месяц, год)\n12.05.1992", "Дата рождения:\n12\nмая\n1992 г.",
    "Дата рождения\n1992", "Дата рождения (год)\n1992 г.\nМосква", "Родился 12 мая\n1992 г. в Москве",
    "ФИО: Иван Петров, родился в Москве\nРодился 12.05.1992", "ФИО: Дата Рождения\nДата рождения: 12.05.1992",
])
def test_birth_date_is_removed_on_next_line_and_with_label_words_in_name(monkeypatch, text):
    monkeypatch.setattr(rules, "_ner_models", lambda: None)
    assert "1992" not in anonymize(text).text


@pytest.mark.parametrize("section", [
    "Опыт работы\n2015 - 2020 Ромашка", "Опыт работы\n01.2015 - 05.2020", "Опыт работы с 2015 года", "Проекты 2015",
])
def test_empty_birth_date_keeps_next_section(section):
    """Метка без даты не забирает год из опыта вместе с заголовком раздела."""
    text = f"Дата рождения:\n{section}"
    assert anonymize(text).text == text


@pytest.mark.parametrize("text", [
    "Дата рожд. 12.05.1992", "Д.р. 12.05.1992", "Д. р.: 12.05.1992", "ДР: 12.05.1992", "др 12.05.1992", "Д/Р\n1992",
    "Born: 12.05.1992", "DOB 1992-05-12", "Date of birth\n1992-05-12", "Родилась в Казани 12 мая 1992 года",
])
def test_birth_date_spellings(text):
    assert anonymize(text).text == "[ДАТА РОЖДЕНИЯ]"


def test_birth_date_label_glued_to_text():
    """PDF теряет пробелы на границе колонок."""
    for text in ("Казань.Дата рождения:12.05.1992", "ПетровичДата рождения12.05.1992", "Д.р.12.05.1992", "ДР12.05.1992"):
        assert "1992" not in anonymize(text).text, text


@pytest.mark.parametrize("text", [
    "Внедрил CRM в 2019 году", "Начальник отдела кадров, 2015–2018", "Подразделение логистики: 2020", "Петров и др. 2015",
    "Airborne Systems 2016", "Дата рождения:\n2015 – 2020 Вектор",
])
def test_years_of_work_stay(text):
    """«др» внутри слова — не «дата рождения»: по стёртым годам ИИ не смог бы посчитать опыт."""
    assert anonymize(text).text == text


def test_name_equal_to_label_does_not_open_personal_data(monkeypatch):
    monkeypatch.setattr(rules, "_ner_models", lambda: None)
    born = anonymize("Name: Max Born\nBorn: 12.05.1992\nBorn writes Python")
    assert born.text == "[ФИО]\n[ДАТА РОЖДЕНИЯ]\n[ФИО] writes Python"
    for text in ("Пол Смит\nПол: мужской\nPython", "Имя: Пол\nПол: мужской\nPython"):
        out = anonymize(text).text
        assert "мужской" not in out and "Python" in out, text


def test_gender_in_table_row_is_removed():
    out = anonymize("Пол\nМужской\nПродавец в мужском отделе, мужской и женский трикотаж").text
    assert "Мужской" not in out and "мужской и женский трикотаж" in out


def test_lowercase_name_is_removed_only_as_a_pair(monkeypatch):
    monkeypatch.setattr(rules, "_ner_models", lambda: None)
    res = anonymize("ФИО: Петров Роман Ильич\nанкета: роман петров\nнаписал роман\nРодился 12.05.1992")
    assert res.text == "[ФИО]\nанкета: [ФИО] [ФИО]\nнаписал роман\n[ДАТА РОЖДЕНИЯ]"


def test_name_words_do_not_break_marks(monkeypatch):
    monkeypatch.setattr(rules, "_ner_models", lambda: None)
    assert anonymize("ФИО: Иван Петров, адрес личные\nАдрес: Москва").text == "[ФИО]\n[АДРЕС]"


def test_every_name_word_is_removed(monkeypatch):
    """Без модели: слово в конце длинной строки «ФИО:», повтор слова и другой регистр."""
    monkeypatch.setattr(rules, "_ner_models", lambda: None)
    # Анкеты в две строки: метка с пробелами на конце, имя под ней.
    below = anonymize("ФИО:  \nсмирнова анна\nPython, анна смирнова").text
    assert "анна" not in below and "смирнова" not in below and "Python" in below
    long = anonymize("ФИО: " + " ".join(f"слово{i}" for i in range(12)) + " Смирнова\nОтчёт готовила Смирнова").text
    assert "Смирнова" not in long
    assert "иван" not in anonymize("ФИО: Иван Иван\nанкета: иван иван").text
    text = anonymize("ФИО: Иванов Роман\nИВАНОВ пишет роман").text
    assert "ИВАНОВ" not in text and "пишет роман" in text


@pytest.mark.parametrize("address", ["a" * 240 + "@example.com", "ivan@" + "a." * 120 + "example.com", "и.петров+hr@почта.рф"],
                         ids=["длинное имя", "много точек", "кириллица"])
def test_longest_address_is_removed_whole(address):
    assert anonymize(f"Почта: {address}, Python").text == "Почта: [EMAIL], Python"


def test_long_name_line_is_fast(monkeypatch):
    """Тысячи слов после «ФИО:» не превращаются в тысячи проходов по тексту."""
    # Модель Natasha проходит текст один раз, но занимает почти всё время и прячет то, что здесь измеряется.
    monkeypatch.setattr(rules, "_ner_models", lambda: None)
    words = " ".join(f"Имя{i}" for i in range(20_000))
    start = time.perf_counter()
    res = anonymize(f"ФИО: {words}\n{words}")
    assert time.perf_counter() - start < 1
    assert "Имя1 " not in res.text


@pytest.mark.parametrize("text", [
    "a" * 30_000, "www." * 7_500, "родился" + " " * 30_000 + "!", "возраст" + " " * 30_000 + "!",
    "\n" * 30_000, "+7" + " " * 30_000, "ФИО:" + " " * 30_000, "ул. " * 7_500,
    "родился\n" * 4_000, "др " * 10_000,
    "ФИО:\n" * 7_500, "a.b+" * 7_500, "a@" * 15_000, "a@" + "b." * 15_000, "a@" + "b" * 30_000,
], ids=["слово", "www", "родился", "возраст", "пустые строки", "телефон", "имя", "улица", "родился в столбик", "др",
        "имя в столбик", "почта без @", "почта из @", "почта с точками", "почта без зоны"])
def test_hostile_text_is_fast(text):
    """Резюме, составленное так, чтобы регулярные выражения перебирали варианты, не должно занимать сервер."""
    for name, rule in vars(rules).items():
        if isinstance(rule, re.Pattern):
            start = time.perf_counter()
            assert sum(1 for _ in rule.finditer(text)) >= 0
            assert time.perf_counter() - start < 0.5, name
