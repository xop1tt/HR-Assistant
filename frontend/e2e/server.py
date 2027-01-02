"""Сервер для сквозных сценариев (playwright.e2e.config.ts): настоящий backend с собранным интерфейсом.

База и файлы лежат во временной папке и удаляются вместе с сервером. ИИ — мок (HRA_AI_DEMO), поэтому ключи
не нужны и наружу ничего не уходит. Настройки из backend/.env не подхватываются: рабочая папка — временная.
"""
import os
import secrets
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / "frontend" / "dist"


def main() -> None:
    if not (DIST / "index.html").exists():
        sys.exit("Нет сборки интерфейса: выполните npm run build")
    with tempfile.TemporaryDirectory(prefix="hra-e2e-") as data:
        os.environ.update({
            "HRA_DATABASE_URL": f"sqlite:///{Path(data, 'app.db').as_posix()}",
            "HRA_STORAGE_DIR": str(Path(data, "files")),
            "HRA_STATIC_DIR": str(DIST),
            "HRA_AI_DEMO": "true",
            "HRA_ALLOW_SIGNUP": "true",
            "HRA_SECRET_KEY": secrets.token_hex(32),  # шифрует ключи двухфакторного входа
            "HRA_COOKIE_SECURE": "false",  # адрес http://127.0.0.1
        })
        os.chdir(data)
        sys.path.insert(0, str(ROOT / "backend"))
        import uvicorn
        uvicorn.run("app.main:app", host="127.0.0.1", port=int(sys.argv[1]), log_level="warning")


if __name__ == "__main__":
    main()
