"""scripts/smoke_test.py проверяет развёрнутый стенд. Здесь он проходит против настоящего приложения на свободном порту."""
import importlib.util
import threading
import time
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "smoke_test.py"
_spec = importlib.util.spec_from_file_location("smoke_test_script", SCRIPT)
smoke = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(smoke)


@pytest.fixture
def stand(app, client, monkeypatch):  # client поднимает базу
    """Приложение за uvicorn. Фронтенд на стенде отдаёт nginx: вместо него — две страницы с тем же CSP."""
    import uvicorn
    from starlette.responses import HTMLResponse

    async def site(scope, receive, send):
        if scope["type"] == "http" and not scope["path"].startswith("/api"):
            page = HTMLResponse('<div id="root"></div>', headers={"Content-Security-Policy": "frame-ancestors 'none'"})
            await page(scope, receive, send)
        else:
            await app(scope, receive, send)

    monkeypatch.setenv("no_proxy", "127.0.0.1")
    server = uvicorn.Server(uvicorn.Config(site, host="127.0.0.1", port=0, log_level="warning", lifespan="off"))
    t = threading.Thread(target=server.run, daemon=True)
    t.start()
    while not server.started:
        time.sleep(0.01)
    port = server.servers[0].sockets[0].getsockname()[1]
    yield f"http://127.0.0.1:{port}/"
    server.should_exit = True
    t.join(5)


def test_smoke_after_deploy(stand, monkeypatch, capsys):
    monkeypatch.setattr("sys.argv", ["smoke_test.py", stand])
    smoke.main()
    out = capsys.readouterr().out
    assert "ok   база и хранилище доступны" in out and out.endswith("smoke test passed\n")


def test_full_scenario_on_empty_stand(stand, monkeypatch):
    c = smoke.Client(stand)
    # Организация уже есть (её создал client): на рабочем сервере --full ничего не меняет.
    with pytest.raises(SystemExit, match="только для пустой базы"):
        smoke.full(c, 5)
    real = c.json

    def first_run(method, path, payload=None, expect=200):
        return {"first_run": True} if path == "/api/auth/config" else real(method, path, payload, expect)

    monkeypatch.setattr(c, "json", first_run)
    smoke.full(c, 20)  # регистрация, вакансия, резюме, анализ и тот же файл обратно
    assert [v["title"] for v in c.json("GET", "/api/vacancies")] == ["Python-разработчик"]


def test_failures_stop_the_check(stand, monkeypatch):
    c = smoke.Client(stand)
    with pytest.raises(SystemExit, match="FAIL GET /api/auth/me: 401"):
        c.json("GET", "/api/auth/me")
    with pytest.raises(SystemExit, match="FAIL страница"):
        smoke.check(False, "страница")
    monkeypatch.setattr(smoke.time, "sleep", lambda _: None)
    with pytest.raises(SystemExit, match="стенд не готов за 0 с"):
        smoke.wait_ready(smoke.Client("http://127.0.0.1:9"), 0)
