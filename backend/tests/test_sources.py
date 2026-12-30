"""Площадки с резюме: подключение hh.ru и SuperJob, поиск, импорт в вакансию, контакты, безопасность."""
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from tests.conftest import first
from tests.fake_sources import FakeAPI


@pytest.fixture
def fake(monkeypatch):
    from app.config import get_settings
    from app.sources import base

    monkeypatch.setattr(get_settings(), "secret_key", "test-secret-" + "x" * 32)
    api = FakeAPI()
    monkeypatch.setattr(base, "TRANSPORT", httpx.MockTransport(api.handler))
    return api


def _vacancy(client, fixture_text):
    desc = fixture_text("vacancy.txt")
    reqs = client.post("/api/vacancies/extract-requirements", json={"description": desc}).json()["requirements"]
    r = client.post("/api/vacancies", json={"title": "Python-разработчик", "description": desc, "requirements": reqs})
    assert r.status_code == 201
    return r.json()


HH = {"kind": "hh", "name": "hh.ru компании", "client_id": "hh-client", "client_secret": "hh-secret-1234",
      "redirect_uri": "https://hr.example.ru/", "options": {"contact_email": "it@example.ru"}}
SJ = {"kind": "superjob", "name": "SuperJob", "client_id": "123", "client_secret": "sj-secret",
      "redirect_uri": "https://hr.example.ru/"}


def _connect(client, body=None, code="good-code"):
    src = client.post("/api/sources", json=body or HH)
    assert src.status_code == 201, src.text
    src = src.json()
    url = client.post(f"/api/sources/{src['id']}/connect").json()["url"]
    state = parse_qs(urlparse(url).query)["state"][0]
    done = client.post("/api/sources/oauth/complete",
                       json={"redirect_url": f"https://hr.example.ru/?code={code}&state={state}"})
    return src, url, done


def test_catalog_lists_platforms(client):
    body = client.get("/api/sources/catalog").json()
    assert {x["kind"] for x in body["available"]} == {"hh", "superjob"}
    assert any("Авито" in x["title"] for x in body["unavailable"])


def test_secret_key_required(client, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "secret_key", "")
    r = client.post("/api/sources", json=HH)
    assert r.status_code == 400 and "HRA_SECRET_KEY" in r.json()["detail"]


def test_hh_requires_contact_email(client, fake):
    r = client.post("/api/sources", json={**HH, "options": {}})
    assert r.status_code == 422


def test_redirect_must_be_https(client, fake):
    r = client.post("/api/sources", json={**HH, "redirect_uri": "http://hr.example.ru/"})
    assert r.status_code == 422


def test_hh_connect_search_import_compare(client, fake, fixture_text):
    src, url, done = _connect(client)
    # Секрет не возвращается, только последние символы.
    assert src["has_secret"] and src["key_hint"] == "1234" and "hh-secret" not in str(src)
    q = parse_qs(urlparse(url).query)
    assert q["role"] == ["employer"] and q["code_challenge_method"] == ["S256"] and q["client_id"] == ["hh-client"]
    assert done.status_code == 200, done.text
    s = done.json()
    assert s["connected"] and s["status"] == "ok"
    assert s["account"]["employer"] == "ООО «Демо-компания»" and "48" in s["account"]["access"]["limit"]

    v = _vacancy(client, fixture_text)
    r = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/search", json={"text": "Python-разработчик"})
    assert r.status_code == 200, r.text
    found = r.json()
    assert found["found"] == 2 and not any(x["imported"] for x in found["items"])
    first = found["items"][0]
    # В выдаче нет возраста, пола и контактов.
    assert set(first) == {"id", "title", "url", "area", "salary", "experience_months", "recent_jobs", "updated_at", "imported"}
    assert first["salary"] == "350 000 ₽" and first["recent_jobs"][0].startswith("Ведущий Python-разработчик")

    imp = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/import", json={"ids": ["a1b2c3", "d4e5f6"]})
    assert imp.status_code == 200, imp.text
    assert len(imp.json()["candidates"]) == 2 and imp.json()["errors"] == []
    cands = client.get(f"/api/vacancies/{v['id']}/candidates").json()
    assert {c["status"] for c in cands} == {"done"}
    best = cands[0]
    assert best["display_name"] == "Тестов Игорь" and best["source"] == "hh"
    assert best["source_url"] == "https://hh.ru/resume/a1b2c3" and best["recommendation"] == "good"
    detail = client.get(f"/api/candidates/{best['id']}").json()
    text = detail["anonymized_text"]
    # В модель не уходят ФИО, возраст, дата рождения, пол и гражданство.
    for leaked in ("Игорь", "Тестов", "1993", "Возраст", "Мужской", "Россия", "Гражданство"):
        assert leaked not in text, leaked
    assert "FastAPI" in text and "Наставник" in text
    # Импортированные кандидаты сравниваются в общей матрице.
    matrix = client.get(f"/api/vacancies/{v['id']}/matrix").json()
    assert len(matrix["rows"]) == 2

    again = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/import", json={"ids": ["a1b2c3"]}).json()
    assert again["candidates"] == [] and "уже в вакансии" in again["errors"][0]["error"]
    found = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/search", json={"text": "python"}).json()
    assert all(x["imported"] for x in found["items"])

    events = [e["action"] for e in client.get("/api/audit").json()]
    assert {"source.connect", "source.search", "candidate.import"} <= set(events)


