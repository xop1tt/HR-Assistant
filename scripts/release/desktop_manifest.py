#!/usr/bin/env python3
"""Манифест обновления настольной программы (update.json релиза).

  desktop_manifest.py --version V --repo OWNER/NAME --dir DIR --notes FILE --out update.json

В DIR лежат установщики:
  *_windows_x86_64-setup.exe  → windows-x86_64
  *_macos_universal.dmg       → macos-universal
  *_linux_x86_64.AppImage     → linux-x86_64-appimage
  *_linux_x86_64.deb          → linux-x86_64-deb
Для каждого в манифест пишутся адрес в GitHub Releases, размер и SHA-256. Программа
скачивает файл только из релизов этого репозитория по HTTPS и без совпадения размера и
SHA-256 его не предлагает. Цифровой подписи нет, см. docs/RELEASING.md.
"""
import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

PLATFORMS = [
    ("_windows_x86_64-setup.exe", "windows-x86_64"),
    ("_macos_universal.dmg", "macos-universal"),
    ("_linux_x86_64.AppImage", "linux-x86_64-appimage"),
    ("_linux_x86_64.deb", "linux-x86_64-deb"),
]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def build(version: str, repo: str, folder: Path, notes: str, pub_date: str | None = None) -> dict:
    platforms = {}
    for suffix, key in PLATFORMS:
        files = [p for p in folder.iterdir() if p.name.endswith(suffix)]
        if len(files) != 1:
            raise SystemExit(f"Нужен ровно один файл *{suffix}, найдено: {[p.name for p in files]}")
        f = files[0]
        platforms[key] = {
            "url": f"https://github.com/{repo}/releases/download/v{version}/{f.name}",
            "sha256": sha256(f),
            "size": f.stat().st_size,
        }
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
