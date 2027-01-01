"""Изоляция организаций по всем адресам API сразу, а не по списку избранных.

Список адресов берётся из самой программы. Новый адрес без решения «кому он открыт» и «что ответит чужому»
роняет эти тесты: забыть проверку доступа молча не получится. Данные вымышленные.
"""
import logging
import re
import traceback
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy import event, func, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.config import get_settings
from app.db import Base, SessionLocal, _strip_values, close_session, engine, is_postgres, make_engine, set_org
from app.security import login_limiter
from app.services import analysis
from tests.conftest import PASSWORD, first

NO_ID = "0" * 32

# Открыто без входа. Меняете список — объясните в PR, почему адрес не требует входа.
PUBLIC = {
    "GET /api/health", "GET /api/ready", "GET /api/auth/config", "POST /api/auth/join", "POST /api/auth/register",
    "POST /api/auth/login", "POST /api/auth/recover", "POST /api/auth/invite-info", "POST /api/auth/invite-accept",
    "GET /api/auth/invite/{token}", "POST /api/auth/invite/{token}", "POST /api/auth/forgot", "POST /api/auth/reset-info",
    "POST /api/auth/reset", "POST /api/auth/local/reset",
}
# Только владелец (роль admin): сотрудник получает 403.
OWNER_ONLY = {
    "GET /api/users", "POST /api/users", "PATCH /api/users/{user_id}", "POST /api/users/{user_id}/sessions/end",
    "POST /api/users/{user_id}/2fa/reset", "POST /api/users/{user_id}/reset-link",
    "DELETE /api/users/{user_id}/access-request",
    "POST /api/users/{user_id}/approve", "DELETE /api/users/{user_id}/signup", "GET /api/users/invites",
    "POST /api/users/invites", "DELETE /api/users/invites/{invite_id}", "DELETE /api/vacancies/{vacancy_id}",
    "GET /api/candidates/{candidate_id}/export", "PATCH /api/organization", "GET /api/organization/security",
    "PATCH /api/organization/security", "GET /api/audit", "GET /api/audit/export", "GET /api/reports/ai-usage",
    "GET /api/ai/settings", "PUT /api/ai/settings", "POST /api/ai/providers", "PUT /api/ai/providers/{provider_id}",
    "DELETE /api/ai/providers/{provider_id}", "GET /api/ai/catalog", "GET /api/ai/providers/{provider_id}/models",
    "POST /api/ai/providers/{provider_id}/test", "POST /api/ai/quick-connect", "GET /api/ai/usage",
    "GET /api/ai/pricing",
    "GET /api/admin/system", "GET /api/transfer", "POST /api/transfer", "POST /api/admin/import", "GET /api/sources",
    "POST /api/sources", "PUT /api/sources/{source_id}", "DELETE /api/sources/{source_id}",
    "POST /api/sources/{source_id}/connect", "POST /api/sources/oauth/complete", "POST /api/sources/{source_id}/check",
    "POST /api/sources/{source_id}/disconnect",
}
# Правильные тела запросов к чужим объектам: с неверным телом ответом был бы 422, и проверка доступа не выполнилась бы.
BODIES = {
    "PATCH /api/users/{user_id}": {"name": "взлом"},
    "POST /api/users/{user_id}/reset-link": {"reset_second_step": True},
    "PATCH /api/vacancies/{vacancy_id}": {"title": "взлом"},
    "POST /api/candidates/{candidate_id}/chat": {"message": "Где работал кандидат?"},
    "PUT /api/candidates/{candidate_id}/decision": {"decision": "reject"},
    "PUT /api/candidates/{candidate_id}/consent": {"consent": "withdrawn"},
    "PUT /api/ai/providers/{provider_id}": {"name": "взлом", "base_url": "https://api.example.com/v1"},
    "POST /api/ai/providers/{provider_id}/test": {"model": "m"},
    "PUT /api/sources/{source_id}": {"kind": "hh", "name": "взлом"},
    "POST /api/vacancies/{vacancy_id}/sources/{source_id}/search": {"text": "python"},
    "POST /api/vacancies/{vacancy_id}/sources/{source_id}/import": {"ids": ["1"]},
    "POST /api/candidates/{candidate_id}/contacts": {"confirm": True},
}
UPLOAD = "POST /api/vacancies/{vacancy_id}/candidates"


