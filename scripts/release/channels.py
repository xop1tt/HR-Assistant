#!/usr/bin/env python3
"""Какой релиз публикуется в каждом канале. Вход: JSON списка релизов из GitHub API.

Вывод: строки «<канал> <тег>». stable — самая новая стабильная версия; beta — самая новая
из всех (бета-пользователи получают и стабильный релиз, если он новее последней беты).
Учитываются только опубликованные релизы с манифестом latest.json.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from release import Version  # noqa: E402

NEEDED = {"latest.json"}  # манифест настольной программы (Tauri updater)


def pick(releases: list[dict]) -> dict[str, str]:
    found = []
    for r in releases:
        v = Version.parse(r.get("tag_name", ""))
        names = {a.get("name") for a in r.get("assets", [])}
        if v is None or r.get("draft") or not NEEDED <= names:
            continue
        if v.stable == bool(r.get("prerelease")):
            continue  # пометка pre-release не совпадает с номером версии: такой релиз не раздаём
        found.append((v, r["tag_name"]))
    found.sort()
    out = {}
    stables = [t for v, t in found if v.stable]
    if stables:
        out["stable"] = stables[-1]
    if found:
        out["beta"] = found[-1][1]
    return out


def placeholder(repo: str) -> dict:
    """Манифест для канала без релизов: версия 0.0.0 не новее любой установленной,
    поэтому программа спокойно отвечает «обновлений нет», а не ошибкой 404."""
    entry = {"url": f"https://github.com/{repo}/releases", "signature": ""}
    keys = ["linux-x86_64", "windows-x86_64", "darwin-x86_64", "darwin-aarch64"]
    return {"version": "0.0.0", "notes": "", "platforms": {k: entry for k in keys}}


if __name__ == "__main__":
    if sys.argv[1] == "--placeholder":
        print(json.dumps(placeholder(sys.argv[2]), indent=2))
        sys.exit(0)
    data = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    for channel, tag in pick(data).items():
        print(channel, tag)