def test_contacts_need_confirmation_and_are_not_stored(client, fake, fixture_text):
    src, _, _ = _connect(client)
    v = _vacancy(client, fixture_text)
    client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/import", json={"ids": ["a1b2c3"]})
    cid = client.get(f"/api/vacancies/{v['id']}/candidates").json()[0]["id"]
    r = client.post(f"/api/candidates/{cid}/contacts", json={})
    assert r.status_code == 400 and fake.contacts_opened == []
    r = client.post(f"/api/candidates/{cid}/contacts", json={"confirm": True})
    assert r.status_code == 200, r.text
    assert {"kind": "email", "label": "Эл. почта", "value": "igor.test@example.com"} in r.json()["contacts"]
    assert fake.contacts_opened == ["a1b2c3"]
    detail = client.get(f"/api/candidates/{cid}").json()
    assert "igor.test@example.com" not in str(detail)
    assert "candidate.contacts" in [e["action"] for e in client.get("/api/audit").json()]


def test_contacts_policy(client, new_client, fake, fixture_text):
    src, _, _ = _connect(client)
    v = _vacancy(client, fixture_text)
    client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/import", json={"ids": ["a1b2c3"]})
    cid = client.get(f"/api/vacancies/{v['id']}/candidates").json()[0]["id"]
    client.put(f"/api/sources/{src['id']}", json={**HH, "client_secret": "", "options": {**HH["options"], "contacts": "off"}})
    r = client.post(f"/api/candidates/{cid}/contacts", json={"confirm": True})
    assert r.status_code == 403 and fake.contacts_opened == []


def test_upload_candidate_has_no_contacts_button(client, fake, fixture_text, fixture_bytes):
    v = _vacancy(client, fixture_text)
    client.post(f"/api/vacancies/{v['id']}/candidates", files=[("files", ("r.txt", fixture_bytes("resume_good.txt"), "text/plain"))])
    cand = client.get(f"/api/vacancies/{v['id']}/candidates").json()[0]
    assert cand["source"] == "upload"
    assert client.post(f"/api/candidates/{cand['id']}/contacts", json={"confirm": True}).status_code == 400


def test_expired_token_is_refreshed(client, fake, fixture_text):
    src, _, _ = _connect(client)
    v = _vacancy(client, fixture_text)
    fake.hh_expired = True
    r = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/search", json={"text": "python"})
    assert r.status_code == 200, r.text
    assert fake.hh_access == "hh-access-1x"


def test_revoked_token_disconnects(client, fake, fixture_text):
    src, _, _ = _connect(client)
    v = _vacancy(client, fixture_text)
    fake.hh_access = "revoked-elsewhere"
    r = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/search", json={"text": "python"})
    assert r.status_code == 409 and "заново" in r.json()["detail"]
    s = first(x for x in client.get("/api/sources").json() if x["id"] == src["id"])
    assert not s["connected"] and s["status"] == "error" and "заново" in s["status_error"]


def test_no_paid_access_is_explained(client, fake, fixture_text):
    src, _, _ = _connect(client)
    v = _vacancy(client, fixture_text)
    fake.hh_paid = False
    r = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/search", json={"text": "python"})
    assert r.status_code == 403 and "платного" in r.json()["detail"]


