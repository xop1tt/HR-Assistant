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
    names = {
        "linux-x86_64-appimage": "HR-Assistant_0.2.0-beta.1_linux_x86_64.AppImage",
        "linux-x86_64-deb": "HR-Assistant_0.2.0-beta.1_linux_x86_64.deb",
        "windows-x86_64": "HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe",
        "macos-universal": "HR-Assistant_0.2.0-beta.1_macos_universal.dmg",
    }
    for name in names.values():
        (d / name).write_bytes(b"abc")
    m = desktop.build("0.2.0-beta.1", "o/r", d, "notes", "2026-12-08T00:00:00Z")
    assert set(m["platforms"]) == set(names)
    w = m["platforms"]["windows-x86_64"]
    assert w == {
        "url": "https://github.com/o/r/releases/download/v0.2.0-beta.1/HR-Assistant_0.2.0-beta.1_windows_x86_64-setup.exe",
        "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        "size": 3,
    }
    (d / names["linux-x86_64-deb"]).unlink()
    with pytest.raises(SystemExit):
        desktop.build("0.2.0-beta.1", "o/r", d, "notes")


def test_channel_placeholder_has_no_files():
    p = channels.placeholder("o/r")
    assert p["version"] == "0.0.0" and p["platforms"] == {}


def test_channel_pick():
    assets = [{"name": "update.json"}]
    rels = [
        {"tag_name": "v0.2.0", "prerelease": False, "assets": assets},
        {"tag_name": "v0.3.0-beta.2", "prerelease": True, "assets": assets},
        {"tag_name": "v0.3.0-beta.3", "prerelease": True, "draft": True, "assets": assets},
        {"tag_name": "v0.2.1", "prerelease": False, "assets": []},  # без манифеста
    ]
    assert channels.pick(rels) == {"stable": "v0.2.0", "beta": "v0.3.0-beta.2"}
    rels.append({"tag_name": "v0.3.0", "prerelease": False, "assets": assets})
    assert channels.pick(rels) == {"stable": "v0.3.0", "beta": "v0.3.0"}


sign = _load("sign_windows")


def test_signing_mode_from_secrets():
    azure = {k: "x" for k in ("AZURE_ARTIFACT_SIGNING_ENDPOINT", "AZURE_ARTIFACT_SIGNING_ACCOUNT",
                              "AZURE_ARTIFACT_SIGNING_PROFILE", "AZURE_TENANT_ID", "AZURE_CLIENT_ID",
                              "AZURE_CLIENT_SECRET")}
    assert sign.mode({}) is None
    assert sign.mode(azure) == "azure"
    assert sign.mode({**azure, "AZURE_CLIENT_SECRET": ""}) is None
    assert sign.mode({"WINDOWS_CERTIFICATE": "YQ==", "WINDOWS_CERTIFICATE_PASSWORD": "p"}) == "pfx"
    assert sign.mode({"WINDOWS_CERTIFICATE": "YQ=="}) is None
    assert sign.mode({"WINDOWS_SIGN_COMMAND": "tool sign {file}"}) == "command"


def test_signing_without_secrets_is_noop(monkeypatch, tmp_path, capsys):
    for k in ("AZURE_ARTIFACT_SIGNING_ENDPOINT", "WINDOWS_CERTIFICATE", "WINDOWS_SIGN_COMMAND"):
        monkeypatch.delenv(k, raising=False)
    (tmp_path / "a.exe").write_bytes(b"MZ")
    assert sign.main(["--dir", str(tmp_path)]) == 0
    assert "не настроена" in capsys.readouterr().out
    assert sign.main(["--check"]) == 1


def test_custom_sign_command_and_tauri_config(tmp_path):
    f = tmp_path / "dir with space" / "hra-engine.exe"
    assert sign.custom_command("CodeSignTool sign -input_file_path={file} -override", f) == \
        ["CodeSignTool", "sign", f"-input_file_path={f}", "-override"]
    assert sign.custom_command("tool {file}", f) == ["tool", str(f)]
    with pytest.raises(SystemExit):
        sign.custom_command("tool sign", f)
    cfg = sign.tauri_config(SCRIPTS / "sign_windows.py")["bundle"]["windows"]["signCommand"]
    assert cfg["args"][-1] == "%1" and cfg["args"][0].endswith("sign_windows.py")


def test_signable_files(tmp_path):
    for name in ("hra-engine.exe", "_internal/python313.dll", "_internal/x/_ssl.pyd", "web/index.html", "README.txt"):
        p = tmp_path / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"x")
    assert {p.name for p in sign.signable(tmp_path)} == {"_ssl.pyd", "python313.dll", "hra-engine.exe"}