def _operations(app) -> list[tuple[str, str]]:
    return [(method.upper(), path) for path, methods in app.openapi()["paths"].items() for method in methods]


def _call(client, method: str, path: str, ids: dict[str, str]):
    op = f"{method} {path}"
    url = re.sub(r"\{(\w+)\}", lambda m: ids.get(m.group(1), NO_ID), path)
    if op == UPLOAD:
        return client.post(url, files=[("files", ("cv.txt", b"Python 5", "text/plain"))])
    return client.request(method, url, json=BODIES.get(op))


@pytest.fixture
def victim(client, monkeypatch):
    """Организация, у которой есть объекты всех видов. Метка в каждом тексте: по ней видна утечка."""
    monkeypatch.setattr(get_settings(), "secret_key", uuid.uuid4().hex)
    mark = f"Метка{uuid.uuid4().hex[:10]}"
    v = client.post("/api/vacancies", json={"title": mark, "description": mark, "requirements": [{"text": f"Python {mark}"}]})
    up = client.post(f"/api/vacancies/{v.json()['id']}/candidates",
                     files=[("files", (f"{mark}.txt", f"Опыт Python {mark} в проекте 5 лет".encode(), "text/plain"))])
    user = client.post("/api/users", json={"email": f"{mark[5:]}@hra.dev", "name": mark, "role": "recruiter",
                                           "temporary_password": PASSWORD})
    invite = client.post("/api/users/invites", json={"email": f"i{mark[5:]}@hra.dev"})
    provider = client.post("/api/ai/providers", json={"name": mark, "base_url": "https://api.example.com/v1"})
    source = client.post("/api/sources", json={"kind": "superjob", "name": mark, "client_id": "1",
                                               "client_secret": uuid.uuid4().hex})
    for r in (v, up, user, invite, provider, source):
        assert r.status_code == 201, r.text
    ids = {"vacancy_id": v.json()["id"], "candidate_id": up.json()["candidates"][0]["id"], "user_id": user.json()["id"],
           "invite_id": invite.json()["id"], "provider_id": provider.json()["id"], "source_id": source.json()["id"]}
    return {"ids": ids, "mark": mark, "org": client.get("/api/auth/me").json()["organization_id"]}


def _leaks(body: str, victim: dict) -> list[str]:
    return [x for x in (victim["mark"], victim["mark"][5:], victim["org"], *victim["ids"].values()) if x in body]


def _state(client, ids: dict[str, str]) -> dict:
    """Что видит владелец: чужие запросы не должны изменить ни одного поля."""
    cand = client.get(f"/api/candidates/{ids['candidate_id']}").json()
    return {"vacancy": client.get(f"/api/vacancies/{ids['vacancy_id']}").json(), "candidate": cand,
            "chat": client.get(f"/api/candidates/{ids['candidate_id']}/chat").json(),
            "file": client.get(f"/api/candidates/{ids['candidate_id']}/file").content,
            "users": client.get("/api/users").json(), "invites": client.get("/api/users/invites").json(),
            "providers": client.get("/api/ai/settings").json()["providers"], "sources": client.get("/api/sources").json()}


def test_every_operation_needs_login_unless_listed(app, new_client):
    guest = new_client(register=False)
    ops = _operations(app)
    assert {f"{m} {p}" for m, p in ops} >= PUBLIC | OWNER_ONLY, "в списках есть адреса, которых больше нет"
    open_ops = {f"{m} {p}" for m, p in ops if _call(guest, m, p, {}).status_code != 401}
    assert open_ops - PUBLIC == set()


def test_every_changing_operation_needs_csrf_header(app, client):
    del client.headers["X-Requested-With"]
    changing = [(m, p) for m, p in _operations(app) if m != "GET"]
    assert changing
    assert [f"{m} {p}" for m, p in changing if _call(client, m, p, {}).status_code != 403] == []


