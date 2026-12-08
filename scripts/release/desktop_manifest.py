#!/usr/bin/env python3
"""Манифест обновления настольной программы (формат плагина Tauri updater, latest.json).

  desktop_manifest.py --version V --repo OWNER/NAME --dir DIR --notes FILE --out latest.json

В DIR лежат файлы обновлений с подписями (.sig от `tauri signer`):
  *_linux_x86_64.AppImage        → linux-x86_64
  *_windows_x86_64-setup.exe     → windows-x86_64
  *_macos_universal.app.tar.gz   → darwin-x86_64 и darwin-aarch64
Подпись каждого файла вставляется в манифест; программа проверяет её встроенным
открытым ключом и без совпадения обновление не устанавливает.
"""
import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

PLATFORMS = [
    ("_linux_x86_64.AppImage", ["linux-x86_64"]),
    ("_windows_x86_64-setup.exe", ["windows-x86_64"]),
    ("_macos_universal.app.tar.gz", ["darwin-x86_64", "darwin-aarch64"]),
]


def build(version: str, repo: str, folder: Path, notes: str, pub_date: str | None = None) -> dict:
    platforms = {}
    for suffix, keys in PLATFORMS:
        files = [p for p in folder.iterdir() if p.name.endswith(suffix)]
        if len(files) != 1:
            raise SystemExit(f"Нужен ровно один файл *{suffix}, найдено: {[p.name for p in files]}")
        f = files[0]
        sig = f.with_name(f.name + ".sig")
        if not sig.is_file():
            raise SystemExit(f"Нет подписи {sig.name}")
        entry = {
            "url": f"https://github.com/{repo}/releases/download/v{version}/{f.name}",
            "signature": sig.read_text(encoding="utf-8").strip(),
        }
        for k in keys:
            platforms[k] = entry
    return {
        "version": version,
        "notes": notes,
        "pub_date": pub_date or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--version", required=True)
    ap.add_argument("--repo", required=True)
    ap.add_argument("--dir", required=True, type=Path)
    ap.add_argument("--notes", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    a = ap.parse_args(argv)
    data = build(a.version, a.repo, a.dir, a.notes.read_text(encoding="utf-8"))
    a.out.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
