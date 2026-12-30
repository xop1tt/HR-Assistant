"""SuperJob: вход работодателя (OAuth 2.0), поиск и просмотр резюме, открытие контактов.

Документация: https://api.superjob.ru. Доступ к API работодателя на SuperJob платный;
приложение регистрируется на api.superjob.ru, секретный ключ передаётся в X-Api-App-Id.
"""
from datetime import UTC, datetime
from urllib.parse import urlencode

import httpx

from ..config import get_settings
from ..i18n import tr
from .base import (
    Connector,
    Contact,
    ResumeDoc,
    SearchItem,
    SearchPage,
    SearchQuery,
    SourceError,
    Tokens,
    clean,
    client,
    months_text,
    network_error,
)

TITLE = "SuperJob"
# Опыт в годах для experience_from / experience_to.
EXPERIENCE = {"noExperience": (None, 0), "between1And3": (1, 3), "between3And6": (3, 6), "moreThan6": (6, None)}
ORDER = {"relevance": ("rank", "desc"), "publication_time": ("date", "desc"),
         "salary_desc": ("payment", "desc"), "salary_asc": ("payment", "asc")}
# SuperJob ищет за 1, 3, 7 дней или за всё время.
PERIODS = (1, 3, 7)


def _api() -> str:
    return get_settings().superjob_api_url.rstrip("/")


def _error(resp: httpx.Response) -> str:
    try:
        err = resp.json().get("error")
    except (ValueError, AttributeError):
        return ""
    if isinstance(err, dict):
        return str(err.get("message") or err.get("code") or "")
    return str(err or "")


def _title(obj) -> str:
    return clean(obj.get("title")) if isinstance(obj, dict) else clean(obj)


def _salary(r: dict) -> str:
    pay = r.get("payment")
    if not pay:
        return ""
    cur = {"rub": "₽", "usd": "$", "eur": "€"}.get(str(r.get("currency") or "rub").lower(), r.get("currency") or "")
    try:
        return f"{int(pay):,} {cur}".replace(",", " ").strip()
    except (TypeError, ValueError):
        return ""


def _name(r: dict) -> str:
    return " ".join(str(r.get(k) or "").strip() for k in ("lastname", "firstname", "middlename")).strip()


def _period(w: dict) -> str:
    def ym(m, y):
        return f"{int(y):04d}-{int(m):02d}" if y and m else (str(y) if y else "")
    start, end = ym(w.get("monthbeg"), w.get("yearbeg")), ym(w.get("monthend"), w.get("yearend"))
    return f"{start} — {end or 'по настоящее время'}" if start else ""


def _months(r: dict) -> int | None:
    total = 0
    now = datetime.now(UTC)
    for w in r.get("work_history") or []:
        if not isinstance(w, dict) or not w.get("yearbeg"):
            continue
        try:
            y1, m1 = int(w["yearbeg"]), int(w.get("monthbeg") or 1)
            y2, m2 = int(w.get("yearend") or now.year), int(w.get("monthend") or now.month)
        except (TypeError, ValueError):
            continue
        total += max(0, (y2 - y1) * 12 + (m2 - m1))
    return total or None


def _terms(r: dict) -> list[str]:
    """Условия: город, зарплата, занятость, общий опыт, отрасли."""
    out = []
    if r.get("town"):
        out.append(f"Город: {_title(r['town'])}")
    if _salary(r):
        out.append(f"Желаемая зарплата: {_salary(r)}")
    forms = [_title(r.get(k)) for k in ("type_of_work", "place_of_work") if r.get(k)]
    if forms:
        out.append("Занятость и график: " + ", ".join(x for x in forms if x))
    if r.get("experience_text"):
        out.append(f"Общий опыт: {clean(r['experience_text'])}")
    elif _months(r):
        out.append(f"Общий опыт: {months_text(_months(r))}")
    if r.get("catalogues"):
        out.append("Отрасли: " + ", ".join(_title(c) for c in r["catalogues"] if isinstance(c, dict)))
    return out


def _experience(r: dict) -> list[str]:
    work = [w for w in r.get("work_history") or [] if isinstance(w, dict)]
    out = ["\nОпыт работы:"] if work else []
    for w in work:
        head = " — ".join(x for x in (clean(w.get("profession")), clean(w.get("name"))) if x)
        out.append(f"\n{_period(w)}  {head}".strip())
        if w.get("work"):
            out.append(clean(w["work"]))
    return out


def _education(r: dict) -> list[str]:
    rows = []
    for key in ("base_education_history", "education_history"):
        for e in r.get(key) or []:
            if isinstance(e, dict):
                parts = [str(e.get("yearend") or ""), _title(e.get("institute")), clean(e.get("faculty")),
                         clean(e.get("profession") or e.get("name"))]
                rows.append(", ".join(p for p in parts if p))
    level = _title(r.get("education")) if r.get("education") else ""
    if not rows and not level:
        return []
    return ["\nОбразование" + (f" ({level})" if level else "") + ":", *rows]


