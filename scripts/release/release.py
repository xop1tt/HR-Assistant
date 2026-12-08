#!/usr/bin/env python3
"""Номер версии, заметки к релизу и манифест обновления для каналов stable и beta.

Только стандартная библиотека Python: запускается в GitHub Actions без установки пакетов.

  release.py plan --channel beta|stable [--ref HEAD] [--github-output FILE] [--notes FILE]
      Считает следующую версию по сообщениям коммитов (Conventional Commits) с последнего
      релиза и пишет заметки к релизу. Если с прошлого релиза нет feat/fix/perf и
      несовместимых изменений, выпускать нечего: release=false.

  release.py manifest --version V --channel C --repo OWNER/NAME --commit SHA --dist DIR \
                      --notes FILE --out FILE
      Манифест обновления: версия, канал, файлы со ссылками, размером и SHA-256.
      Подпись манифеста делает workflow ключом Ed25519 из секрета.

Правила версий (SemVer):
  * стабильный канал (ветка main): vX.Y.Z;
  * бета-канал (ветка beta): vX.Y.Z-beta.N, где X.Y.Z — будущая стабильная версия;
  * BREAKING CHANGE или «!» после типа поднимает MAJOR (до 1.0.0 — MINOR),
    feat — MINOR, fix и perf — PATCH, остальные типы релиз не вызывают.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

CONFIG = json.loads((Path(__file__).with_name("config.json")).read_text(encoding="utf-8"))
TAG_RE = re.compile(r"^v(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$")
COMMIT_RE = re.compile(r"^(?P<type>[a-zA-Z]+)(?:\((?P<scope>[^)]*)\))?(?P<bang>!)?:\s*(?P<desc>.+)$")
LEVELS = {"none": 0, "patch": 1, "minor": 2, "major": 3}
SECTIONS = [  # порядок разделов в заметках
    ("breaking", "Несовместимые изменения"),
    ("feat", "Новое"),
    ("fix", "Исправления"),
    ("perf", "Быстродействие"),
    ("security", "Безопасность"),
]


@dataclass(frozen=True, order=True)
class Version:
    major: int
    minor: int
    patch: int
    # Стабильная версия старше любой беты той же X.Y.Z: сравниваем (stable, beta).
    stable: bool = True
    beta: int = 0

    @classmethod
    def parse(cls, tag: str) -> "Version | None":
        m = TAG_RE.match(tag.strip())
        if not m:
            return None
        a, b, c, n = m.groups()
        return cls(int(a), int(b), int(c), n is None, int(n or 0))

    @property
    def core(self) -> "Version":
        return Version(self.major, self.minor, self.patch)

    def bump(self, level: str) -> "Version":
        if level == "major" and self.major == 0:
            level = "minor"  # до 1.0.0 несовместимые изменения поднимают MINOR
        if level == "major":
            return Version(self.major + 1, 0, 0)
        if level == "minor":
            return Version(self.major, self.minor + 1, 0)
        if level == "patch":
            return Version(self.major, self.minor, self.patch + 1)
        return self.core

    def with_beta(self, n: int) -> "Version":
        return Version(self.major, self.minor, self.patch, False, n)

    def __str__(self) -> str:
        s = f"{self.major}.{self.minor}.{self.patch}"
        return s if self.stable else f"{s}-beta.{self.beta}"

    @property
    def tag(self) -> str:
        return f"v{self}"


@dataclass
class Commit:
    sha: str
    subject: str
    body: str

    @property
    def parsed(self):
        return COMMIT_RE.match(self.subject.strip())

    @property
    def breaking(self) -> bool:
        m = self.parsed
        return bool(m and m["bang"]) or bool(re.search(r"^BREAKING[ -]CHANGE:", self.body, re.M))

    @property
    def kind(self) -> str | None:
        m = self.parsed
        return m["type"].lower() if m else None

    @property
    def level(self) -> str:
        if self.breaking:
            return "major"
        if self.kind == "feat":
            return "minor"
        if self.kind in ("fix", "perf", "security"):
            return "patch"
        return "none"


def git(*args: str) -> str:
    return subprocess.run(["git", *args], check=True, capture_output=True, text=True).stdout


def all_tags() -> list[tuple[Version, str]]:
    out = []
    for t in git("tag", "--list", "v*").split():
        v = Version.parse(t)
        if v:
            out.append((v, t))
    return sorted(out)


def merged_tags(ref: str) -> set[str]:
    return set(git("tag", "--list", "v*", "--merged", ref).split())


def commits(rev_range: str) -> list[Commit]:
    raw = git("log", "--no-merges", "--format=%H%x1f%s%x1f%b%x1e", rev_range)
    out = []
    for rec in raw.split("\x1e"):
        rec = rec.strip("\n")
        if not rec:
            continue
        sha, subject, body = (rec.split("\x1f") + ["", ""])[:3]
        out.append(Commit(sha.strip(), subject, body))
    return out


def max_level(cs: list[Commit]) -> str:
    return max((c.level for c in cs), key=LEVELS.__getitem__, default="none")


def rng(base: str | None, ref: str) -> str:
    return f"{base}..{ref}" if base else ref


@dataclass
class Plan:
    release: bool
    version: Version | None
    previous: str | None   # тег, с которого считаются заметки
    reason: str
    commits: list[Commit]


def plan(channel: str, ref: str = "HEAD", tags: list[tuple[Version, str]] | None = None,
         merged: set[str] | None = None) -> Plan:
    tags = all_tags() if tags is None else tags
    merged = merged_tags(ref) if merged is None else merged
    stables = [(v, t) for v, t in tags if v.stable]
    initial = Version.parse("v" + CONFIG["initial_version"])
    base_tag = stables[-1][1] if stables else None
    base = stables[-1][0] if stables else initial

    since_stable = commits(rng(base_tag, ref))
    level = max_level(since_stable)
    if level == "none":
        return Plan(False, None, base_tag, "с прошлого стабильного релиза нет feat, fix, perf или несовместимых изменений", [])
    core = base.bump(level)

    if channel == "stable":
        if any(v == core for v, _ in tags):
            return Plan(False, core, base_tag, f"тег {core.tag} уже есть", [])
        return Plan(True, core, base_tag, f"{level} с {base_tag or 'начала истории'}", since_stable)

    # beta: прошлая бета в истории этой ветки, если она новее последней стабильной версии
    betas_here = [(v, t) for v, t in tags if not v.stable and t in merged and v > base]
    prev_tag = betas_here[-1][1] if betas_here else base_tag
    since_prev = commits(rng(prev_tag, ref))
    if max_level(since_prev) == "none":
        return Plan(False, None, prev_tag, f"с {prev_tag} нет feat, fix, perf или несовместимых изменений", [])
    n = max((v.beta for v, _ in tags if not v.stable and v.core == core), default=0) + 1
    return Plan(True, core.with_beta(n), prev_tag, f"{level} с {base_tag or 'начала истории'}", since_prev)


def notes(p: Plan, repo: str, ref: str = "HEAD") -> str:
    groups: dict[str, list[str]] = {k: [] for k, _ in SECTIONS}
    for c in p.commits:
        m = c.parsed
        if not m:
            continue
        line = m["desc"].strip()
        if m["scope"]:
            line = f"**{m['scope']}:** {line}"
        line += f" ({c.sha[:7]})"
        if c.breaking:
            groups["breaking"].append(line)
        elif c.kind in groups:
            groups[c.kind].append(line)
    parts = []
    if p.version and not p.version.stable:
        parts.append("> Бета-версия: для тех, кто выбрал бета-канал в настройках обновлений. "
                     "Возможны ошибки, не устанавливайте её туда, где важна стабильность.\n")
    for key, title in SECTIONS:
        if groups[key]:
            parts.append(f"### {title}\n" + "\n".join(f"- {x}" for x in groups[key]) + "\n")
    if not any(groups.values()):
        parts.append("Изменения без описания в формате Conventional Commits.\n")
    if p.previous and p.version:
        parts.append(f"**Все изменения:** https://github.com/{repo}/compare/{p.previous}...{p.version.tag}\n")
    return "\n".join(parts)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def manifest(version: str, channel: str, repo: str, commit: str, dist: Path, notes_text: str,
             published_at: str | None = None) -> dict:
    v = Version.parse("v" + version)
    if v is None:
        raise SystemExit(f"Неверная версия: {version}")
    if (channel == "stable") != v.stable:
        raise SystemExit(f"Версия {version} не подходит для канала {channel}")
    files = []
    for path in sorted(dist.iterdir()):
        if not path.is_file() or not path.name.endswith(".tar.gz"):
            continue
        kind = "frontend" if "-frontend-" in path.name else "bundle"
        files.append({
            "name": path.name,
            "kind": kind,
            "url": f"https://github.com/{repo}/releases/download/{v.tag}/{path.name}",
            "size": path.stat().st_size,
            "sha256": sha256_file(path),
        })
    if not any(f["kind"] == "bundle" for f in files):
        raise SystemExit("В dist нет архива с приложением (bundle)")
    return {
        "schema": 1,
        "product": CONFIG["product"],
        "repository": repo,
        "version": version,
        "channel": channel,
        "tag": v.tag,
        "commit": commit,
        "published_at": published_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "notes_url": f"https://github.com/{repo}/releases/tag/{v.tag}",
        "notes": notes_text,
        "files": files,
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("plan")
    p.add_argument("--channel", choices=["stable", "beta"], required=True)
    p.add_argument("--ref", default="HEAD")
    p.add_argument("--repo", default="xop1tt/HR-Assistant")
    p.add_argument("--notes")
    p.add_argument("--github-output")
    m = sub.add_parser("manifest")
    m.add_argument("--version", required=True)
    m.add_argument("--channel", choices=["stable", "beta"], required=True)
    m.add_argument("--repo", required=True)
    m.add_argument("--commit", required=True)
    m.add_argument("--dist", required=True, type=Path)
    m.add_argument("--notes", required=True, type=Path)
    m.add_argument("--out", required=True, type=Path)
    a = ap.parse_args(argv)

    if a.cmd == "plan":
        pl = plan(a.channel, a.ref)
        print(f"{'release' if pl.release else 'skip'}: {pl.version or '-'} ({pl.reason})")
        if a.notes and pl.release:
            Path(a.notes).write_text(notes(pl, a.repo, a.ref), encoding="utf-8")
        if a.github_output:
            with open(a.github_output, "a", encoding="utf-8") as f:
                f.write(f"release={'true' if pl.release else 'false'}\n")
                f.write(f"version={pl.version or ''}\n")
                f.write(f"tag={pl.version.tag if pl.version else ''}\n")
                f.write(f"previous={pl.previous or ''}\n")
        return 0

    data = manifest(a.version, a.channel, a.repo, a.commit, a.dist, a.notes.read_text(encoding="utf-8"))
    # Канонический вид: подпись считается от этих байтов, клиент проверяет их же.
    a.out.write_bytes(json.dumps(data, ensure_ascii=False, sort_keys=True, indent=2).encode("utf-8") + b"\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
