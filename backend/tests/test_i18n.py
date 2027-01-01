"""Английский язык: словарь сообщений сервера, перевод ответов на выходе, язык ответов ИИ."""
import ast
import re
from io import BytesIO
from pathlib import Path

from openpyxl import load_workbook

from app import i18n, jobs
from app.ai import prompts
from app.db import SessionLocal
from app.i18n_en import EN
from app.models import Job

APP = Path(__file__).parents[1] / "app"
CYRILLIC = re.compile("[а-яёА-ЯЁ]")
# Промпты, распознавание русских резюме, демо-модель, журналы и метрики: человеку в интерфейсе не показываются.
SKIP = ("ai/prompts", "ai/mock", "quality", "services/anonymize", "services/quotes", "services/retention", "desktop",
        "api/monitoring", "netconfig", "storage", "i18n", "reset_access")
# Текст резюме, собранный из полей площадки (это данные для модели), проверка связи и части составных сообщений.
NOT_MESSAGES = {
    'Ответь JSON-объектом {"ok": true}.', "Проверка связи.", "ё", "е", "К", "{}{}", " или 0", " из {}",
    "hh.ru не принял запрос: ", "SuperJob не открыл контакты: ",
    " Возможно, это скан, а распознавание (OCR) на сервере не настроено.",
    "; минимум {} группы из четырёх: строчные, прописные буквы, цифры, прочие символы",
    "Желаемая должность: {}", "Резюме с hh.ru\n\n{}", "Город: {}", "Переезд: {}", "Желаемая зарплата: {}",
    "Общий опыт: {}", "\nОпыт работы:", "Профессиональные роли: ", "Занятость и график: ", "\nНавыки: ",
    "\nО себе и навыки:\n", "\nЯзыки: ", "\nСертификаты: ", "Отрасль: {}", "\nОбразование", "Достижения", "О себе",
    "Отрасли: ", "Резюме с SuperJob\n\n{}",
    # Консоль сервера (python -m app.mail).
    "python -m app.mail адрес@company.ru", "Почта не настроена: нужны HRA_SMTP_HOST, HRA_SMTP_FROM и HRA_PUBLIC_URL",
    "Письмо отправлено", "письмо не отправлено: %s",
}


def _strings(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    skip = set()
    for x in ast.walk(tree):
        if isinstance(x, (ast.Module, ast.FunctionDef, ast.ClassDef, ast.AsyncFunctionDef)) and x.body \
                and isinstance(x.body[0], ast.Expr):
            skip.add(id(x.body[0].value))
        if isinstance(x, ast.JoinedStr):
            skip |= {id(v) for v in ast.walk(x) if v is not x and isinstance(v, (ast.Constant, ast.JoinedStr))
                     and not (isinstance(v, ast.Constant) and v.value in ("обяз.", "жел."))}
    out = set()
    for x in ast.walk(tree):
        if id(x) in skip:
            continue
        if isinstance(x, ast.Constant) and isinstance(x.value, str):
            out.add(x.value.replace("{n}", "{}"))
        elif isinstance(x, ast.JoinedStr):
            out.add("".join(v.value if isinstance(v, ast.Constant) else "{}" for v in x.values))
    return {s for s in out if CYRILLIC.search(s)}


def test_every_server_message_has_english_text():
    missing = set()
    for f in APP.rglob("*.py"):
        if not str(f.relative_to(APP).as_posix()).startswith(SKIP):
            missing |= _strings(f) - EN.keys() - NOT_MESSAGES
    assert not missing


def test_dictionary_keeps_placeholders():
    for ru, en in EN.items():
        assert ru.count("{}") == en.count("{}"), ru


def test_translate_uses_the_most_specific_template():
    t = i18n.translate
    assert t("Файл больше 10 МБ") == "The file is larger than 10 MB"
    assert t("Это резюме уже загружено (Анна)") == "This resume is already uploaded (Анна)"
    assert t("Это резюме уже в вакансии (Анна)") == "This resume is already in the job (Анна)"
    assert t("Value error, Неверный домен: x") == "Invalid domain: x"
    assert t("Своя вакансия") == "Своя вакансия"


def test_russian_stays_by_default_and_english_by_cookie(client):
    r = client.get("/api/vacancies/nope")
    assert r.json()["detail"] == "Вакансия не найдена"
    client.cookies.set("hra_lang", "en")
    r = client.get("/api/vacancies/nope")
    assert r.status_code == 404 and r.json()["detail"] == "Job not found"
    assert int(r.headers["content-length"]) == len(r.content)


def test_own_texts_are_not_translated(client):
    """Название вакансии совпало с сообщением сервера: это текст человека, он остаётся."""
    client.cookies.set("hra_lang", "en")
    v = client.post("/api/vacancies", json={"title": "Ключ", "description": "", "requirements": [
        {"text": "Проверка", "kind": "must"}]}).json()
    assert v["title"] == "Ключ" and v["requirements"][0]["text"] == "Проверка"
    assert client.post(f"/api/vacancies/{v['id']}/duplicate").json()["title"] == "Ключ (copy)"
    wb = load_workbook(BytesIO(client.get(f"/api/vacancies/{v['id']}/matrix.xlsx").content))
    header = [c.value for c in wb.active[3]]
    assert wb.active.title == "Comparison" and header[:2] == ["Candidate", "Score"]
    assert header[4] == "Проверка (required)"


def test_catalogs_are_fully_translated(client):
    client.cookies.set("hra_lang", "en")
    for path in i18n.CATALOGS:
        r = client.get(path)
        assert r.status_code == 200, path
        # Кнопки на русских сайтах названы так, как человек их там увидит.
        text = re.sub(r"“[^”]*” \(", "(", r.text).replace("Avito Работа", "").replace("Работа России", "")
        assert not CYRILLIC.search(text), path


def test_ai_answers_in_the_language_of_the_person():
    assert prompts.localized(prompts.ANALYZE_SYSTEM) is prompts.ANALYZE_SYSTEM
    with i18n.use("en"):
        for p in (prompts.ANALYZE_SYSTEM, prompts.SUMMARY_SYSTEM, prompts.CHAT_SYSTEM):
            text = prompts.localized(p)
            assert "in English" in text and "на русском языке" not in text
        extract = prompts.localized(prompts.EXTRACT_SYSTEM)
        assert "на том же языке" in extract and "на русском языке" not in extract
        assert "Attempt to influence" in prompts.localized(prompts.ANALYZE_SYSTEM)


def test_job_remembers_the_language(client, monkeypatch):
    seen = []
    monkeypatch.setitem(jobs.HANDLERS, "t_lang", jobs.Handler(lambda org, payload: seen.append(i18n.current())))
    db = SessionLocal()
    try:
        ru = jobs.enqueue(db, "org", "t_lang", {})
        with i18n.use("en"):
            en = jobs.enqueue(db, "org", "t_lang", {})
        assert "lang" not in ru.payload and en.payload["lang"] == "en"
        db.rollback()
    finally:
        db.close()
    jobs._execute(Job(organization_id="org", kind="t_lang", payload={"lang": "en"}))
    jobs._execute(Job(organization_id="org", kind="t_lang", payload={}))
    assert seen == ["en", "ru"] and i18n.current() == "ru"
