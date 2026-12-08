"""Воркер фоновых задач: python -m app.worker"""
import logging
import signal
import time

from . import tasks  # noqa: F401  регистрирует обработчики
from .config import get_settings
from .jobs import run_once

log = logging.getLogger("worker")
_stop = False


def _handle(signum, frame):
    global _stop
    _stop = True


def main() -> None:
    logging.basicConfig(level=logging.INFO)
    signal.signal(signal.SIGTERM, _handle)
    signal.signal(signal.SIGINT, _handle)
    poll = get_settings().worker_poll_seconds
    log.info("worker started")
    while not _stop:
        try:
            if not run_once():
                time.sleep(poll)
        except Exception:
            log.exception("worker iteration failed")
            time.sleep(poll)
    log.info("worker stopped")


if __name__ == "__main__":
    main()
