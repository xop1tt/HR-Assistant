"""Локальный движок настольной программы: python -m app.desktop --port 8765

Программа запускает его сама, когда работает без сервера: один пользователь, SQLite и файлы
в папке данных программы, фоновые задачи — в потоке этого же процесса. Настройки приходят
через переменные окружения HRA_* (см. desktop/src-tauri/src/engine.rs).
"""
import argparse
import logging
import os
import sys
import threading
import time

log = logging.getLogger("engine")


def _defaults() -> None:
    os.environ["HRA_LOCAL_MODE"] = "true"
    os.environ.setdefault("HRA_JOBS_MODE", "queue")
    os.environ["HRA_AUTO_MIGRATE"] = "false"  # миграции выполняет main() до запуска воркера
    os.environ.setdefault("HRA_COOKIE_SECURE", "false")
    # Сессия живёт, пока работает программа: при каждом запуске вход заново по новому токену.
    os.environ.setdefault("HRA_SESSION_TTL_HOURS", str(24 * 365))
    os.environ.setdefault("HRA_AI_ALLOW_PRIVATE_HOSTS", "true")  # свой Ollama/vLLM на этом компьютере
    # Корневые сертификаты компании (прокси с проверкой HTTPS) — из системного хранилища, как у окна программы.
    os.environ["HRA_SYSTEM_CERTIFICATES"] = "true"


def _worker(stop: threading.Event) -> None:
    from . import crashes
    from .config import get_settings
    from .jobs import run_once
    from .services import ai_health
    from .services.retention import purge_expired

    poll = get_settings().worker_poll_seconds
    next_purge = 0.0
    while not stop.is_set():
        try:
            if time.monotonic() >= next_purge:
                purge_expired()
                next_purge = time.monotonic() + 3600
            ai_health.maybe_check()
            if not run_once():
                stop.wait(poll)
        except Exception as exc:
            log.exception("worker iteration failed")
            crashes.save("job", exc)
            stop.wait(poll)


def _watch_parent() -> None:
    """Движок не должен пережить программу, даже если её закрыли аварийно: программа держит
    открытым stdin движка, и когда её процесс завершается, чтение возвращает конец файла."""
    try:
        while sys.stdin.buffer.read(1024):
            continue
    # Bandit B110: любая ошибка чтения значит, что программы больше нет.
    except Exception:  # nosec B110  # noqa: BLE001, S110
        pass
    os._exit(0)


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(description="Локальный движок HR Assistant")
    p.add_argument("--port", type=int, required=True)
    p.add_argument("--no-parent-watch", action="store_true", help="не завершаться при закрытии stdin")
    args = p.parse_args(argv)
    _defaults()
    logging.basicConfig(level=logging.INFO, stream=sys.stderr)

    from .crashes import install_hooks

    install_hooks()

    import uvicorn

    from .migrations import upgrade_db

    upgrade_db()  # до воркера: он сразу читает таблицу задач
    from .main import app

    stop = threading.Event()
    threading.Thread(target=_worker, args=(stop,), daemon=True, name="worker").start()
    if not args.no_parent_watch and sys.stdin is not None:
        threading.Thread(target=_watch_parent, daemon=True, name="parent-watch").start()
    try:
        uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning", access_log=False)
    finally:
        stop.set()


if __name__ == "__main__":
    main()
