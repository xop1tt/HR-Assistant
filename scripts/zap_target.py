#!/usr/bin/env python3
"""Подготовить тестовый стенд к проверке OWASP ZAP (workflow Stand, docs/QA.md) и убедиться, что она состоялась.

    python3 scripts/zap_target.py prepare http://localhost:8080 openapi.json папка   # до ZAP
    python3 scripts/zap_target.py verify http://localhost:8080 папка ui.json api-report.json   # после ZAP: её отчёты

prepare регистрирует организацию с вымышленным кандидатом и пишет в папку: api.json — описание API, где вместо
выдуманных номеров стоят настоящие (иначе ZAP получал бы одни 404), и zap.conf — вход этого владельца.
verify завершается ошибкой на любой находке, кроме разобранных в ACCEPTED, и проверяет, что сеанс дожил до конца:
проверка без входа увидела бы только ответы 401 и ничего бы не нашла.
Атаки портят данные: стенд после них выбрасывается.
"""
import json
import sys
import uuid
from pathlib import Path

from smoke_test import FIXTURE, Client, check, multipart

# Эти операции завершили бы сеанс или удалили то, что проверяется дальше. Их права проверяет backend/tests/test_isolation_matrix.py.
SKIP = {
    ("post", "/api/auth/logout"), ("post", "/api/auth/logout-all"),
    ("delete", "/api/vacancies/{vacancy_id}"), ("delete", "/api/candidates/{candidate_id}"),
}

# Находки, которые разобраны и ошибкой не считаются. Сверяется имя целиком: у настоящего хранимого XSS тот же
# номер правила, что у «слабости в JSON», но имя другое.
ACCEPTED = {
    "CSP: style-src unsafe-inline": "React ставит размеры и цвета через атрибут style; скрипты в CSP так не разрешены",
    "Unexpected Content-Type was returned": "вне /api любой адрес отдаёт страницу программы: маршруты живут в #hash",
    "Cross Site Scripting Weakness (Persistent in JSON Response)":
        "API возвращает текст как есть с application/json и nosniff; что интерфейс его экранирует, проверяет frontend/e2e/security.spec.ts",
}


def prepare(base: str, spec_file: Path, out: Path) -> None:
    c = Client(base)
    c.json("POST", "/api/auth/register", {"organization": "ZAP", "name": "Проверка", "email": f"zap-{uuid.uuid4().hex}@example.com",
                                          "password": f"Aa1-{uuid.uuid4().hex}"}, expect=201)
    vacancy = c.json("POST", "/api/vacancies", {"title": "Python-разработчик", "description": "Тест",
                                               "requirements": [{"text": "Python", "kind": "must"}]}, expect=201)
    body, ctype = multipart("files", "resume.txt", FIXTURE.read_bytes(), "text/plain")
    _, data, _ = c.request("POST", f"/api/vacancies/{vacancy['id']}/candidates", body, {"Content-Type": ctype}, expect=201)
    known = {"vacancy_id": vacancy["id"], "candidate_id": json.loads(data)["candidates"][0]["id"],
             "user_id": c.json("GET", "/api/auth/me")["id"]}

    spec = json.loads(spec_file.read_text(encoding="utf-8"))
    spec["servers"] = [{"url": base}]
    count = 0
    for path, operations in spec["paths"].items():
        for method in [m for m in operations if (m, path) in SKIP]:
            del operations[method]
        for operation in operations.values():
            count += 1
            for param in operation.get("parameters", []):
                if param["name"] in known:
                    param["example"] = known[param["name"]]
    out.mkdir(parents=True, exist_ok=True)
    (out / "api.json").write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
    cookie = "; ".join(f"{x.name}={x.value}" for x in c.jar)
    headers = [("Cookie", cookie), ("X-Requested-With", "hra")]
    lines = []
    for i, (name, text) in enumerate(headers):
        rule = {"description": name, "enabled": "true", "matchtype": "REQ_HEADER", "matchstr": name, "regex": "false", "replacement": text}
        lines += [f"replacer.full_list({i}).{key}={value}" for key, value in rule.items()]
    (out / "zap.conf").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (out / "cookie").write_text(cookie, encoding="utf-8")
    print(f"ok   описание API: операций {count}")


def findings(report: Path) -> list[str]:
    """Находки отчёта ZAP с риском от низкого и выше; сведения (риск 0) остаются только в отчёте."""
    sites = json.loads(report.read_text(encoding="utf-8"))["site"]
    check(bool(sites), f"{report.name}: ZAP обошёл стенд")
    return [f"{a['riskdesc']}: {a['name']} — {a['instances'][0]['method']} {a['instances'][0]['uri']}"
            for site in sites for a in site["alerts"] if int(a["riskcode"]) > 0 and a["name"] not in ACCEPTED]


def verify(base: str, out: Path, reports: list[str]) -> None:
    c = Client(base)
    status, _, _ = c.request("GET", "/api/auth/me", headers={"Cookie": (out / "cookie").read_text(encoding="utf-8")}, expect=(200, 401))
    check(status == 200, "ZAP работал от имени вошедшего владельца до конца")
    check(c.json("GET", "/api/ready")["status"] == "ok", "стенд пережил проверку")
    found = [f for name in reports for f in findings(out / name)]
    print("\n".join(found))
    check(not found, "ZAP не нашёл ничего нового")


if __name__ == "__main__":
    if sys.argv[1] == "prepare":
        prepare(sys.argv[2], Path(sys.argv[3]), Path(sys.argv[4]))
    else:
        verify(sys.argv[2], Path(sys.argv[3]), sys.argv[4:])
