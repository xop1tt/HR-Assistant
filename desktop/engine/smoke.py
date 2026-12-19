"""Проверка собранного движка: запуск, интерфейс, вход по токену, вакансия, резюме и анализ.

python desktop/engine/smoke.py desktop/engine/dist/hra-engine
"""
import http.cookiejar
import json
import os
import socket
# Проверка запускает собранный движок.
import subprocess  # nosec B404
import sys
import tempfile
import time
import urllib.request
from pathlib import Path


def check(ok: bool, detail: object) -> None:
    """Явная проверка вместо assert: assert исчезает при запуске python -O."""
    if not ok:
        sys.exit(f"проверка не прошла: {detail}")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def main() -> None:
    engine = Path(sys.argv[1]).resolve()
    exe = engine / "hra-engine.exe"
    data = Path(tempfile.mkdtemp(prefix="hra-engine-"))
    port, token = free_port(), "smoke-" + os.urandom(16).hex()
    env = {**os.environ, "HRA_DATABASE_URL": f"sqlite:///{(data / 'app.db').as_posix()}",
           "HRA_STORAGE_DIR": str(data / "files"), "HRA_LOCAL_TOKEN": token,
           "HRA_SECRET_KEY": os.urandom(32).hex(), "HRA_STATIC_DIR": str(engine / "web"),
           "HRA_AI_DEMO": "true"}  # проверка без нейросети: демонстрационная модель
    # Запускается только что собранный движок с окружением проверки (без оболочки): так и задумано.
    # nosemgrep: python.lang.security.audit.dangerous-subprocess-use-tainted-env-args.dangerous-subprocess-use-tainted-env-args
    proc = subprocess.Popen([str(exe), "--port", str(port)], env=env, cwd=data, stdin=subprocess.PIPE)  # nosec B603
    base = f"http://127.0.0.1:{port}"
    jar = http.cookiejar.CookieJar()
    web = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar), urllib.request.ProxyHandler({}))

    def call(path: str, body=None, raw: bytes | None = None, ctype: str = "application/json"):
        data_ = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(base + path, data=data_, headers={"X-Requested-With": "hra", "Content-Type": ctype})
        with web.open(req, timeout=10) as r:
            return r.read()

    try:
        for _ in range(120):
            try:
                call("/api/health")
                break
            except OSError:
                if proc.poll() is not None:
                    sys.exit(f"движок завершился с кодом {proc.returncode}")
                time.sleep(0.5)
        else:
            sys.exit("движок не ответил за 60 секунд")
        # Явные проверки вместо assert: assert исчезает при запуске python -O, и проверка прошла бы молча.
        check(b"id=\"root\"" in call("/"), "нет интерфейса")
        call(f"/api/auth/local?token={token}")
        me = json.loads(call("/api/auth/me"))
        check(me["local_mode"] and me["role"] == "admin", me)
        v = json.loads(call("/api/vacancies", {"title": "Python", "description": "",
                                               "requirements": [{"text": "Python", "kind": "must"}]}))
        boundary = "hra-smoke"
        resume = "Иван Петров\nPython 5 лет, FastAPI.\n".encode()
        form = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"r.txt\"\r\n"
                f"Content-Type: text/plain\r\n\r\n").encode() + resume + f"\r\n--{boundary}--\r\n".encode()
        call(f"/api/vacancies/{v['id']}/candidates", raw=form, ctype=f"multipart/form-data; boundary={boundary}")
        for _ in range(60):
            cands = json.loads(call(f"/api/vacancies/{v['id']}/candidates"))
            if cands and cands[0]["status"] in ("done", "error"):
                break
            time.sleep(0.5)
        check(bool(cands) and cands[0]["status"] == "done", cands)
        print(f"Движок работает: анализ готов, балл {cands[0]['score']}")
    finally:
        proc.stdin.close()  # программа закрылась — движок должен завершиться сам
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
            sys.exit("движок не завершился после закрытия stdin")


if __name__ == "__main__":
    main()
