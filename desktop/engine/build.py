"""Сборка локального движка настольной программы: python desktop/engine/build.py

1. Собирает фронтенд (frontend/dist).
2. Упаковывает backend (FastAPI + SQLite) в папку desktop/engine/dist/hra-engine с помощью PyInstaller.
3. Кладёт интерфейс рядом: dist/hra-engine/web.

Программа (Tauri) берёт эту папку в ресурсы установщика (src-tauri/tauri.engine.json)
и запускает движок, когда работает без сервера. Нужны Python 3.12+ с зависимостями
backend/requirements.txt и pyinstaller, Node 20+.
"""
import argparse
import os
import shutil
# Сборка запускает PyInstaller.
import subprocess  # nosec B404
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
DIST = HERE / "dist"
NAME = "hra-engine"

# Нужны только серверу: S3 и PostgreSQL. Локальный движок хранит всё в SQLite и папке данных.
EXCLUDE = ["boto3", "botocore", "s3transfer", "psycopg", "psycopg_binary", "tkinter", "pytest", "IPython",
           # Необязательные ускорители и библиотеки, которые подтягиваются «если установлены».
           "numpy", "pandas", "uvloop", "watchfiles", "matplotlib"]
COLLECT = ["app", "uvicorn", "alembic", "sqlalchemy.dialects.sqlite", "truststore", "socksio"]


def run(cmd: list[str], cwd: Path) -> None:
    print("+", " ".join(cmd), flush=True)
    # shell только для npm в Windows (там это npm.cmd); команды — постоянные списки этого скрипта сборки.
    subprocess.run(cmd, cwd=cwd, check=True, shell=os.name == "nt" and cmd[0] == "npm")  # nosec B602


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--skip-frontend", action="store_true", help="взять готовый frontend/dist")
    args = p.parse_args()

    if not args.skip_frontend:
        run(["npm", "ci", "--ignore-scripts"], FRONTEND)
        run(["npm", "run", "build"], FRONTEND)
    if not (FRONTEND / "dist" / "index.html").is_file():
        sys.exit("Нет frontend/dist: соберите фронтенд")

    sep = os.pathsep
    # UTF-8 mode: русские сообщения в журнале и файлах не зависят от кодировки системы (cp1251 в Windows).
    cmd = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--onedir", "--console",
           "--python-option", "X utf8",
           "--name", NAME, "--distpath", str(DIST), "--workpath", str(HERE / "build"),
           "--specpath", str(HERE / "build"), "--paths", str(BACKEND),
           "--add-data", f"{BACKEND / 'alembic'}{sep}alembic"]
    for m in COLLECT:
        cmd += ["--collect-submodules", m]
    for m in EXCLUDE:
        cmd += ["--exclude-module", m]
    cmd.append(str(HERE / "entry.py"))
    run(cmd, BACKEND)

    web = DIST / NAME / "web"
    shutil.rmtree(web, ignore_errors=True)
    shutil.copytree(FRONTEND / "dist", web)
    size = sum(f.stat().st_size for f in (DIST / NAME).rglob("*") if f.is_file())
    print(f"Движок собран: {DIST / NAME} ({size / 1e6:.0f} МБ)")


if __name__ == "__main__":
    main()