def test_owner_operations_are_closed_for_staff(app, client, new_client):
    email, temp = f"staff-{uuid.uuid4().hex[:8]}@hra.dev", f"Tmp1-{uuid.uuid4().hex[:10]}"
    client.post("/api/users", json={"email": email, "temporary_password": temp, "role": "recruiter"})
    staff = new_client(register=False)
    staff.post("/api/auth/login", json={"email": email, "password": temp})
    assert staff.post("/api/auth/password", json={"current_password": temp, "new_password": PASSWORD}).status_code == 204
    closed = set()
    for method, path in _operations(app):
        if path.startswith("/api/auth/"):
            continue  # свои вход, выход и пароль; выход завершил бы сессию посреди проверки
        login_limiter.clear()
        if _call(staff, method, path, {}).status_code == 403:
            closed.add(f"{method} {path}")
    assert closed == OWNER_ONLY


def test_no_operation_reaches_objects_of_another_org(app, client, new_client, victim):
    evil = new_client(org="Чужая")
    before = _state(client, victim["ids"])
    wrong = []
    for method, path in _operations(app):
        if "{" not in path or f"{method} {path}" in PUBLIC:
            continue
        r = _call(evil, method, path, victim["ids"])
        if r.status_code != 404 or _leaks(r.text, victim):
            wrong.append(f"{method} {path}: {r.status_code} {r.text[:120]}")
    assert wrong == [], "чужой объект должен отвечать 404; для нового адреса с телом добавьте его в BODIES"
    assert _state(client, victim["ids"]) == before


def test_foreign_id_inside_own_object_is_refused(new_client, victim):
    """Своя вакансия в адресе не открывает чужую учётную запись площадки, а чужой провайдер не назначается на роль."""
    evil = new_client(org="Чужая")
    own = evil.post("/api/vacancies", json={"title": "Своя", "requirements": [{"text": "Python"}]}).json()["id"]
    source = victim["ids"]["source_id"]
    assert evil.post(f"/api/vacancies/{own}/sources/{source}/search", json={"text": "python"}).status_code == 404
    assert evil.post(f"/api/vacancies/{own}/sources/{source}/import", json={"ids": ["1"]}).status_code == 404
    r = evil.get(f"/api/vacancies/{own}/matrix.xlsx", params={"ids": victim["ids"]["candidate_id"]})
    assert victim["mark"].encode() not in r.content
    r = evil.put("/api/ai/settings", json={"roles": {"strong": {"provider_id": victim["ids"]["provider_id"], "model": "m"}}})
    assert r.status_code in (404, 422), r.text
    analytics = evil.get("/api/reports/analytics", params={"vacancy_id": victim["ids"]["vacancy_id"]})
    assert _leaks(analytics.text.replace(victim["ids"]["vacancy_id"], ""), victim) == []


def test_import_cannot_take_over_foreign_ids(client, new_client, victim):
    evil = new_client(org="Чужая")
    ids = victim["ids"]
    before = _state(client, ids)
    cand = {"id": ids["candidate_id"], "file_name": "x.txt", "raw_text": "x", "anonymized_text": "x", "status": "done",
            "consent": "unknown", "analyses": []}
    assert evil.post("/api/admin/import", json={"vacancy": {"id": ids["vacancy_id"], "title": "x"},
                                                "candidates": [cand]}).status_code == 422
    r = evil.post("/api/admin/import", json={"vacancy": {"id": uuid.uuid4().hex, "title": "x"}, "candidates": [cand]})
    assert r.status_code == 422 or r.json()["added"] == 0
    assert evil.get(f"/api/candidates/{ids['candidate_id']}").status_code == 404
    assert _state(client, ids) == before


def test_lists_and_reports_do_not_mention_another_org(app, new_client, victim):
    evil = new_client(org="Чужая")
    checked = 0
    for method, path in _operations(app):
        if method != "GET" or "{" in path:
            continue
        r = evil.get(path)
        assert _leaks(r.text, victim) == [], path
        checked += r.status_code == 200
    assert checked >= 15  # списки действительно открылись, а не ответили отказом


