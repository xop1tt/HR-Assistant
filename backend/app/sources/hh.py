"""hh.ru: вход работодателя (OAuth 2.0 + PKCE), поиск и просмотр резюме, открытие контактов.

Документация: https://api.hh.ru/openapi/redoc. Поиск и просмотр резюме доступны только
работодателю с платным доступом к базе резюме; приложение регистрируется на dev.hh.ru.
"""
import re
from contextlib import suppress
from urllib.parse import urlencode, urlparse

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
    user_agent,
)

TITLE = "hh.ru"
EXPERIENCE = {"noExperience", "between1And3", "between3And6", "moreThan6"}
ORDER = {"relevance", "publication_time", "salary_desc", "salary_asc"}
# Ошибки авторизации, после которых нужно войти заново (токен не обновить).
RELOGIN = {"token_revoked", "bad_authorization", "application_not_found", "bad-auth-type", "token-revoked",
           "client-id-deleted"}


# Идентификатор резюме hh.ru: латиница, цифры и дефис. Он подставляется в путь запроса к API,
# поэтому «../», «?», «#» и не-ASCII символы (str.isalnum() их пропускает) недопустимы.
RESUME_ID = re.compile(r"[A-Za-z0-9-]{1,128}")


def _api() -> str:
    return get_settings().hh_api_url.rstrip("/")


def _errors(resp: httpx.Response) -> list[str]:
    try:
        body = resp.json()
    except ValueError:
        return []
    out = [str(e.get("value") or e.get("type") or "") for e in body.get("errors", []) if isinstance(e, dict)]
    if body.get("oauth_error"):
        out.append(str(body["oauth_error"]))
    if body.get("error"):
        out.append(str(body.get("error_description") or body["error"]))
    return [x for x in out if x]


def _salary(sal) -> str:
    if not isinstance(sal, dict) or not sal.get("amount"):
        return ""
    cur = {"RUR": "₽", "RUB": "₽", "USD": "$", "EUR": "€"}.get(str(sal.get("currency") or ""), sal.get("currency") or "")
    return f"{int(sal['amount']):,} {cur}".replace(",", " ").strip()


def _name(obj: dict) -> str:
    return " ".join(str(obj.get(k) or "").strip() for k in ("last_name", "first_name", "middle_name")).strip()


def _period(item: dict) -> str:
    start, end = str(item.get("start") or "")[:7], str(item.get("end") or "")[:7]
    if not start:
        return ""
    return f"{start} — {end or 'по настоящее время'}"


def _id_name(items) -> list[str]:
    return [str(x.get("name")) for x in items or [] if isinstance(x, dict) and x.get("name")]


def _named(value) -> str:
    """Название из словаря вида {"id": …, "name": …}; всё остальное — пустая строка."""
    return str(value.get("name") or "") if isinstance(value, dict) else ""


def _experience(r: dict) -> list[str]:
    items = [e for e in r.get("experience") or [] if isinstance(e, dict)]
    out = ["\nОпыт работы:"] if items else []
    for e in items:
        head = " — ".join(x for x in (clean(e.get("position")), clean(e.get("company"))) if x)
        out.append(f"\n{_period(e)}  {head}".strip())
        if _named(e.get("industry")):
            out.append(f"Отрасль: {_named(e['industry'])}")
        if e.get("description"):
            out.append(clean(e["description"]))
    return out


def _education(r: dict) -> list[str]:
    raw = r.get("education")
    edu = raw if isinstance(raw, dict) else {}
    level = _named(edu.get("level"))
    rows = []
    for key in ("primary", "additional", "attestation", "elementary"):
        for e in edu.get(key) or []:
            if isinstance(e, dict):
                parts = [str(e.get("year") or ""), clean(e.get("name")), clean(e.get("organization")), clean(e.get("result"))]
                rows.append(", ".join(p for p in parts if p))
    if not level and not rows:
        return []
    return ["\nОбразование" + (f" ({level})" if level else "") + ":", *rows]


def _languages(r: dict) -> list[str]:
    langs = []
    for lang in r.get("language") or []:
        if _named(lang):
            level = _named(lang.get("level"))
            langs.append(_named(lang) + (f" — {level}" if level else ""))
    return ["\nЯзыки: " + "; ".join(langs)] if langs else []


def _terms(r: dict) -> list[str]:
    """Условия: роли, город, переезд, зарплата, занятость, общий опыт."""
    out = []
    if r.get("professional_roles"):
        out.append("Профессиональные роли: " + ", ".join(_id_name(r["professional_roles"])))
    if _named(r.get("area")):
        out.append(f"Город: {_named(r['area'])}")
    relocation = r.get("relocation")
    if isinstance(relocation, dict) and isinstance(relocation.get("type"), dict):
        out.append(f"Переезд: {_named(relocation['type'])}")
    if _salary(r.get("salary")):
        out.append(f"Желаемая зарплата: {_salary(r.get('salary'))}")
    forms = _id_name(r.get("employments") or r.get("employment_form")) + _id_name(r.get("schedules") or r.get("work_format"))
    if forms:
        out.append("Занятость и график: " + ", ".join(dict.fromkeys(forms)))
    total = r.get("total_experience")
    if isinstance(total, dict) and total.get("months"):
        out.append(f"Общий опыт: {months_text(total['months'])}")
    return out


