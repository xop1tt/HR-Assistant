"""Проверки от лица злоумышленника: сотрудник или гость пробует сломать сервер или дотянуться
до чужих данных. Дополняют регрессии аудита (test_security_audit.py) и изоляцию в test_api/test_auth."""
import uuid

import pytest

from app.config import get_settings
from tests.conftest import PASSWORD


def _recruiter(client, new_client):
    """Рекрутер (не админ) в организации администратора client, уже сменивший временный пароль."""
    email = f"rec-{uuid.uuid4().hex[:8]}@hra.dev"
    temp = f"Tmp-{uuid.uuid4().hex[:10]}"
    assert client.post("/api/users", json={"email": email, "temporary_password": temp, "role": "recruiter"}).status_code == 201
    rec = new_client(register=False)
    assert rec.post("/api/auth/login", json={"email": email, "password": temp}).status_code == 200
    assert rec.post("/api/auth/password", json={"current_password": temp, "new_password": PASSWORD}).status_code == 204
    return rec


# ---------- Загрузка: длинные поля от загружающего не должны ронять вставку (500) ----------

def test_long_name_and_content_type_do_not_500(client):
    """Имя из метки «ФИО:» и content_type присылает загружающий. Слишком длинное значение не должно
    давать 500 (ошибку БД в журнале с персональными данными): поля обрезаются по схеме таблицы."""
    v = client.post("/api/vacancies", json={"title": "Dev", "requirements": [{"text": "Python"}]}).json()
    text = "ФИО: " + "Иванов " * 80 + "\nОпыт: Python 5 лет, проект"
    r = client.post(f"/api/vacancies/{v['id']}/candidates",
                    files=[("files", ("cv.txt", text.encode(), "text/plain; charset=" + "x" * 300))])
    assert r.status_code == 201, r.text
    assert len(r.json()["candidates"]) == 1
    cand = r.json()["candidates"][0]
    assert len(cand["display_name"]) <= 255
    # Кандидат реально сохранён и открывается, а не повис в ошибке.
    assert client.get(f"/api/candidates/{cand['id']}").status_code == 200


# ---------- Не-ASCII токен в сравнении не должен давать 500 (TypeError в hmac.compare_digest) ----------
# Клиент прокси/браузера может прислать не-ASCII заголовок или адрес; тестовый клиент сам кодирует
# заголовки в ASCII, поэтому проверяем обработчики напрямую, как их вызовет сервер по такому запросу.

def test_metrics_non_ascii_authorization_is_401(app, monkeypatch):
    from fastapi import HTTPException

    from app.api.monitoring import prometheus
    from app.db import open_session

    monkeypatch.setattr(get_settings(), "metrics_token", "metrics-token-123")
    with open_session() as db:
        with pytest.raises(HTTPException) as exc:
            prometheus(db, "Bearer \xff\xfe")  # не 500: раньше бросало TypeError
        assert exc.value.status_code == 401
        # Верный токен проходит (обработчик отдаёт текст метрик, а не ошибку).
        assert "hra_up 1" in prometheus(db, "Bearer metrics-token-123").body.decode()


def test_local_login_non_ascii_token_is_404(app, monkeypatch):
    from fastapi import HTTPException

    from app.api.auth import local_login
    from app.db import open_session

    monkeypatch.setattr(get_settings(), "local_mode", True)
    monkeypatch.setattr(get_settings(), "local_token", "real-token")
    with open_session() as db:
        with pytest.raises(HTTPException) as exc:
            local_login("\xff\xfe", db)  # не 500: раньше бросало TypeError в compare_digest
        assert exc.value.status_code == 404


# ---------- Чужая организация: смена id в адресе не открывает чужие объекты ----------

def test_cross_org_object_ids_are_not_reachable(client, new_client):
    """У злоумышленника свой вход. Подставляя id объектов чужой организации, он получает только 404
    (RLS + фильтр по organization_id в каждом запросе), а не чужих кандидатов, файлы, отчёты и настройки ИИ."""
    v = client.post("/api/vacancies", json={"title": "Секрет", "requirements": [{"text": "Python"}]}).json()
    up = client.post(f"/api/vacancies/{v['id']}/candidates",
                     files=[("files", ("cv.txt", "Иванов\nОпыт Python в проекте".encode(), "text/plain"))]).json()
    cid = up["candidates"][0]["id"]
    prov = client.post("/api/ai/providers", json={"name": "P", "base_url": "https://api.example.com/v1"}).json()

    evil = new_client(org="Злоумышленник")
    gets = [
        f"/api/vacancies/{v['id']}", f"/api/vacancies/{v['id']}/candidates", f"/api/vacancies/{v['id']}/matrix",
        f"/api/vacancies/{v['id']}/matrix.xlsx", f"/api/vacancies/{v['id']}/summary",
        f"/api/candidates/{cid}", f"/api/candidates/{cid}/file", f"/api/candidates/{cid}/export",
        f"/api/candidates/{cid}/analyses", f"/api/candidates/{cid}/history", f"/api/candidates/{cid}/chat",
    ]
    for path in gets:
        assert evil.get(path).status_code == 404, f"GET {path} -> {evil.get(path).status_code}"
    # Изменяющие запросы к чужим объектам — тоже 404, ничего не меняют.
    assert evil.put(f"/api/candidates/{cid}/decision", json={"decision": "invite"}).status_code == 404
    assert evil.delete(f"/api/candidates/{cid}").status_code == 404
    assert evil.delete(f"/api/vacancies/{v['id']}").status_code == 404
    assert evil.put(f"/api/ai/providers/{prov['id']}",
                    json={"name": "x", "base_url": "https://api.example.com/v1"}).status_code == 404
    # Чужой ключ ИИ не виден и не утёк.
    assert all(p["id"] != prov["id"] for p in evil.get("/api/ai/settings").json()["providers"])
    # Данные владельца на месте: 404 у чужого — это отказ, а не удаление.
    assert client.get(f"/api/candidates/{cid}").status_code == 200


# ---------- Рекрутер не может делать то, что только для владельца ----------

def test_recruiter_cannot_reach_owner_only_endpoints(client, new_client):
    rec = _recruiter(client, new_client)
    forbidden = [
        ("get", "/api/users"), ("post", "/api/users"), ("get", "/api/users/invites"),
        ("post", "/api/users/invites"), ("get", "/api/audit"), ("get", "/api/audit/export"),
        ("get", "/api/organization/security"), ("patch", "/api/organization"),
        ("get", "/api/ai/settings"), ("get", "/api/ai/usage"), ("get", "/api/admin/system"),
        ("get", "/api/sources"), ("post", "/api/admin/import"), ("get", "/api/reports/ai-usage"),
    ]
    for method, path in forbidden:
        r = rec.request(method.upper(), path, json={} if method != "get" else None)
        assert r.status_code == 403, f"{method} {path} -> {r.status_code}"
    # Выгрузка данных кандидата — тоже только владельцу.
    v = client.post("/api/vacancies", json={"title": "V", "requirements": [{"text": "Python"}]}).json()
    cid = client.post(f"/api/vacancies/{v['id']}/candidates",
                      files=[("files", ("cv.txt", "Python проект".encode(), "text/plain"))]).json()["candidates"][0]["id"]
    assert rec.get(f"/api/candidates/{cid}/export").status_code == 403