def test_worker_job_cannot_touch_another_org(client, new_client, victim):
    """Задача очереди с организацией B и кандидатом организации A ничего не делает."""
    other = new_client(org="Чужая").get("/api/auth/me").json()["organization_id"]
    cid = victim["ids"]["candidate_id"]
    before = _state(client, victim["ids"])
    analysis.run_analysis_job(other, {"candidate_id": cid, "fresh": True})
    analysis.mark_analysis_failed(other, {"candidate_id": cid}, "сбой")
    assert _state(client, victim["ids"]) == before


def test_logs_have_no_candidate_data(client, caplog, monkeypatch):
    """Журнал сервера читают администраторы и сборщики логов: данных кандидата в нём быть не должно,
    в том числе когда анализ падает."""
    secret = {"имя": "Афанасий Трёхгоров", "почта": "afanasy.trehgorov@example.com", "телефон": "+7 912 345-67-89",
              "текст": "Уникальный факт из резюме 74519"}
    resume = "\n".join([secret["имя"], secret["почта"], secret["телефон"], secret["текст"], "Python 5 лет"])
    with caplog.at_level(logging.INFO):
        v = client.post("/api/vacancies", json={"title": "Dev", "requirements": [{"text": "Python"}]}).json()

        def send(name: str, body: str):
            r = client.post(f"/api/vacancies/{v['id']}/candidates", files=[("files", (name, body.encode(), "text/plain"))])
            assert r.status_code == 201, r.text
            return r.json()["candidates"][0]["id"]

        assert client.get(f"/api/candidates/{send('a.txt', resume)}").json()["status"] == "done"
        router = analysis.get_router()
        monkeypatch.setattr(router.roles["strong"], "fail", True)
        assert client.get(f"/api/candidates/{send('b.txt', resume + ' и ещё строка')}").json()["status"] == "error"
        client.post("/api/auth/login", json={"email": client.email, "password": "Wrong-password-1"})
    log = caplog.text
    assert "analysis failed" in log  # сбой действительно попал в журнал
    assert [k for k, x in {**secret, "пароль": "Wrong-password-1", "пароль владельца": PASSWORD}.items() if x in log] == []


# ---------- Прямые запросы к базе ----------

# Таблицы без RLS: по ним выполняется вход (организация ещё не известна) и работает общая очередь воркера.
# Их изоляцию держит код, её проверяют тесты выше. Новая таблица с данными организации сюда попадать не должна.
NO_RLS = {"organizations", "users", "auth_sessions", "invites", "jobs", "reset_links"}


@pytest.mark.skipif(engine.dialect.name != "postgresql", reason="нужен PostgreSQL")
def test_rls_covers_every_tenant_table(client, new_client, victim):
    tables = {t.name: t for t in Base.metadata.sorted_tables if t.name not in NO_RLS}
    other = new_client(org="Чужая").get("/api/auth/me").json()["organization_id"]
    client.put("/api/ai/settings", json={"preset": "economy"})
    db = SessionLocal()
    try:
        flags = {name: enabled and forced for name, enabled, forced in db.execute(text(
            "select relname, relrowsecurity, relforcerowsecurity from pg_class where relkind = 'r'"))}
        assert {t for t in tables if not flags.get(t)} == set()
        bypass = db.execute(text("select rolsuper or rolbypassrls from pg_roles where rolname = current_user")).scalar()
        assert bypass is False
        for t, table in tables.items():
            count = select(func.count()).select_from(table).where(table.c.organization_id == victim["org"])
            set_org(db, victim["org"])
            assert db.scalar(count) > 0, f"{t}: нет строк, проверять нечего"
            for stranger in (other, "", "' or '1'='1"):
                set_org(db, stranger)
                assert db.scalar(count) == 0, f"{t}: строки видны чужой организации"
    finally:
        db.rollback()
        close_session(db)


