"""Отчёты о сбоях: из чего состоит отчёт об ошибке в коде.

В отчёт попадает только то, что задано самим кодом: вид ошибки, модули, функции и номера строк. Текст исключения
не берётся никогда: в нём бывают строки резюме, параметры SQL, пути к файлам и ключи. Поэтому вычищать из отчёта
нечего. Само приложение ничего не отправляет: отчёт показывает интерфейс (frontend/src/crash.ts), а отправляет человек.

Ошибка в запросе уходит в ответе 500 тому, кто его сделал. Ошибки фоновых задач и запуска движок настольной
программы кладёт файлами в HRA_CRASH_DIR: программа покажет их при следующем открытии. На сервере папка не задана,
такие ошибки остаются в его журнале.
"""
import hashlib
import json
import logging
import platform
import sys
import threading
import traceback

from .config import get_settings
from .version import current_version

log = logging.getLogger(__name__)

FRAMES = 15  # на каждое исключение в цепочке: ближайшие к месту ошибки
LIBRARY_FRAMES = 8
CHAIN = 4
MAX_FILES = 20
# Обрыв связи и ответы чужих сервисов — не сбой программы.
EXTERNAL = ("httpx", "httpcore")


def _name(exc: BaseException) -> str:
    cls = type(exc)
    return cls.__qualname__ if cls.__module__ == "builtins" else f"{cls.__module__}.{cls.__qualname__}"


def _frames(exc: BaseException) -> list[str]:
    # Имя модуля вместо пути к файлу: в пути бывает имя пользователя.
    calls = [f"{frame.f_globals.get('__name__', '?')}:{frame.f_code.co_name}:{line}"
             for frame, line in traceback.walk_tb(exc.__traceback__)]
    # Свой код важнее библиотек: от библиотек остаются только ближайшие к ошибке вызовы.
    tail = len(calls) - LIBRARY_FRAMES
    return [c for i, c in enumerate(calls) if i >= tail or c.startswith("app.")][-FRAMES:]


def report(kind: str, exc: BaseException) -> dict:
    """kind: api — запрос, job — фоновая задача, start — движок не запустился или упал."""
    frames = _frames(exc)
    cur: BaseException | None = exc
    for _ in range(CHAIN - 1):
        cur = cur.__cause__ or (None if cur.__suppress_context__ else cur.__context__)
        if cur is None:
            break
        frames += [f"caused by {_name(cur)}", *_frames(cur)]
    return {"kind": kind, "version": current_version(), "type": _name(exc), "frames": frames,
            "os": f"{platform.system()} {platform.release()} {platform.machine()}"}


def expected(exc: BaseException) -> bool:
    """Ошибки, которые приложение бросает намеренно (нет модели, битый файл), и сбои чужих сервисов."""
    return type(exc).__module__.split(".")[0] in ("app", *EXTERNAL)


def save(kind: str, exc: BaseException) -> None:
    """Сохранить отчёт в папку сбоев, если она задана. Одинаковые сбои — один файл."""
    folder = get_settings().crash_dir
    if folder is None or expected(exc):
        return
    try:
        rep = report(kind, exc)
        key = hashlib.sha256("\n".join([rep["type"], *rep["frames"]]).encode()).hexdigest()[:12]
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"crash-{key}.json"
        if path.exists() or len(list(folder.glob("crash-*.json"))) >= MAX_FILES:
            return
        path.write_text(json.dumps(rep), encoding="utf-8")
    except Exception:  # отчёт о сбое не должен сам ничего ронять
        log.warning("отчёт о сбое не сохранён", exc_info=True)


def install_hooks() -> None:
    """Необработанные ошибки движка (не запустился, упал поток) — тоже в папку сбоев."""
    previous, thread_previous = sys.excepthook, threading.excepthook

    def main_hook(kind, exc, tb):
        if isinstance(exc, Exception):  # не KeyboardInterrupt
            save("start", exc)
        previous(kind, exc, tb)

    def thread_hook(args):
        if isinstance(args.exc_value, Exception):
            save("job", args.exc_value)
        thread_previous(args)

    sys.excepthook, threading.excepthook = main_hook, thread_hook
