#!/usr/bin/env python3
"""Пароли и ключи для стендов Docker на этом компьютере: случайные, свои у каждой копии репозитория.

    python3 scripts/dev_env.py && docker compose up --build

Пишет .env в корень репозитория (Git его не хранит). Уже записанные значения не меняет, поэтому запускать можно
сколько угодно раз. База и хранилище помнят пароли с первого запуска: чтобы сохранить данные стенда, запущенного
раньше, впишите в .env его прежние значения. Данные не нужны — пересоздайте стенд: docker compose down -v.
"""
import secrets
import sys
from pathlib import Path

ENV_FILE = Path(__file__).resolve().parents[1] / ".env"
NAMES = ("DB_OWNER_PASSWORD", "DB_APP_PASSWORD", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "HRA_SECRET_KEY")


def main() -> int:
    text = ENV_FILE.read_text(encoding="utf-8") if ENV_FILE.exists() else ""
    known = {line.split("=", 1)[0].strip() for line in text.splitlines() if "=" in line}
    missing = [name for name in NAMES if name not in known]
    if text and not text.endswith("\n"):
        text += "\n"
    # hex: значения попадают в адрес базы и в JSON без экранирования.
    text += "".join(f"{name}={secrets.token_hex(24)}\n" for name in missing)
    if missing:
        ENV_FILE.touch(mode=0o600)
        ENV_FILE.chmod(0o600)  # файл мог появиться раньше и быть открыт всем
        ENV_FILE.write_text(text, encoding="utf-8")
    print(f"{ENV_FILE}: " + (f"добавлено значений: {len(missing)}" if missing else "всё уже есть"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
