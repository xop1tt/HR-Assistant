"""scripts/release: номер версии по Conventional Commits, выбор релизов для каналов."""
import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts" / "release"


def _load(name):
    sys.path.insert(0, str(SCRIPTS))
    try:
        spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules[name] = mod
        spec.loader.exec_module(mod)
        return mod
    finally:
        sys.path.remove(str(SCRIPTS))


rel = _load("release")
channels = _load("channels")
desktop = _load("desktop_manifest")


@pytest.fixture
def repo(tmp_path, monkeypatch):
    def git(*a):
        return subprocess.run(["git", *a], cwd=tmp_path, check=True, capture_output=True, text=True).stdout

    git("init", "-q", "-b", "beta")
    git("config", "user.email", "t@t")
    git("config", "user.name", "t")
    git("config", "commit.gpgsign", "false")
    git("config", "tag.gpgsign", "false")
    monkeypatch.chdir(tmp_path)

    def commit(msg):
        git("commit", "-q", "--allow-empty", "-m", msg)

    return git, commit


def test_versions_for_both_channels(repo):
    git, commit = repo
    commit("chore: init")
    assert not rel.plan("beta").release  # только chore: выпускать нечего
    commit("feat: выбор канала обновлений")
    p = rel.plan("beta")
    assert p.release and str(p.version) == "0.2.0-beta.1"  # initial_version 0.1.0 + feat
    git("tag", "v0.2.0-beta.1")
    assert not rel.plan("beta").release  # с прошлой беты ничего нового
    commit("fix: опечатка")
    assert str(rel.plan("beta").version) == "0.2.0-beta.2"
    assert str(rel.plan("stable").version) == "0.2.0"
    git("tag", "v0.2.0")
    commit("fix: ещё исправление")
    assert str(rel.plan("stable").version) == "0.2.1"
    assert str(rel.plan("beta").version) == "0.2.1-beta.1"
    commit("feat(api)!: новый формат ответа")
    p = rel.plan("beta")
    assert str(p.version) == "0.3.0-beta.1"  # до 1.0.0 несовместимое изменение поднимает MINOR
    text = rel.notes(p, "o/r")
    assert "Несовместимые изменения" in text and "**api:** новый формат ответа" in text
    assert "Бета-версия" in text and "compare/v0.2.0...v0.3.0-beta.1" in text


def test_breaking_after_1_0_bumps_major(repo):
    git, commit = repo
    commit("feat: x")
    git("tag", "v1.4.2")
    commit("refactor: y\n\nBREAKING CHANGE: убран старый API")
    assert str(rel.plan("stable").version) == "2.0.0"


def test_desktop_manifest(tmp_path):
    d = tmp_path / "out"
    d.mkdir()
    for name in ("HR-Assistant_0.2.0-beta.1_linux_x86_64.AppImage", "HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe",
                 "HR-Assistant_0.2.0-beta.1_macos_universal.app.tar.gz"):
        (d / name).write_bytes(b"x")
        (d / (name + ".sig")).write_text("c2lnbmF0dXJl\n")
    m = desktop.build("0.2.0-beta.1", "o/r", d, "notes", "2026-12-08T00:00:00Z")
    assert set(m["platforms"]) == {"linux-x86_64", "windows-x86_64", "darwin-x86_64", "darwin-aarch64"}
    assert m["platforms"]["darwin-aarch64"] == m["platforms"]["darwin-x86_64"]
    w = m["platforms"]["windows-x86_64"]
    assert w["signature"] == "c2lnbmF0dXJl"
    assert w["url"] == "https://github.com/o/r/releases/download/v0.2.0-beta.1/HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe"
    (d / "HR-Assistant_0.2.0-beta.1_linux_x86_64.AppImage.sig").unlink()
    with pytest.raises(SystemExit):
        desktop.build("0.2.0-beta.1", "o/r", d, "notes")


def test_channel_pick():
    assets = [{"name": "latest.json"}]
    rels = [
        {"tag_name": "v0.2.0", "prerelease": False, "assets": assets},
        {"tag_name": "v0.3.0-beta.2", "prerelease": True, "assets": assets},
        {"tag_name": "v0.3.0-beta.3", "prerelease": True, "draft": True, "assets": assets},
        {"tag_name": "v0.2.1", "prerelease": False, "assets": []},  # без манифеста
    ]
    assert channels.pick(rels) == {"stable": "v0.2.0", "beta": "v0.3.0-beta.2"}
    rels.append({"tag_name": "v0.3.0", "prerelease": False, "assets": assets})
    assert channels.pick(rels) == {"stable": "v0.3.0", "beta": "v0.3.0"}
