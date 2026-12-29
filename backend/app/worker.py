"""Воркер фоновых задач: python -m app.worker"""
import logging
import signal
import time

from . import tasks  # noqa: F401  регистрирует обработчики
from .config import get_settings
from .jobs import run_once
from .netconfig import use_system_certificates
from .services import ai_health
from .services.retention import purge_expired

log = logging.getLogger("worker")
_stop = False


def _handle(signum, frame):  # noqa: ARG001
    global _stop  # noqa: PLW0603
    _stop = True


def main() -> None:
    logging.basicConfig(level=logging.INFO)
    use_system_certificates()
    signal.signal(signal.SIGTERM, _handle)
    signal.signal(signal.SIGINT, _handle)
    poll = get_settings().worker_poll_seconds
    log.info("worker started")
    next_purge = 0.0
    while not _stop:
        try:
            if time.monotonic() >= next_purge:
                purge_expired()
                next_purge = time.monotonic() + 3600  # раз в час
            ai_health.maybe_check()
            if not run_once():
                time.sleep(poll)
        except Exception:
            log.exception("worker iteration failed")
            time.sleep(poll)
    log.info("worker stopped")


if __name__ == "__main__":
    main()
