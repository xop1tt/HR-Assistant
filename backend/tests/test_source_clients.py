"""Клиенты hh.ru и SuperJob: понятный текст на каждый отказ площадки, фильтры поиска, устойчивость к странным ответам."""
from datetime import UTC, datetime

import httpx
import pytest

from app.sources import base
from app.sources.base import SearchQuery, SourceError, Tokens
from app.sources.hh import HHConnector
from app.sources.hh import render as hh_render
from app.sources.superjob import SuperJobConnector
from app.sources.superjob import render as sj_render


@pytest.fixture
def answer(monkeypatch):
    """answer(status, body) — что отвечает площадка; answer.requests — что у неё спросили."""
    requests: list[httpx.Request] = []

    def set_answer(status=200, body=None, exc=None):
        def handler(request):
            requests.append(request)
            if exc is not None:
                raise exc
            return httpx.Response(status, text=body) if isinstance(body, str) else httpx.Response(status, json=body or {})

        monkeypatch.setattr(base, "TRANSPORT", httpx.MockTransport(handler))

    set_answer.requests = requests
    return set_answer


@pytest.fixture
def hh():
    return HHConnector("id", "secret", {"contact_email": "it@example.ru"})


@pytest.fixture
def sj():
    return SuperJobConnector("id", "secret")


def fails(code, text, fn, *args):
    with pytest.raises(SourceError) as e:
        fn(*args)
    assert (e.value.code, text in str(e.value)) == (code, True), str(e.value)


@pytest.mark.parametrize(("status", "body", "code", "text"), [
    (403, {"errors": [{"value": "token_expired"}]}, "expired", "истёк"),
    (403, {"oauth_error": "token-revoked"}, "auth", "подключите учётную запись заново"),
    (401, "не json", "auth", "подключите учётную запись заново"),
    (403, {"errors": [{"type": "forbidden"}]}, "access", "платного доступа"),
    (404, {}, "not_found", "удалили или скрыли"),
    (429, {"errors": [{"value": "view_limit_exceeded"}]}, "limit", "дневной лимит"),
    (429, {}, "limit", "попробуйте через минуту"),
    (400, {"errors": [{"type": "bad_argument", "value": "area"}]}, "error", "area"),
    (400, {}, "error", "проверьте параметры"),
    (502, "Bad gateway", "network", "код 502"),
])
def test_hh_errors_are_explained(answer, hh, status, body, code, text):
    answer(status, body)
    fails(code, text, hh.search, "t", SearchQuery("python"))


@pytest.mark.parametrize(("status", "body", "code", "text"), [
    (410, {}, "expired", "истёк"),
    (400, {"error": {"message": "Token expired"}}, "expired", "истёк"),
    (401, {}, "auth", "подключите учётную запись заново"),
    (403, {"error": {"message": "no tariff"}}, "access", "(no tariff)"),
    (404, {}, "not_found", "удалили или скрыли"),
    (429, {}, "limit", "попробуйте через минуту"),
    (400, {"error": "bad town"}, "error", "bad town"),
    (500, "<html>", "network", "код 500"),
])
def test_superjob_errors_are_explained(answer, sj, status, body, code, text):
    answer(status, body)
    fails(code, text, sj.search, "t", SearchQuery("python"))


@pytest.mark.parametrize(("exc", "text"), [(httpx.ReadTimeout("t"), "не ответил вовремя"),
                                           (httpx.ConnectError("c"), "Не удалось связаться")])
def test_network_failures(answer, hh, sj, exc, text):
    answer(exc=exc)
    for conn in (hh, sj):
        fails("network", text, conn.account, "t")
        fails("network", text, conn.refresh, "r")


@pytest.mark.parametrize(("status", "body", "code", "text"), [
    (400, {"error": "invalid_request", "error_description": "bad redirect url"}, "config", "адрес возврата"),
    (400, {"error": "invalid_client"}, "config", "Client ID или Client Secret"),
    (400, {"error": "invalid_grant", "error_description": "code expired"}, "auth", "(code expired)"),
    (200, {"token_type": "bearer"}, "auth", "нет токена"),
])
def test_hh_login_errors(answer, hh, status, body, code, text):
    answer(status, body)
    fails(code, text, hh.exchange_code, "code", "https://hr.example.ru/", "verifier")