def render(r: dict) -> str:
    """Текст резюме для анализа. Без контактов, ФИО, даты рождения, возраста, пола, фото и гражданства:
    они не нужны для оценки по требованиям вакансии (152-ФЗ, ст. 5 ч. 5; ст. 3 ТК РФ)."""
    out = [f"Желаемая должность: {clean(r.get('title'))}", *_terms(r), *_experience(r), *_education(r)]
    if r.get("skill_set"):
        out.append("\nНавыки: " + ", ".join(str(x) for x in r["skill_set"]))
    if r.get("skills"):
        out.append("\nО себе и навыки:\n" + clean(r["skills"]))
    out += _languages(r)
    certs = [clean(c.get("title")) for c in r.get("certificate") or [] if isinstance(c, dict) and c.get("title")]
    if certs:
        out.append("\nСертификаты: " + "; ".join(certs))
    return "\n".join(out).strip()


class HHConnector(Connector):
    kind = "hh"
    title = TITLE

    def _headers(self, token: str | None = None) -> dict:
        email = str(self.options.get("contact_email") or "").strip()
        if not email:
            raise SourceError("Укажите контактную почту приложения: hh.ru требует её в заголовке запросов", "config")
        h = {"HH-User-Agent": user_agent(email), "User-Agent": user_agent(email), "Accept": "application/json"}
        if token:
            h["Authorization"] = f"Bearer {token}"
        return h

    def _call(self, method: str, path_or_url: str, token: str | None = None, **kw) -> httpx.Response:
        url = path_or_url if path_or_url.startswith("http") else f"{_api()}{path_or_url}"
        try:
            with client() as http:
                resp = http.request(method, url, headers=self._headers(token), **kw)
        except httpx.HTTPError as exc:
            raise network_error(TITLE, exc) from exc
        if resp.status_code < 400:
            return resp
        errs = _errors(resp)
        if resp.status_code in (401, 403):
            if "token_expired" in errs or "token-expired" in errs:
                raise SourceError("Срок действия входа на hh.ru истёк", "expired")
            if set(errs) & RELOGIN or resp.status_code == 401:
                raise SourceError("Вход на hh.ru больше не действует: подключите учётную запись заново", "auth")
            raise SourceError("hh.ru отказал в доступе: у учётной записи нет нужного доступа (обычно платного доступа "
                              "к базе резюме)", "access")
        if resp.status_code == 404:
            raise SourceError("Резюме не найдено: его удалили или скрыли от работодателей", "not_found")
        if resp.status_code == 429:
            if "view_limit_exceeded" in errs:
                raise SourceError("Исчерпан дневной лимит просмотра резюме на hh.ru", "limit")
            raise SourceError("hh.ru просит делать запросы реже: попробуйте через минуту", "limit")
        if resp.status_code == 400:
            raise SourceError("hh.ru не принял запрос: " + ("; ".join(errs) or "проверьте параметры"), "error")
        raise SourceError(f"hh.ru временно недоступен (код {resp.status_code})", "network")

    # Вход
    def authorize_url(self, redirect_uri: str, state: str, code_challenge: str) -> str:
        q = {"response_type": "code", "client_id": self.client_id, "state": state, "redirect_uri": redirect_uri,
             "role": "employer", "force_role": "true", "code_challenge": code_challenge,
             "code_challenge_method": "S256"}
        return f"{get_settings().hh_oauth_url}?{urlencode(q)}"

    def _token(self, data: dict) -> Tokens:
        try:
            with client() as http:
                resp = http.post(f"{_api()}/token", data=data, headers=self._headers())
        except httpx.HTTPError as exc:
            raise network_error(TITLE, exc) from exc
        if resp.status_code >= 400:
            errs = _errors(resp)
            text = "; ".join(errs)
            if "bad redirect url" in text:
                raise SourceError("hh.ru не принял адрес возврата: он должен совпадать с указанным в настройках "
                                  "приложения на dev.hh.ru", "config")
            if "client" in text:
                raise SourceError("hh.ru не принял Client ID или Client Secret", "config")
            raise SourceError("hh.ru не выдал доступ: войдите заново" + (f" ({text})" if text else ""), "auth")
        body = resp.json()
        if not body.get("access_token"):
            raise SourceError("hh.ru не выдал доступ: в ответе нет токена", "auth")
        return Tokens(str(body["access_token"]), str(body.get("refresh_token") or ""),
                      int(body["expires_in"]) if body.get("expires_in") else None)

    def exchange_code(self, code: str, redirect_uri: str, code_verifier: str) -> Tokens:
        return self._token({"grant_type": "authorization_code", "client_id": self.client_id,
                            "client_secret": self.client_secret, "code": code, "redirect_uri": redirect_uri,
                            "code_verifier": code_verifier})

    def refresh(self, refresh_token: str) -> Tokens:
        return self._token({"grant_type": "refresh_token", "refresh_token": refresh_token})

    # Учётная запись
    def account(self, token: str) -> dict:
        me = self._call("GET", "/me", token).json()
        if not me.get("is_employer"):
            raise SourceError("Это учётная запись соискателя. Войдите на hh.ru как работодатель", "auth")
        emp = me.get("employer") if isinstance(me.get("employer"), dict) else {}
        return {"employer_id": str(emp.get("id") or ""), "employer": str(emp.get("name") or ""),
                "manager_id": str(emp.get("manager_id") or (me.get("manager") or {}).get("id") or ""),
                "manager": _name(me)}

    def access(self, token: str, account: dict) -> dict:
        emp, man = account.get("employer_id"), account.get("manager_id")
        if not emp or not man:
            return {}
        out: dict = {}
        try:
            lim = self._call("GET", f"/employers/{emp}/managers/{man}/limits/resume", token).json()
            left, total = lim.get("left"), lim.get("limit")
            if left is not None:
                out["limit"] = f"осталось просмотров резюме сегодня: {left}" + (f" из {total}" if total else "")
        except SourceError:
            pass
        return out

    # Поиск и просмотр
    def search(self, token: str, query: SearchQuery) -> SearchPage:
        params: list[tuple[str, str]] = [("text", query.text), ("page", str(max(0, query.page))),
                                         ("per_page", str(min(50, max(1, query.per_page))))]
        if query.area:
            params.append(("area", query.area))
        if query.experience in EXPERIENCE:
            params.append(("experience", query.experience))
        if query.salary_from or query.salary_to:
            params.append(("currency", "RUR"))
            if query.salary_from:
                params.append(("salary_from", str(query.salary_from)))
            if query.salary_to:
                params.append(("salary_to", str(query.salary_to)))
        if query.period_days:
            params.append(("period", str(query.period_days)))
        if query.order_by in ORDER:
            params.append(("order_by", query.order_by))
        body = self._call("GET", "/resumes", token, params=params).json()
        items = []
        for r in body.get("items") or []:
            if not isinstance(r, dict) or not r.get("id"):
                continue
            exp = [e for e in r.get("experience") or [] if isinstance(e, dict)]
            jobs = [" — ".join(x for x in (clean(e.get("position")), clean(e.get("company"))) if x) for e in exp[:2]]
            items.append(SearchItem(
                id=str(r["id"]), title=clean(r.get("title")) or tr("Без названия"), url=str(r.get("alternate_url") or ""),
                area=str((r.get("area") or {}).get("name") or "") if isinstance(r.get("area"), dict) else "",
                salary=_salary(r.get("salary")),
                experience_months=(r.get("total_experience") or {}).get("months") if isinstance(r.get("total_experience"), dict) else None,
                recent_jobs=[j for j in jobs if j], updated_at=str(r.get("updated_at") or ""),
            ))
        return SearchPage(items=items, found=int(body.get("found") or 0), page=int(body.get("page") or 0),
                          pages=int(body.get("pages") or 0))

    def _resume_json(self, token: str, resume_id: str) -> dict:
        if not RESUME_ID.fullmatch(resume_id):
            raise SourceError("Неверный идентификатор резюме", "not_found")
        return self._call("GET", f"/resumes/{resume_id}", token).json()

    def resume(self, token: str, resume_id: str) -> ResumeDoc:
        from datetime import datetime

        r = self._resume_json(token, resume_id)
        updated = None
        with suppress(ValueError):
            updated = datetime.fromisoformat(str(r.get("updated_at") or ""))
        text = f"Резюме с hh.ru\n\n{render(r)}"
        return ResumeDoc(id=str(r.get("id") or resume_id), text=text, name=_name(r),
                         url=str(r.get("alternate_url") or ""), updated_at=updated)

    def contacts(self, token: str, resume_id: str) -> list[Contact]:
        r = self._resume_json(token, resume_id)
        url = (((r.get("actions") or {}).get("get_with_contact") or {}).get("url")) if isinstance(r.get("actions"), dict) else None
        if r.get("contact"):
            full = r
        elif url:
            # Ссылку даёт сам hh.ru; ходим по ней, только если она ведёт на тот же API.
            target, api = urlparse(url), urlparse(_api())
            if target.netloc != api.netloc or target.scheme != api.scheme:
                raise SourceError("hh.ru вернул неожиданную ссылку на контакты", "error")
            full = self._call("GET", url, token).json()
        else:
            raise SourceError("Контакты этого резюме недоступны вашей учётной записи hh.ru", "access")
        out = []
        for ct in full.get("contact") or []:
            if not isinstance(ct, dict):
                continue
            raw_type = ct.get("type")
            typ = raw_type if isinstance(raw_type, dict) else {}
            val = ct.get("value")
            if isinstance(val, dict):
                val = val.get("formatted") or " ".join(str(val.get(k) or "") for k in ("country", "city", "number"))
            if not val:
                continue
            tid = str(typ.get("id") or "")
            kind = "email" if tid == "email" else "phone" if tid in ("cell", "home", "work") else "other"
            out.append(Contact(kind=kind, label=str(typ.get("name") or tid), value=str(val).strip()))
        if not out:
            raise SourceError("Соискатель скрыл контакты в этом резюме", "access")
        return out