def test_applicant_account_rejected(client, fake):
    fake.hh_employer = False
    _, _, done = _connect(client)
    assert done.status_code == 200
    assert done.json()["status"] == "error" and "соискателя" in done.json()["status_error"]
    assert not done.json()["connected"]


def test_bad_code_and_tampered_state(client, fake):
    _, url, done = _connect(client, code="wrong")
    assert done.status_code == 409
    state = parse_qs(urlparse(url).query)["state"][0]
    bad = client.post("/api/sources/oauth/complete", json={"code": "good-code", "state": state[:-4] + "AAAA"})
    assert bad.status_code == 400
    denied = client.post("/api/sources/oauth/complete", json={"redirect_url": "https://hr.example.ru/?error=access_denied&state=x"})
    assert denied.status_code == 400


def test_state_bound_to_user_and_org(client, new_client, fake):
    _, url, _ = _connect(client, code="wrong")
    state = parse_qs(urlparse(url).query)["state"][0]
    other = new_client()
    r = other.post("/api/sources/oauth/complete", json={"code": "good-code", "state": state})
    assert r.status_code == 400 and fake.hh_access == "hh-access-1"


def test_organizations_are_isolated(client, new_client, fake, fixture_text):
    src, _, _ = _connect(client)
    other = new_client()
    assert other.get("/api/sources").json() == []
    ov = _vacancy(other, fixture_text)
    r = other.post(f"/api/vacancies/{ov['id']}/sources/{src['id']}/search", json={"text": "python"})
    assert r.status_code == 404


def test_recruiter_can_search_but_not_manage(client, new_client, fake, fixture_text):
    src, _, _ = _connect(client)
    inv = client.post("/api/users/invites", json={"role": "recruiter"})
    assert inv.status_code == 201, inv.text
    rec = new_client(register=False)
    from tests.conftest import PASSWORD

    r = rec.post(f"/api/auth/invite/{inv.json()['token']}", json={"email": "rec-src@hra.dev", "password": PASSWORD, "name": "R"})
    assert r.status_code == 201, r.text
    assert rec.get("/api/sources").status_code == 403
    assert [x["id"] for x in rec.get("/api/sources/enabled").json()] == [src["id"]]
    v = _vacancy(client, fixture_text)
    assert rec.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/search", json={"text": "python"}).status_code == 200


def test_superjob_flow(client, fake, fixture_text):
    src, url, done = _connect(client, body=SJ, code="sj-code")
    assert urlparse(url).netloc == "www.superjob.ru"
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "ok" and "30" in done.json()["account"]["access"]["limit"]
    v = _vacancy(client, fixture_text)
    found = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/search",
                        json={"text": "python", "experience": "between3And6", "period_days": 30}).json()
    assert found["found"] == 1 and found["items"][0]["salary"] == "250 000 ₽"
    imp = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/import", json={"ids": ["1001"]}).json()
    assert len(imp["candidates"]) == 1 and imp["candidates"][0]["source"] == "superjob"
    cid = imp["candidates"][0]["id"]
    detail = client.get(f"/api/candidates/{cid}").json()
    assert "Демонстров" not in detail["anonymized_text"] and "FastAPI" in detail["anonymized_text"]
    r = client.post(f"/api/candidates/{cid}/contacts", json={"confirm": True})
    assert r.status_code == 200 and r.json()["contacts"][0]["value"] == "+7 900 000-00-02"


def test_delete_source_keeps_candidates(client, fake, fixture_text):
    src, _, _ = _connect(client)
    v = _vacancy(client, fixture_text)
    client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/import", json={"ids": ["a1b2c3"]})
    assert client.delete(f"/api/sources/{src['id']}").status_code == 204
    cands = client.get(f"/api/vacancies/{v['id']}/candidates").json()
    assert len(cands) == 1 and cands[0]["source"] == "hh"
    assert client.post(f"/api/candidates/{cands[0]['id']}/contacts", json={"confirm": True}).status_code == 409


def test_hh_render_excludes_sensitive_fields():
    from app.sources.hh import render
    from tests.fake_sources import HH_RESUMES

    text = render(HH_RESUMES["a1b2c3"])
    assert "Ведущий Python-разработчик — ООО «Альфа-Софт»" in text
    assert "<p>" not in text and "7 лет 2 месяца" in text