@pytest.mark.parametrize(("status", "body", "code", "text"), [
    (400, {"error": {"message": "Redirect_uri mismatch"}}, "config", "адрес возврата"),
    (400, {"error": {"code": 77}}, "auth", "(77)"),
    (200, {}, "auth", "нет токена"),
])
def test_superjob_login_errors(answer, sj, status, body, code, text):
    answer(status, body)
    fails(code, text, sj.exchange_code, "code", "https://hr.example.ru/", "")


def test_superjob_token_lifetime(answer, sj):
    answer(body={"access_token": "a", "expires_in": 60})
    assert sj.refresh("r") == Tokens("a", "", 60)
    # ttl — момент окончания, а не длительность.
    answer(body={"access_token": "a", "refresh_token": "b", "ttl": int(datetime.now(UTC).timestamp()) + 600})
    assert 590 <= sj.refresh("r").expires_in <= 600


def test_hh_needs_contact_email():
    fails("config", "контактную почту", HHConnector("id", "s").account, "t")


def test_applicant_accounts_are_rejected(answer, hh, sj):
    answer(body={"is_employer": False, "hr": False})
    for conn in (hh, sj):
        fails("auth", "учётная запись соискателя", conn.account, "t")


def test_access_is_optional(answer, hh, sj):
    """Не узнали остаток просмотров — вход всё равно действует."""
    answer(500, {})
    assert hh.access("t", {"employer_id": "1", "manager_id": "2"}) == {} == sj.access("t", {})
    assert hh.access("t", {"employer_id": "1"}) == {}
    answer(body={"left": 0})
    assert hh.access("t", {"employer_id": "1", "manager_id": "2"}) == {"limit": "осталось просмотров резюме сегодня: 0"}
    answer(body={"tariffs": [{"resume_count": 3}, {"resume_count": "4"}, None, {}]})
    assert sj.access("t", {}) == {"limit": "осталось открытий резюме по тарифу: 7"}


QUERY = SearchQuery("python", area="113", experience="between3And6", salary_from=100, salary_to=200, period_days=5,
                    order_by="salary_asc", page=2, per_page=500)


def test_hh_search_filters(answer, hh):
    answer(body={"found": 3, "pages": 1, "items": [None, {"title": "без id"}, {
        "id": 7, "title": None, "area": "Москва", "salary": {"amount": 1000, "currency": "KZT"}, "total_experience": 5,
        "experience": ["?", {"position": "Дизайнер"}]}]})
    page = hh.search("t", QUERY)
    params = dict(answer.requests[-1].url.params)
    assert params == {"text": "python", "page": "2", "per_page": "50", "area": "113", "experience": "between3And6", "currency": "RUR",
                      "salary_from": "100", "salary_to": "200", "period": "5", "order_by": "salary_asc"}
    # Битые строки выдачи пропускаются, неполные показываются.
    assert [(i.id, i.title, i.area, i.salary, i.experience_months, i.recent_jobs) for i in page.items] == [
        ("7", "Без названия", "", "1 000 KZT", None, ["Дизайнер"])]


def test_superjob_search_filters(answer, sj):
    answer(body={"total": 950, "objects": [None, {}, {
        "id": 7, "profession": "", "payment": "много", "date_last_modified": "вчера",
        "work_history": [{"yearbeg": 2020, "monthbeg": 1, "yearend": 2021, "monthend": 3, "name": "Вега"}, {"yearbeg": "?"}, None]}]})
    page = sj.search("t", QUERY)
    params = dict(answer.requests[-1].url.params)
    # Срок округляется вверх до того, что умеет SuperJob; больше 500 резюме он не отдаёт.
    assert params == {"keyword": "python", "page": "2", "count": "100", "town": "113", "experience_from": "3", "experience_to": "6",
                      "payment_from": "100", "payment_to": "200", "period": "7", "order_field": "payment", "order_direction": "asc"}
    assert (page.found, page.pages) == (950, 5)
    item, = page.items
    assert (item.title, item.salary, item.updated_at, item.experience_months, item.recent_jobs) == ("Без названия", "", "", 14, ["Вега"])
    sj.search("t", SearchQuery("python", experience="moreThan6", period_days=30))
    params = dict(answer.requests[-1].url.params)
    assert params["experience_from"] == "6" and "experience_to" not in params and params["period"] == "0"


