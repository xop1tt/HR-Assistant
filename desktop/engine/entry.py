"""Точка входа собранного движка (PyInstaller). Код — backend/app/desktop.py."""
import multiprocessing
import sys

if __name__ == "__main__":
    multiprocessing.freeze_support()
    # На Windows консоль в однобайтовой кодировке: журнал по-русски не должен ронять движок.
    for stream in (sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    from app.desktop import main

    main()
