"""Локальный движок настольной программы и воркер сервера: запуск, фоновые задачи, завершение вместе с программой."""
import importlib.util
import json
import os
import runpy
import signal
import sys
import threading
import time
from pathlib import Path

import pytest

from tests.conftest import first

ROOT = Path(__file__).resolve().parents[2]


def script(path: str):
    spec = importlib.util.spec_from_file_location(Path(path).stem + "_script", ROOT / path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_engine_passes_its_own_smoke_test(tmp_path, monkeypatch, capfd):
    """Тот же сценарий, которым сборка проверяет готовый hra-engine.exe: вход по токену, вакансия, резюме, анализ,
    завершение при закрытии stdin. Вместо собранного движка — его исходная точка входа."""
    engine = tmp_path / "engine"
    (engine / "web").mkdir(parents=True)
    (engine / "web" / "index.html").write_text('<!doctype html><div id="root"></div>', encoding="utf-8")
    exe = engine / "hra-engine.exe"
    command = f'PYTHONPATH="{ROOT / "backend"}" exec "{sys.executable}" "{ROOT / "desktop/engine/entry.py"}" "$@"'
    exe.write_text(f"#!/bin/sh\n{command}\n", encoding="utf-8")
    exe.chmod(0o755)
    for name in [k for k in os.environ if k.startswith("HRA_")]:
        monkeypatch.delenv(name)  # настройки тестов движку не достаются: только то, что задаёт сам сценарий
    monkeypatch.setattr(sys, "argv", ["smoke.py", str(engine)])
    script("desktop/engine/smoke.py").main()
    assert "анализ готов, балл" in capfd.readouterr().out


def test_smoke_test_fails_when_engine_does_not_start(tmp_path, monkeypatch):
    exe = tmp_path / "hra-engine.exe"
    exe.write_text("#!/bin/sh\nexit 3\n", encoding="utf-8")
    exe.chmod(0o755)
    monkeypatch.setattr(sys, "argv", ["smoke.py", str(tmp_path)])
    with pytest.raises(SystemExit, match="завершился с кодом 3"):
        script("desktop/engine/smoke.py").main()


def test_engine_entry_point(monkeypatch):
    """Журнал движка — всегда в UTF-8: русский текст не должен ронять его на консоли с cp1251."""
    from app import desktop

    class Console:
        def reconfigure(self, **kw):
            self.kw = kw

    started, console = [], Console()
    monkeypatch.setattr(desktop, "main", lambda: started.append(True))
    monkeypatch.setattr(sys, "stdout", console)
    monkeypatch.setattr(sys, "stderr", None)  # программа без консоли
    runpy.run_path(str(ROOT / "desktop/engine/entry.py"), run_name="__main__")
    assert started and console.kw == {"encoding": "utf-8", "errors": "replace"}


@pytest.fixture
def engine(monkeypatch):
    """Движок в этом же процессе: без настоящего сервера, базы и системных обработчиков ошибок."""
    import uvicorn

    from app import crashes, desktop, migrations

    for name in ("HRA_LOCAL_MODE", "HRA_AUTO_MIGRATE", "HRA_SYSTEM_CERTIFICATES", "HRA_JOBS_MODE", "HRA_COOKIE_SECURE",
                 "HRA_SESSION_TTL_HOURS", "HRA_AI_ALLOW_PRIVATE_HOSTS"):
        before = os.environ.get(name)
        monkeypatch.setenv(name, before or "")  # main() меняет окружение: после теста вернуть
        if before is None:
            monkeypatch.delenv(name)
    started = {"threads": [], "order": []}
    monkeypatch.setattr(crashes, "install_hooks", lambda: started["order"].append("hooks"))
    monkeypatch.setattr(migrations, "upgrade_db", lambda: started["order"].append("migrations"))
    monkeypatch.setattr(desktop, "_worker", started["threads"].append)
    monkeypatch.setattr(desktop, "_watch_parent", lambda: started["threads"].append("parent"))
    monkeypatch.setattr(uvicorn, "run", lambda app, **kw: started["order"].append(("server", kw["host"], kw["port"])))
    return desktop, started


def test_engine_listens_only_on_this_computer(engine):
    desktop, started = engine
    desktop.main(["--port", "8765"])
    # Миграции — до воркера и сервера, сервер — только на 127.0.0.1.
    assert started["order"] == ["hooks", "migrations", ("server", "127.0.0.1", 8765)]
    assert os.environ["HRA_LOCAL_MODE"] == "true" and os.environ["HRA_AUTO_MIGRATE"] == "false"
    wait_for(lambda: len(started["threads"]) == 2)
    stop = first(x for x in started["threads"] if x != "parent")
    assert stop.is_set()  # сервер остановился — воркер тоже


def test_engine_without_parent_watch(engine):
    desktop, started = engine
    desktop.main(["--port", "8765", "--no-parent-watch"])
    wait_for(lambda: started["threads"])
    assert "parent" not in started["threads"]


def wait_for(check, timeout=5.0):
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, "не дождались"
        time.sleep(0.01)


@pytest.mark.parametrize("read", [lambda _: b"", lambda _: (_ for _ in ()).throw(OSError("pipe"))])
def test_engine_exits_when_program_is_gone(monkeypatch, read):
    from app import desktop

    codes = []
    monkeypatch.setattr(desktop.os, "_exit", codes.append)
    monkeypatch.setattr(desktop.sys, "stdin", type("In", (), {"buffer": type("B", (), {"read": staticmethod(read)})}))
    desktop._watch_parent()
    assert codes == [0]


class Loop:
    """Подмены для цикла воркера: считают вызовы и останавливают его на заданном круге."""

    def __init__(self, monkeypatch, module, on_round):
        self.jobs = self.checks = self.purges = 0
        self.on_round = on_round
        for name, value in (("run_once", self.run_once), ("purge_expired", self.purge)):
            monkeypatch.setattr(module(name), name, value)
        from app.services import ai_health

        monkeypatch.setattr(ai_health, "maybe_check", self.check)

    def purge(self):
        self.purges += 1

    def check(self):
        self.checks += 1

    def run_once(self):
        self.jobs += 1
        return self.on_round(self.jobs)


def test_engine_worker_survives_failures(monkeypatch):
    from app import crashes, desktop, jobs
    from app.config import get_settings
    from app.services import retention

    stop, saved = threading.Event(), []

    def on_round(n):
        if n == 1:
            return True  # задача была — следующая сразу
        if n == 2:
            raise RuntimeError("задача упала")
        stop.set()
        return False

    monkeypatch.setattr(get_settings(), "worker_poll_seconds", 0)
    monkeypatch.setattr(crashes, "save", lambda kind, exc: saved.append((kind, str(exc))))
    loop = Loop(monkeypatch, {"run_once": jobs, "purge_expired": retention}.__getitem__, on_round)
    desktop._worker(stop)
    assert (loop.jobs, loop.checks, loop.purges) == (3, 3, 1)  # удаление по сроку — раз в час, а не каждый круг
    assert saved == [("job", "задача упала")]


def test_server_worker_stops_on_signal(monkeypatch):
    from app import worker
    from app.config import get_settings

    def on_round(n):
        if n == 1:
            raise RuntimeError("задача упала")
        if n == 2:
            return False
        os.kill(os.getpid(), signal.SIGTERM)
        return True

    monkeypatch.setattr(get_settings(), "worker_poll_seconds", 0)
    monkeypatch.setattr(worker, "_stop", threading.Event())
    monkeypatch.setattr(worker, "use_system_certificates", lambda: None)
    loop = Loop(monkeypatch, lambda _: worker, on_round)
    before = {s: signal.getsignal(s) for s in (signal.SIGTERM, signal.SIGINT)}
    try:
        worker.main()
    finally:
        for s, h in before.items():
            signal.signal(s, h)
    assert (loop.jobs, loop.purges) == (3, 1)


def test_build_script_packs_backend_and_web(monkeypatch, tmp_path):
    build = script("desktop/engine/build.py")
    commands = []

    def run(cmd, cwd, **kw):
        commands.append((cmd, cwd, kw))
        if cmd[1:3] == ["run", "build"]:
            (tmp_path / "frontend/dist").mkdir(parents=True)
            (tmp_path / "frontend/dist/index.html").write_text("web", encoding="utf-8")
        if "PyInstaller" in cmd:
            (tmp_path / "dist/hra-engine/web/old").mkdir(parents=True)

    monkeypatch.setattr(build.subprocess, "run", run)
    monkeypatch.setattr(build, "FRONTEND", tmp_path / "frontend")
    monkeypatch.setattr(build, "DIST", tmp_path / "dist")
    monkeypatch.setattr(sys, "argv", ["build.py", "--skip-frontend"])
    with pytest.raises(SystemExit, match="Нет frontend/dist"):
        build.main()
    monkeypatch.setattr(sys, "argv", ["build.py"])
    build.main()
    npm_ci, npm_build, pack = (c[0] for c in commands)
    assert npm_ci == ["npm", "ci", "--ignore-scripts"] and npm_build == ["npm", "run", "build"]
    # Серверные библиотеки в движок не входят, код приложения — целиком.
    assert "psycopg" in pack and pack[pack.index("psycopg") - 1] == "--exclude-module"
    assert pack[pack.index("app") - 1] == "--collect-submodules" and pack[-1].endswith("entry.py")
    assert not any(kw["shell"] for _, _, kw in commands)
    web = tmp_path / "dist/hra-engine/web"
    assert [p.name for p in web.iterdir()] == ["index.html"]  # прежний интерфейс убран


def test_version_sources(monkeypatch, tmp_path):
    from app import version

    monkeypatch.setenv("HRA_VERSION", " 1.2.3 ")
    assert version.current_version() == "1.2.3"
    monkeypatch.delenv("HRA_VERSION")
    monkeypatch.setattr(version, "_FILE", tmp_path / "VERSION")
    assert version.current_version() == "0.0.0-dev"
    version._FILE.write_text("0.9.0\n", encoding="utf-8")
    assert version.current_version() == "0.9.0"


def test_crash_hooks_save_reports(monkeypatch, tmp_path):
    from app import crashes
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "crash_dir", tmp_path)
    seen = []
    monkeypatch.setattr(sys, "excepthook", lambda *a: seen.append("main"))
    monkeypatch.setattr(threading, "excepthook", lambda a: seen.append("thread"))
    crashes.install_hooks()
    for exc in (ValueError("секрет из резюме"), KeyboardInterrupt()):
        sys.excepthook(type(exc), exc, None)
    t = threading.Thread(target=lambda: 1 / 0)
    t.start()
    t.join()
    reports = [json.loads(p.read_text(encoding="utf-8")) for p in tmp_path.glob("crash-*.json")]
    assert {(r["kind"], r["type"]) for r in reports} == {("start", "ValueError"), ("job", "ZeroDivisionError")}
    assert "секрет" not in str(reports)
    assert seen == ["main", "main", "thread"]  # прежние обработчики тоже сработали
