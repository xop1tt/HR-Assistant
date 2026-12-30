#!/usr/bin/env python3
"""Проверка развёрнутого стенда снаружи, только стандартная библиотека Python.

  python3 scripts/smoke_test.py https://hr.example.ru          # после деплоя: ничего не меняет
  python3 scripts/smoke_test.py http://localhost --full        # CI и пустой стенд

Без --full: фронтенд отдаётся, /api/health и /api/ready отвечают «ok», заголовки безопасности на месте.
С --full дополнительно проходит путь рекрутера на пустой базе: регистрирует первую
организацию, создаёт вакансию, загружает вымышленное резюме, ждёт анализа от воркера
(очередь в PostgreSQL, мок-модель) и скачивает файл обратно из S3. На рабочем сервере
--full не запускайте: он создаёт организацию.
"""
import argparse
import http.cookiejar
import json
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

FIXTURE = Path(__file__).resolve().parent.parent / "backend" / "tests" / "fixtures" / "resume_good.txt"


class Client:
    def __init__(self, base: str):
        self.base = base.rstrip("/")
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def request(self, method: str, path: str, body: bytes | None = None, headers: dict | None = None,
                expect: int | tuple = 200):
        req = urllib.request.Request(self.base + path, data=body, method=method,  # noqa: S310
                                     headers={"X-Requested-With": "hra", **(headers or {})})
        try:
            with self.opener.open(req, timeout=30) as r:
                status, data, hdrs = r.status, r.read(), r.headers
        except urllib.error.HTTPError as e:
            status, data, hdrs = e.code, e.read(), e.headers
        expected = expect if isinstance(expect, tuple) else (expect,)
        if status not in expected:
            raise SystemExit(f"FAIL {method} {path}: {status} {data[:300]!r}")
        return status, data, hdrs

    def json(self, method: str, path: str, payload=None, expect=200):
        body = json.dumps(payload).encode() if payload is not None else None
        _, data, _ = self.request(method, path, body, {"Content-Type": "application/json"}, expect)
        return json.loads(data)


def check(cond: bool, msg: str) -> None:
    if not cond:
        raise SystemExit(f"FAIL {msg}")
    print(f"ok   {msg}")


def wait_ready(c: Client, timeout: float) -> None:
    deadline = time.monotonic() + timeout
    while True:
        try:
            status, data, _ = c.request("GET", "/api/ready", expect=(200, 502, 503))
            if status == 200:
                break
        except (urllib.error.URLError, ConnectionError, OSError) as exc:
            data = str(exc).encode()
        if time.monotonic() > deadline:
            raise SystemExit(f"FAIL стенд не готов за {timeout:.0f} с: {data[:300]!r}")
        time.sleep(2)
    print("ok   /api/ready")


def basic(c: Client) -> None:
    check(c.json("GET", "/api/health") == {"status": "ok"}, "/api/health")
    ready = c.json("GET", "/api/ready")
    check(ready["checks"] == {"database": "ok", "storage": "ok"}, "база и хранилище доступны")
    _, html, hdrs = c.request("GET", "/")
    check(b'<div id="root">' in html, "фронтенд отдаётся")
    check("frame-ancestors 'none'" in (hdrs.get("Content-Security-Policy") or ""), "CSP у фронтенда")
    _, _, hdrs = c.request("GET", "/vacancies/some/deep/link")
    check(hdrs.get_content_type() == "text/html", "SPA: глубокие ссылки ведут на index.html")


def multipart(field: str, filename: str, content: bytes, content_type: str) -> tuple[bytes, str]:
    boundary = uuid.uuid4().hex
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{filename}\"\r\n"
            f"Content-Type: {content_type}\r\n\r\n").encode() + content + f"\r\n--{boundary}--\r\n".encode()
    return body, f"multipart/form-data; boundary={boundary}"


def full(c: Client, timeout: float) -> None:
    cfg = c.json("GET", "/api/auth/config")
    if not cfg.get("first_run"):
        raise SystemExit("FAIL --full только для пустой базы: организация уже есть")
    one_time = f"smoke-{uuid.uuid4().hex}"
    c.json("POST", "/api/auth/register", {"organization": "Smoke test", "email": "smoke@example.com",
                                          "password": one_time}, expect=201)
    check(c.json("GET", "/api/auth/me")["email"] == "smoke@example.com", "регистрация и вход")
    v = c.json("POST", "/api/vacancies", {"title": "Python-разработчик", "description": "Тест",
                                         "requirements": [{"text": "Python", "kind": "must"},
                                                          {"text": "PostgreSQL", "kind": "nice"}]}, expect=201)
    resume = FIXTURE.read_bytes()
    body, ctype = multipart("files", "resume.txt", resume, "text/plain")
    _, data, _ = c.request("POST", f"/api/vacancies/{v['id']}/candidates", body, {"Content-Type": ctype}, expect=201)
    up = json.loads(data)
    check(len(up["candidates"]) == 1 and not up["errors"], "резюме загружено")
    cand_id = up["candidates"][0]["id"]
    deadline = time.monotonic() + timeout
    while True:
        status = c.json("GET", f"/api/candidates/{cand_id}")["status"]
        if status in ("done", "failed") or time.monotonic() > deadline:
            break
        time.sleep(1)
    check(status == "done", f"воркер проанализировал резюме (статус {status})")
    _, data, _ = c.request("GET", f"/api/candidates/{cand_id}/file")
    check(data == resume, "файл резюме читается из S3")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("base_url")
    ap.add_argument("--full", action="store_true", help="сквозной сценарий на пустой базе")
    ap.add_argument("--wait", type=float, default=180, help="сколько секунд ждать готовности, по умолчанию 180")
    args = ap.parse_args()
    c = Client(args.base_url)
    wait_ready(c, args.wait)
    basic(c)
    if args.full:
        full(c, args.wait)
    print("smoke test passed")


if __name__ == "__main__":
    main()
