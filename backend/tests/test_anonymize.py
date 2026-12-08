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