def test_injection_strings_are_just_text(client):
    """Кавычки, SQL и HTML в полях сохраняются как есть и ничего не ломают."""
    for value in ("'; drop table vacancies; --", "\" or 1=1 --", "<script>alert(1)</script>", "{{7*7}}", "%s%n", "../../etc"):
        v = client.post("/api/vacancies", json={"title": value, "requirements": [{"text": value}]})
        assert v.status_code == 201, v.text
        got = client.get(f"/api/vacancies/{v.json()['id']}")
        assert got.json()["title"] == value and got.json()["requirements"][0]["text"] == value
        assert got.headers["content-type"].startswith("application/json")
        assert client.get(f"/api/vacancies/{value}").status_code in (404, 405)
    assert first(client.get("/api/vacancies").json())["title"]


def test_database_errors_do_not_show_personal_data():
    """Ошибка базы уходит в журнал и в jobs.error: значений запроса (резюме, контакты) в ней нет."""
    with SessionLocal() as db, pytest.raises(DBAPIError) as failed:
        db.execute(text("INSERT INTO no_such_table VALUES (:resume)"), {"resume": "Королёв +7 916 000-00-67"})
    assert "no_such_table" in str(failed.value) and "Королёв" not in str(failed.value)


@pytest.mark.parametrize(("sqlstate", "shown"), [
    ("23505", "(PgError) duplicate key"), ("22P02", "(PgError) PgError"), (None, "(PgError) duplicate key, DETAIL: Королёв"),
])
def test_server_details_are_cut_from_errors(sqlstate, shown):
    """То же без PostgreSQL. Ошибки самого драйвера (нет ответа сервера) не меняются: в них нет данных."""
    class PgError(Exception):
        diag = SimpleNamespace(sqlstate=sqlstate, message_primary=sqlstate and "duplicate key")

    pg = make_engine("postgresql+psycopg://nobody@localhost/none")  # подключения не происходит
    assert event.contains(pg, "handle_error", _strip_values)
    text_of = "duplicate key, DETAIL: Королёв"
    context = SimpleNamespace(original_exception=PgError(text_of), sqlalchemy_exception=Exception(f"(PgError) {text_of}"))
    _strip_values(context)
    assert str(context.sqlalchemy_exception) == shown
    _strip_values(SimpleNamespace(original_exception=PgError(text_of), sqlalchemy_exception=None))


def test_constraint_errors_do_not_show_the_row(client):
    """PostgreSQL дописывает к ошибке DETAIL со значениями строки, и hide_parameters их не прячет."""
    org = client.get("/api/auth/me").json()["organization_id"]
    table = Base.metadata.tables["users"]
    row = {"organization_id": org, "email": f"tayna-{uuid.uuid4().hex}@example.com", "name": "Королёв"}
    for bad in ({}, {"password_hash": None}):  # второй раз та же почта; пустой обязательный столбец
        with SessionLocal() as db:
            db.execute(table.insert().values(id=uuid.uuid4().hex, password_hash="", **row))
            with pytest.raises(IntegrityError) as failed:
                db.execute(table.insert().values({"id": uuid.uuid4().hex, "password_hash": "", **row, **bad}))
            shown = "".join(traceback.format_exception(failed.value))
        assert "Королёв" not in shown and "tayna-" not in shown
        assert "users" in str(failed.value)  # что именно сломалось, из журнала по-прежнему видно


@pytest.mark.parametrize("field", ["title", "description", "requirement"])
def test_null_character_is_a_bad_request_not_a_crash(client, field, caplog):
    """PostgreSQL не хранит нулевой символ. Нашёл ZAP: сервер отвечал 500 и писал в журнал весь запрос."""
    value = "тайна\x00"
    body = {"title": "Повар", "description": "", "requirements": [{"text": "Опыт", "kind": "must"}]}
    if field == "requirement":
        body["requirements"][0]["text"] = value
    else:
        body[field] = value
    r = client.post("/api/vacancies", json=body)
    with SessionLocal() as db:
        assert r.status_code == (422 if is_postgres(db) else 201), r.text
    assert "тайна" not in caplog.text
    assert client.get("/api/vacancies").status_code == 200
