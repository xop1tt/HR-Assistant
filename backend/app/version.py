"""Версия сервера: HRA_VERSION или файл backend/VERSION, который кладёт сборка релиза."""
import os
from pathlib import Path

_FILE = Path(__file__).resolve().parent.parent / "VERSION"


def current_version() -> str:
    if os.environ.get("HRA_VERSION"):
        return os.environ["HRA_VERSION"].strip()
    if _FILE.is_file():
        return _FILE.read_text(encoding="utf-8").strip()
    return "0.0.0-dev"