def test_hh_render_skips_unexpected_types():
    text = hh_render({"title": "Инженер<br>связи", "area": "?", "relocation": {"type": {"name": "готов к переезду"}},
                      "salary": {"amount": 0}, "schedule": None,
                      "experience": [None, {"position": "Инженер", "industry": {"name": "Связь"}, "end": "2020-01-01"}],
                      "education": {"level": "?", "additional": [None, {"name": "Курсы", "year": 2019}]},
                      "language": [{"name": "Немецкий"}, None], "certificate": [{"title": "CCNA"}, {}]})
    assert text == ("Желаемая должность: Инженер\nсвязи\nПереезд: готов к переезду\n\nОпыт работы:\nИнженер\nОтрасль: Связь\n\n"
                    "Образование:\n2019, Курсы\n\nЯзыки: Немецкий\n\nСертификаты: CCNA")


def test_superjob_render_full_and_empty():
    text = sj_render({"profession": "Логист", "town": "Казань", "payment": 90000, "currency": "usd",
                      "type_of_work": {"title": "полный день"}, "experience_text": "5 лет",
                      "work_history": [{"yearbeg": 2020, "yearend": 2021, "profession": "Логист", "work": "Склад"}],
                      "languages": [{"language": {"title": "Китайский"}}, None],
                      "achievements": "Сократил сроки", "additional_info": "Права B"})
    assert text == ("Желаемая должность: Логист\nГород: Казань\nЖелаемая зарплата: 90 000 $\nЗанятость и график: полный день\n"
                    "Общий опыт: 5 лет\n\n"
                    "Опыт работы:\n2020 — 2021  Логист\nСклад\n\nЯзыки: Китайский\n\nДостижения:\nСократил сроки\n\nО себе:\nПрава B")
    assert sj_render({}) == "Желаемая должность:"


def test_hh_contacts(answer, hh):
    answer(body={"actions": {"get_with_contact": {"url": "https://evil.example/resumes/1"}}})
    fails("error", "неожиданную ссылку", hh.contacts, "t", "abc")
    answer(body={})
    fails("access", "недоступны", hh.contacts, "t", "abc")
    answer(body={"contact": [None, {"type": "?", "value": ""}, {"type": {"id": "email"}, "value": None}]})
    fails("access", "скрыл контакты", hh.contacts, "t", "abc")
    answer(body={"contact": [{"type": {"id": "home", "name": "Домашний"}, "value": {"country": "7", "city": "843", "number": "000"}},
                             {"type": {"id": "skype"}, "value": "live:me"}]})
    assert [(c.kind, c.label, c.value) for c in hh.contacts("t", "abc")] == [
        ("phone", "Домашний", "7 843 000"), ("other", "skype", "live:me")]


def test_superjob_contacts(answer, sj):
    fails("not_found", "Неверный идентификатор", sj.contacts, "t", "../1")
    answer(body={"error": "лимит"})
    fails("access", "лимит", sj.contacts, "t", "1")
    answer(body={"resume": {"phone1": ""}})
    fails("access", "проверьте тариф", sj.contacts, "t", "1")
    answer(body={"skype": "me"})
    assert [(c.kind, c.value) for c in sj.contacts("t", "1")] == [("other", "me")]


def test_superjob_resume_without_date(answer, sj):
    answer(body={"profession": "Логист", "date_last_modified": "вчера", "lastname": "Тестов"})
    doc = sj.resume("t", "15")
    assert (doc.id, doc.name, doc.updated_at) == ("15", "Тестов", None)


def test_unknown_platform_and_words():
    from app.sources import connector

    with pytest.raises(SourceError):
        connector("avito", "id", "secret", {})
    assert [base.months_text(m) for m in (0, 1, 14, 60, 131)] == ["", "1 месяц", "1 год 2 месяца", "5 лет", "10 лет 11 месяцев"]
    assert base.clean(None) == "" and base.clean("a&nbsp;&amp;  b") == "a & b"


def test_custom_ca_is_used(monkeypatch, tmp_path):
    from app.config import get_settings

    seen = {}
    monkeypatch.setattr(get_settings(), "sources_ca_bundle", tmp_path / "ca.pem")
    monkeypatch.setattr(httpx, "Client", lambda **kw: seen.update(kw))
    base.client()
    assert seen["verify"] == str(tmp_path / "ca.pem") and seen["follow_redirects"] is False
