"""Тестовые двойники API hh.ru и SuperJob: отвечают по формату документации, данные вымышленные.

Используются в тестах через httpx.MockTransport.
"""
import json
from urllib.parse import parse_qs

import httpx

HH_RESUMES = {
    "a1b2c3": {
        "id": "a1b2c3", "title": "Senior Python-разработчик", "alternate_url": "https://hh.ru/resume/a1b2c3",
        "first_name": "Игорь", "last_name": "Тестов", "middle_name": None, "age": 33, "birth_date": "1993-01-01",
        "gender": {"id": "male", "name": "Мужской"}, "area": {"id": "1", "name": "Москва"},
        "salary": {"amount": 350000, "currency": "RUR"}, "total_experience": {"months": 86},
        "updated_at": "2026-12-10T10:00:00+0300", "created_at": "2020-01-01T10:00:00+0300",
        "professional_roles": [{"id": "96", "name": "Программист, разработчик"}],
        "employments": [{"id": "full", "name": "Полная занятость"}], "schedules": [{"id": "remote", "name": "Удаленная работа"}],
        "experience": [
            {"company": "ООО «Альфа-Софт»", "position": "Ведущий Python-разработчик", "start": "2021-03-01", "end": None,
             "description": "<p>Разрабатывал API на FastAPI, PostgreSQL: оптимизация запросов и индексы.</p><p>Docker, CI.</p>"
                            "<p>Наставник трёх разработчиков.</p>"},
            {"company": "АО «Пример»", "position": "Python-разработчик", "start": "2019-01-01", "end": "2021-02-01",
             "description": "Django, Celery, PostgreSQL."},
        ],
        "education": {"level": {"id": "higher", "name": "Высшее"},
                      "primary": [{"name": "Северный технический университет", "organization": "Факультет ИТ",
                                   "result": "Прикладная информатика", "year": 2015}]},
        "skill_set": ["Python", "FastAPI", "PostgreSQL", "Docker"],
        "skills": "Пишу понятный код и тесты.",
        "language": [{"id": "eng", "name": "Английский", "level": {"id": "b2", "name": "B2 — Средне-продвинутый"}}],
        "certificate": [], "citizenship": [{"id": "113", "name": "Россия"}],
        "contact": [], "can_view_full_info": False,
        "actions": {"get_with_contact": {"url": "https://api.hh.ru/resumes/a1b2c3?with_contact=true"}},
    },
    "d4e5f6": {
        "id": "d4e5f6", "title": "Junior Python developer", "alternate_url": "https://hh.ru/resume/d4e5f6",
        "first_name": "Мария", "last_name": "Примерова", "area": {"id": "2", "name": "Санкт-Петербург"},
        "salary": None, "total_experience": {"months": 10}, "updated_at": "2026-12-01T10:00:00+0300",
        "experience": [{"company": "Стартап", "position": "Стажёр", "start": "2026-01-01", "end": None,
                        "description": "Писала скрипты на Python."}],
        "education": {"level": {"id": "bachelor", "name": "Бакалавр"}, "primary": []},
        "skill_set": ["Python", "Git"], "contact": [],
        "actions": {"get_with_contact": {"url": "https://api.hh.ru/resumes/d4e5f6?with_contact=true"}},
    },
}
HH_CONTACTS = {"a1b2c3": [{"type": {"id": "cell", "name": "Мобильный телефон"},
                           "value": {"formatted": "+7 900 000-00-01"}, "preferred": True},
                          {"type": {"id": "email", "name": "Эл. почта"}, "value": "igor.test@example.com"}],
               "d4e5f6": [{"type": {"id": "email", "name": "Эл. почта"}, "value": "maria.test@example.com"}]}

SJ_RESUMES = {
    "1001": {
        "id": 1001, "profession": "Python-разработчик", "link": "https://www.superjob.ru/resume/python-1001.html",
        "firstname": "Пётр", "lastname": "Демонстров", "age": 29, "payment": 250000, "currency": "rub",
        "town": {"id": 4, "title": "Москва"}, "date_last_modified": 1765400000,
        "work_history": [{"name": "ООО «Демо»", "profession": "Backend-разработчик", "monthbeg": 2, "yearbeg": 2020,
                          "monthend": None, "yearend": None,
                          "work": "FastAPI, PostgreSQL, оптимизация запросов, Docker."}],
        "base_education_history": [{"institute": {"title": "Демонстрационный университет"}, "yearend": 2019,
                                    "faculty": "Информатика"}],
        "education": {"id": 2, "title": "Высшее"},
        "languages": [{"language": {"title": "Английский"}, "level": {"title": "Разговорный"}}],
        "catalogues": [{"title": "IT, Интернет, связь, телеком"}],
    },
}
SJ_CONTACTS = {"1001": {"phone1": "+7 900 000-00-02", "email": "petr.demo@example.com"}}

TOKENS = {"hh": "hh-access-1", "superjob": "sj-access-1"}


def _json(status: int, body) -> httpx.Response:
    return httpx.Response(status, content=json.dumps(body, ensure_ascii=False).encode(),
                          headers={"Content-Type": "application/json"})


