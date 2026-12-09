"""Точка входа собранного движка (PyInstaller). Код — backend/app/desktop.py."""
import multiprocessing

if __name__ == "__main__":
    multiprocessing.freeze_support()
    from app.desktop import main

    main()
