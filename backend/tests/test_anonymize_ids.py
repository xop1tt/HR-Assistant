"""Обезличивание номеров документов и «запутанной» почты.

Ловим паспорт, СНИЛС, ИНН и адрес, записанный через слова (ivan[собака]mail.ru),
но не трогаем телефоны, даты, годы работы и обычные номера — иначе из резюме
пропадёт опыт и у модели не хватит данных для оценки.
"""
import pytest

from app.services import anonymize as rules
from app.services.anonymize import anonymize


@pytest.fixture(autouse=True)
def _no_ner(monkeypatch):
    # Проверяем регулярные выражения отдельно от NER: он ищет только имена людей.
    monkeypatch.setattr(rules, "_ner_models", lambda: None)


@pytest.mark.parametrize(
    ("text", "gone"),
    [
        ("Паспорт 4509 123456 выдан ОВД", ["4509", "123456"]),
        ("Паспорт: 45 09 123456", ["45 09", "123456"]),
        ("Серия 4509 номер 123456", ["4509", "123456"]),
        ("СНИЛС 112-233-445 95", ["112", "233", "445"]),
        ("Мой 112-233-445 95, звоните", ["112-233-445"]),
        ("ИНН 771234567890 в реквизитах", ["771234567890"]),
        ("ИНН: 7712345678", ["7712345678"]),
        # Формат с «№» рядом с меткой (часто встречается в резюме).
        ("Паспорт № 4509 123456", ["4509", "123456"]),
        ("Паспорт №4509 123456", ["4509", "123456"]),
        ("ИНН № 7712345678", ["7712345678"]),
        ("Серия № 4509 № 123456", ["4509", "123456"]),
    ],
)
def test_document_numbers_are_removed(text, gone):
    out = anonymize(text).text
    assert "[ДОКУМЕНТ]" in out
    for leak in gone:
        assert leak not in out, leak


@pytest.mark.parametrize(
    "text",
    [
        "почта ivan.petrov (at) mail (dot) ru",
        "ivan.petrov[собака]mail.ru",
        "пишите ivan (собака) example (точка) com",
    ],
)
def test_obfuscated_email_is_removed(text):
    out = anonymize(text).text
    assert "[EMAIL]" in out
    for leak in ("ivan", "petrov", "example"):
        assert leak not in out, leak


def test_phone_with_dots_is_removed():
    out = anonymize("Связь: 8.916.123.45.67").text
    assert "[ТЕЛЕФОН]" in out and "916" not in out


@pytest.mark.parametrize(
    "text",
    [
        "Опыт работы: 2015-2018, 2019-2022",          # годы работы
        "Внедрил и доработал; и др. проекты за 5 лет",  # «др» внутри слова
        "Релиз в проде 15.03.2019 прошёл штатно",       # дата без метки рождения
        "Номер заказа 7712345678 оформлен",             # 10 цифр без метки «ИНН»
        "Договор 771234567890123 на поставку",          # 15 цифр, не ИНН
        "data at rest and nightly backups dot org",     # «at»/«dot» в тексте, не почта
        "версия 8.916, коэффициент роста 1.23",         # десятичные числа
        "рост 45% за 09 месяцев, 123456 строк кода",     # проценты, счётчики
    ],
)
def test_ordinary_numbers_and_words_survive(text):
    assert anonymize(text).text == text


@pytest.mark.parametrize("name", ["PASSPORT", "SNILS", "INN", "OBFUSCATED_EMAIL"])
def test_document_patterns_have_no_catastrophic_backtracking(name):
    """Мусорный ввод из одних пробелов после метки не должен заставлять regex перебирать варианты."""
    import time
    pattern = getattr(rules, name)
    hostile = "паспорт снилс инн " + " " * 20000 + "["
    start = time.perf_counter()
    list(pattern.finditer(hostile))
    assert time.perf_counter() - start < 0.1, f"{name}: слишком долго на мусорном вводе"