class FakeAPI:
    """Состояние двойника: выданные токены, счётчики вызовов, включаемые сбои."""

    def __init__(self):
        self.hh_access = "hh-access-1"
        self.hh_refresh = "hh-refresh-1"
        self.hh_expired = False
        self.hh_employer = True
        self.hh_paid = True
        self.calls: list[str] = []
        self.contacts_opened: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        host, path = request.url.host, request.url.path
        self.calls.append(f"{request.method} {host}{path}")
        if "superjob" in host:
            return self._sj(request, path)
        return self._hh(request, path)

    # hh.ru
    def _hh(self, request: httpx.Request, path: str) -> httpx.Response:
        if not request.headers.get("HH-User-Agent"):
            return _json(400, {"errors": [{"type": "bad_user_agent", "value": "blacklisted"}]})
        if path == "/token":
            return self._hh_token(request)
        auth = request.headers.get("Authorization", "")
        if auth != f"Bearer {self.hh_access}":
            return _json(403, {"errors": [{"type": "oauth", "value": "bad_authorization"}], "oauth_error": "bad-auth-type"})
        if self.hh_expired:
            return _json(403, {"errors": [{"type": "oauth", "value": "token_expired"}], "oauth_error": "token-expired"})
        return self._hh_data(request, path)

    def _hh_token(self, request: httpx.Request) -> httpx.Response:
        form = parse_qs(request.content.decode())
        grant = (form.get("grant_type") or [""])[0]
        if grant == "authorization_code":
            if (form.get("code") or [""])[0] != "good-code":
                return _json(400, {"error": "invalid_grant", "error_description": "code not found"})
            if not (form.get("code_verifier") or [""])[0]:
                return _json(400, {"error": "invalid_request", "error_description": "code_verifier required"})
            return _json(200, {"access_token": self.hh_access, "refresh_token": self.hh_refresh,
                               "expires_in": 1209600, "token_type": "bearer"})
        if grant == "refresh_token":
            if (form.get("refresh_token") or [""])[0] != self.hh_refresh:
                return _json(400, {"error": "invalid_grant", "error_description": "token not found"})
            self.hh_access, self.hh_refresh, self.hh_expired = self.hh_access + "x", self.hh_refresh + "x", False
            return _json(200, {"access_token": self.hh_access, "refresh_token": self.hh_refresh,
                               "expires_in": 1209600, "token_type": "bearer"})
        return _json(400, {"error": "unsupported_grant_type"})

    def _hh_data(self, request: httpx.Request, path: str) -> httpx.Response:
        if path == "/me":
            return _json(200, {"auth_type": "employer", "is_employer": self.hh_employer, "is_applicant": not self.hh_employer,
                               "is_admin": False, "is_application": False, "is_employer_integration": False,
                               "first_name": "Анна", "last_name": "Кадрова",
                               "employer": {"id": "777", "name": "ООО «Демо-компания»", "manager_id": "555"}})
        if path == "/employers/777/managers/555/limits/resume":
            return _json(200, {"left": 48, "limit": 50, "spend": 2})
        if path == "/resumes":
            if not self.hh_paid:
                return _json(403, {"errors": [{"type": "forbidden"}]})
            q = parse_qs(str(request.url.query, "utf-8") if isinstance(request.url.query, bytes) else request.url.query)
            text = (q.get("text") or [""])[0].lower()
            items = [dict(r, contact=None) for r in HH_RESUMES.values() if "python" in text or text in r["title"].lower()]
            return _json(200, {"found": len(items), "pages": 1, "page": 0, "per_page": 20, "items": items,
                               "hidden_on_page": 0, "request_id": "x"})
        if path.startswith("/resumes/"):
            rid = path.split("/")[2]
            if rid not in HH_RESUMES:
                return _json(404, {"errors": [{"type": "not_found"}]})
            body = dict(HH_RESUMES[rid])
            if request.url.params.get("with_contact") == "true":
                self.contacts_opened.append(rid)
                body["contact"] = HH_CONTACTS[rid]
            return _json(200, body)
        return _json(404, {"errors": [{"type": "not_found"}]})

    # SuperJob
    def _sj(self, request: httpx.Request, path: str) -> httpx.Response:
        if request.headers.get("X-Api-App-Id") != "sj-secret":
            return _json(403, {"error": {"code": 403, "message": "Invalid app id"}})
        if path == "/2.0/oauth2/access_token/":
            if request.url.params.get("code") != "sj-code":
                return _json(400, {"error": {"code": 400, "message": "Invalid code"}})
            return _json(200, {"access_token": TOKENS["superjob"], "refresh_token": "sj-refresh-1",
                               "ttl": 9999999999, "expires_in": 604800, "token_type": "bearer"})
        if request.headers.get("Authorization") != f"Bearer {TOKENS['superjob']}":
            return _json(401, {"error": {"code": 401, "message": "Unauthorized"}})
        if path == "/2.0/user/current/":
            return _json(200, {"id": 42, "name": "Ольга Кадровик", "hr": True, "id_client": 900,
                               "client_name": "ООО «Демо-компания»", "tariffs": [{"resume_count": 30}]})
        if path == "/2.0/resumes/":
            objs = [dict(r) for r in SJ_RESUMES.values()]
            return _json(200, {"objects": objs, "total": len(objs), "more": False})
        if path.startswith("/2.0/resumes/"):
            rid = path.split("/")[3]
            return _json(200, SJ_RESUMES[rid]) if rid in SJ_RESUMES else _json(404, {"error": {"code": 404, "message": "Not found"}})
        if path.startswith("/2.0/hr/resumes/") and path.endswith("/open/"):
            rid = path.split("/")[4]
            self.contacts_opened.append(rid)
            return _json(200, {"status": "ok", "resume": {**SJ_RESUMES[rid], **SJ_CONTACTS[rid]}})
        return _json(404, {"error": {"code": 404, "message": "Not found"}})