def _languages(r: dict) -> list[str]:
    langs = []
    for lang in r.get("languages") or []:
        name = _title(lang.get("language")) if isinstance(lang, dict) else ""
        if name:
            level = _title(lang.get("level"))
            langs.append(name + (f" — {level}" if level else ""))
    return ["\nЯзыки: " + "; ".join(langs)] if langs else []


def render(r: dict) -> str:
    """Текст резюме для анализа. Без контактов, ФИО, даты рождения, возраста, пола, фото и гражданства."""
    out = [f"Желаемая должность: {clean(r.get('profession'))}", *_terms(r), *_experience(r), *_education(r), *_languages(r)]
    for key, head in (("achievements", "Достижения"), ("additional_info", "О себе")):
        if r.get(key):
            out.append(f"\n{head}:\n{clean(r[key])}")
    return "\n".join(out).strip()


class SuperJobConnector(Connector):
    kind = "superjob"
    title = TITLE

    def _headers(self, token: str | None = None) -> dict:
        h = {"X-Api-App-Id": self.client_secret, "Accept": "application/json"}
        if token:
            h["Authorization"] = f"Bearer {token}"
        return h

    def _call(self, method: str, path: str, token: str | None = None, **kw) -> httpx.Response:
        try:
            with client() as http:
                resp = http.request(method, f"{_api()}{path}", headers=self._headers(token), **kw)
        except httpx.HTTPError as exc:
            raise network_error(TITLE, exc) from exc
        if resp.status_code < 400:
            return resp
        msg = _error(resp)
        if resp.status_code == 410 or "expired" in msg.lower():
            raise SourceError("Срок действия входа на SuperJob истёк", "expired")
        if resp.status_code == 401:
            raise SourceError("Вход на SuperJob больше не действует: подключите учётную запись заново", "auth")
        if resp.status_code == 403:
            raise SourceError("SuperJob отказал в доступе: у учётной записи нет нужного тарифа или прав"
                              + (f" ({msg})" if msg else ""), "access")
        if resp.status_code == 404:
            raise SourceError("Резюме не найдено: его удалили или скрыли от работодателей", "not_found")
        if resp.status_code in (429, 503):
            raise SourceError("SuperJob просит делать запросы реже: попробуйте через минуту", "limit")
        if resp.status_code == 400:
            raise SourceError("SuperJob не принял запрос" + (f": {msg}" if msg else ""), "error")
        raise SourceError(f"SuperJob временно недоступен (код {resp.status_code})", "network")

    # Вход
    def authorize_url(self, redirect_uri: str, state: str, code_challenge: str) -> str:  # noqa: ARG002
        q = {"client_id": self.client_id, "redirect_uri": redirect_uri, "state": state}
        return f"{get_settings().superjob_oauth_url}?{urlencode(q)}"

    def _token(self, path: str, params: dict) -> Tokens:
        try:
            with client() as http:
                resp = http.get(f"{_api()}{path}", params=params, headers=self._headers())
        except httpx.HTTPError as exc:
            raise network_error(TITLE, exc) from exc
        if resp.status_code >= 400:
            msg = _error(resp)
            if "redirect" in msg.lower():
                raise SourceError("SuperJob не принял адрес возврата: он должен совпадать с указанным в настройках "
                                  "приложения на api.superjob.ru", "config")
            raise SourceError("SuperJob не выдал доступ: войдите заново" + (f" ({msg})" if msg else ""), "auth")
        body = resp.json()
        if not body.get("access_token"):
            raise SourceError("SuperJob не выдал доступ: в ответе нет токена", "auth")
        exp = body.get("expires_in") or body.get("ttl")
        if body.get("ttl") and not body.get("expires_in"):
            # ttl — момент окончания (unix time), expires_in — длительность в секундах.
            exp = int(body["ttl"]) - int(datetime.now(UTC).timestamp())
        return Tokens(str(body["access_token"]), str(body.get("refresh_token") or ""), int(exp) if exp else None)

    def exchange_code(self, code: str, redirect_uri: str, code_verifier: str) -> Tokens:  # noqa: ARG002
        return self._token("/2.0/oauth2/access_token/", {"code": code, "redirect_uri": redirect_uri,
                                                         "client_id": self.client_id, "client_secret": self.client_secret})

    def refresh(self, refresh_token: str) -> Tokens:
        return self._token("/2.0/oauth2/refresh_token/", {"refresh_token": refresh_token, "client_id": self.client_id,
                                                          "client_secret": self.client_secret})

    # Учётная запись
    def account(self, token: str) -> dict:
        me = self._call("GET", "/2.0/user/current/", token).json()
        if not me.get("hr"):
            raise SourceError("Это учётная запись соискателя. Войдите на SuperJob как работодатель", "auth")
        return {"employer_id": str(me.get("id_client") or ""), "employer": str(me.get("client_name") or ""),
                "manager_id": str(me.get("id") or ""), "manager": str(me.get("name") or "")}

    def access(self, token: str, account: dict) -> dict:  # noqa: ARG002
        try:
            me = self._call("GET", "/2.0/user/current/", token).json()
        except SourceError:
            return {}
        tariffs = [t for t in me.get("tariffs") or [] if isinstance(t, dict)]
        left = [int(t["resume_count"]) for t in tariffs if t.get("resume_count") is not None]
        return {"limit": f"осталось открытий резюме по тарифу: {sum(left)}"} if left else {}

    # Поиск и просмотр
    def search(self, token: str, query: SearchQuery) -> SearchPage:
        count = min(100, max(1, query.per_page))
        params: dict = {"keyword": query.text, "page": max(0, query.page), "count": count}
        if query.area:
            params["town"] = query.area
        if query.experience in EXPERIENCE:
            lo, hi = EXPERIENCE[query.experience]
            if lo is not None:
                params["experience_from"] = lo
            if hi is not None:
                params["experience_to"] = hi
        if query.salary_from:
            params["payment_from"] = query.salary_from
        if query.salary_to:
            params["payment_to"] = query.salary_to
        if query.period_days:
            params["period"] = next((p for p in PERIODS if query.period_days <= p), 0)
        field, direction = ORDER.get(query.order_by, ORDER["relevance"])
        params["order_field"], params["order_direction"] = field, direction
        body = self._call("GET", "/2.0/resumes/", token, params=params).json()
        items = []
        for r in body.get("objects") or []:
            if not isinstance(r, dict) or not r.get("id"):
                continue
            work = [w for w in r.get("work_history") or [] if isinstance(w, dict)]
            jobs = [" — ".join(x for x in (clean(w.get("profession")), clean(w.get("name"))) if x) for w in work[:2]]
            updated = r.get("date_last_modified") or r.get("date_published")
            try:
                updated = datetime.fromtimestamp(int(updated), UTC).isoformat() if updated else ""
            except (TypeError, ValueError):
                updated = ""
            items.append(SearchItem(id=str(r["id"]), title=clean(r.get("profession")) or tr("Без названия"),
                                    url=str(r.get("link") or ""), area=_title(r.get("town")), salary=_salary(r),
                                    experience_months=_months(r), recent_jobs=[j for j in jobs if j],
                                    updated_at=updated))
        total = int(body.get("total") or 0)
        pages = (min(total, 500) + count - 1) // count
        return SearchPage(items=items, found=total, page=max(0, query.page), pages=pages)

    def _resume_json(self, token: str, resume_id: str) -> dict:
        if not (resume_id.isascii() and resume_id.isdigit() and len(resume_id) <= 32):
            raise SourceError("Неверный идентификатор резюме", "not_found")
        return self._call("GET", f"/2.0/resumes/{resume_id}/", token).json()

    def resume(self, token: str, resume_id: str) -> ResumeDoc:
        r = self._resume_json(token, resume_id)
        updated = None
        try:
            if r.get("date_last_modified"):
                updated = datetime.fromtimestamp(int(r["date_last_modified"]), UTC)
        except (TypeError, ValueError):
            pass
        return ResumeDoc(id=str(r.get("id") or resume_id), text=f"Резюме с SuperJob\n\n{render(r)}", name=_name(r),
                         url=str(r.get("link") or ""), updated_at=updated)

    def contacts(self, token: str, resume_id: str) -> list[Contact]:
        if not (resume_id.isascii() and resume_id.isdigit() and len(resume_id) <= 32):
            raise SourceError("Неверный идентификатор резюме", "not_found")
        # Открытие в пределах тарифа. Отдельную покупку резюме за деньги программа не делает.
        body = self._call("GET", f"/2.0/hr/resumes/{resume_id}/open/", token).json()
        if isinstance(body, dict) and body.get("error"):
            raise SourceError("SuperJob не открыл контакты: " + str(body["error"]), "access")
        r = body.get("resume") if isinstance(body, dict) and isinstance(body.get("resume"), dict) else body
        out = []
        for key, kind, label in (("phone1", "phone", "Телефон"), ("phone2", "phone", "Телефон"),
                                 ("email", "email", "Эл. почта"), ("skype", "other", "Skype")):
            if r and r.get(key):
                out.append(Contact(kind=kind, label=tr(label), value=str(r[key]).strip()))
        if not out:
            raise SourceError("Контакты этого резюме недоступны: проверьте тариф SuperJob", "access")
        return out