def test_source_form_and_login_problems(client, fake):
    src, _, done = _connect(client)
    sid = src["id"]
    assert client.put(f"/api/sources/{sid}", json={**HH, "kind": "superjob"}).status_code == 400
    # Новый Client ID — другое приложение: прежний вход забывается, секрет остаётся.
    r = client.put(f"/api/sources/{sid}", json={**HH, "client_id": "new", "client_secret": ""}).json()
    assert done.json()["connected"] and not r["connected"] and r["has_secret"]
    r = client.post(f"/api/sources/{sid}/check")
    assert r.status_code == 409 and "сначала войдите" in r.json()["detail"]
    for body, text in (({"code": "x"}, "Нет кода входа"), ({"redirect_url": "https://hr.example.ru/?error=access_denied"}, "вход отменён"),
                       ({"code": "x", "state": "чужой"}, "не от этой программы")):
        r = client.post("/api/sources/oauth/complete", json=body)
        assert r.status_code == 400 and text in r.json()["detail"], r.text
    assert client.post("/api/sources/нет/check").status_code == 404


def test_disabled_source_is_not_used(client, fake, fixture_text):
    src, _, _ = _connect(client)
    v = _vacancy(client, fixture_text)
    assert client.put(f"/api/sources/{src['id']}", json={**HH, "client_secret": "", "enabled": False}).status_code == 200
    r = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/search", json={"text": "python"})
    assert r.status_code >= 400 and "выключена в настройках" in r.json()["detail"]


def test_disconnect_and_check(client, fake):
    src, _, _ = _connect(client)
    assert client.post(f"/api/sources/{src['id']}/check").json()["status"] == "ok"
    fake.hh_paid = False
    fake.hh_access = "revoked"  # вход отозван на стороне площадки
    r = client.post(f"/api/sources/{src['id']}/check").json()
    assert r["status"] == "error" and not r["connected"] and "заново" in r["status_error"]
    r = client.post(f"/api/sources/{src['id']}/disconnect").json()
    assert (r["status"], r["status_error"]) == ("disconnected", "")


def test_import_stops_when_access_is_lost(client, fake, fixture_text):
    src, _, _ = _connect(client)
    v = _vacancy(client, fixture_text)
    url = f"/api/vacancies/{v['id']}/sources/{src['id']}/import"
    r = client.post(url, json={"ids": ["нет-такого", "a1b2c3", " a1b2c3 "]}).json()
    assert len(r["candidates"]) == 1 and len(r["errors"]) == 1  # одно не найдено — остальные добавлены, повтор не считается
    fake.hh_access = fake.hh_refresh = "revoked"
    before = len(fake.calls)
    r = client.post(url, json={"ids": ["d4e5f6", "x1", "x2"]}).json()
    assert r["candidates"] == [] and len(r["errors"]) == 1  # следующие не запрашиваются: упали бы так же
    assert len(fake.calls) - before <= 2
    empty = client.post("/api/vacancies", json={"title": "Без требований", "requirements": []}).json()
    r = client.post(f"/api/vacancies/{empty['id']}/sources/{src['id']}/import", json={"ids": ["a1b2c3"]})
    assert r.status_code == 400 and "Сначала добавьте требования" in r.json()["detail"]


def test_contacts_after_source_is_deleted(client, fake, fixture_text):
    src, _, _ = _connect(client)
    v = _vacancy(client, fixture_text)
    cand = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/import", json={"ids": ["a1b2c3"]}).json()["candidates"][0]
    client.delete(f"/api/sources/{src['id']}")
    r = client.post(f"/api/candidates/{cand['id']}/contacts", json={"confirm": True})
    assert r.status_code == 409 and "удалена" in r.json()["detail"]


def test_login_state_expires(client, fake, monkeypatch):
    from app.services import sources as svc

    monkeypatch.setattr(svc, "STATE_TTL", -1)
    _, _, done = _connect(client)
    assert done.status_code == 400 and "устарела" in done.json()["detail"]


def test_expired_login_without_refresh_token(client, fake, fixture_text, monkeypatch):
    fake.hh_refresh = ""
    src, _, _ = _connect(client)
    v = _vacancy(client, fixture_text)
    fake.hh_expired = True
    r = client.post(f"/api/vacancies/{v['id']}/sources/{src['id']}/search", json={"text": "python"})
    assert r.status_code >= 400 and "истёк: подключите" in r.json()["detail"]
